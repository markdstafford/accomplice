/// <reference lib="es2024.sharedmemory" />
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  WriterGateContention,
  type Synchronous,
} from '@accomplice/store';

const writer = 1n;
const reader = 2n;
const heldReader = 4n;
const heldWriter = 8n;
const owned = heldReader | heldWriter;
const preferReader = 16n;
const watched = 32n;
const fatal = 64n;
const lateRelease = 128n;
const kindShift = 8n;
const stampShift = 12n;
const kindMask = ((1n << stampShift) - 1n) ^ ((1n << kindShift) - 1n);
const limit = 1_000_000n;
const grace = 10_000n;
type Turn = typeof writer | typeof reader;

// performance.now() has a process-wide origin in Node worker threads.
const now = () => BigInt(Math.floor(performance.now() * 1000));
const ms = (duration: bigint) => Number(duration) / 1000;

const kinds = [
  'unknown',
  'stream',
  'snapshot',
  'directory',
  'preview',
  'emoji',
  'browse-proof',
  'ai-read',
  'ai-check-estimate',
  'ai-waiting-count',
  'ai-incomplete-checks',
  'conversation-reserved-response',
  'covered-reserved-response',
] as const;
type Kind = (typeof kinds)[number];
export type ReaderKind = Exclude<Kind, 'unknown'>;
export interface GateDiagnostic {
  code: 'writer_gate_timeout' | 'writer_gate_contention' | 'writer_gate_bypass';
  writerWaitMs: number;
  readerState: 'held' | 'queued-only' | 'none';
  readerKind: Kind;
  heldMs: number | null;
  queuedMs: number | null;
}
export class PublicationUnavailable extends Error {}
export class WriterGateTimeout extends Error {}

class SharedPermit {
  // CAS word, writer cutoff, queued reader timestamp and kind, late release.
  readonly words: BigInt64Array;
  constructor(buffer: SharedArrayBuffer) {
    this.words = new BigInt64Array(buffer);
  }

  load() {
    return Atomics.load(this.words, 0);
  }

  swap(before: bigint, after: bigint) {
    if (Atomics.compareExchange(this.words, 0, before, after) !== before)
      return false;
    Atomics.notify(this.words, 0);
    return true;
  }

  request(turn: Turn, at: bigint, kind: Kind = 'unknown'): void {
    if (turn === writer) Atomics.store(this.words, 1, at + grace);
    else {
      Atomics.store(this.words, 2, at);
      Atomics.store(this.words, 3, BigInt(Math.max(0, kinds.indexOf(kind))));
    }
    Atomics.or(this.words, 0, turn);
    Atomics.notify(this.words, 0);
  }

  cancel(turn: Turn): void {
    if (Atomics.and(this.words, 0, ~turn) & turn) Atomics.notify(this.words, 0);
  }

  acquire(state: bigint, turn: Turn, at: bigint, kind: Kind = 'unknown') {
    if (state & (owned | fatal)) return;
    const contest = (state & (reader | writer)) === (reader | writer);
    const preferred = !!(state & preferReader);
    if (contest) {
      if (!preferred && turn === reader) return;
      if (preferred && at < this.cutoff() !== (turn === reader)) return;
    }
    // Unique even for two acquisitions on the same clock tick.
    const stamp = state >> stampShift;
    const sequence = at > stamp ? at : stamp + 1n;
    const next =
      (sequence << stampShift) |
      (state & (writer | reader) & ~turn) |
      (turn === writer
        ? heldWriter | preferReader
        : heldReader | (BigInt(Math.max(0, kinds.indexOf(kind))) << kindShift));
    if (this.swap(state, next)) return next;
  }

  cutoff() {
    return Atomics.load(this.words, 1);
  }

  release(owner: bigint) {
    const sequence = owner >> stampShift;
    for (;;) {
      const state = this.load();
      if (!(state & (owner & owned)) || state >> stampShift !== sequence)
        return;
      if (state & fatal) return;
      const releasedAt = now();
      const late = !!(state & watched) && releasedAt >= sequence + limit;
      if (late) Atomics.store(this.words, 4, releasedAt);
      const next = late
        ? state | fatal | lateRelease
        : state & ~(owned | watched | kindMask);
      if (this.swap(state, next)) return;
    }
  }

  diagnostic(
    state: bigint,
    at: bigint,
    waited: number,
    code: GateDiagnostic['code'],
  ): GateDiagnostic {
    if (state & heldReader) {
      const end = state & lateRelease ? Atomics.load(this.words, 4) : at;
      return {
        code,
        writerWaitMs: waited,
        readerState: 'held',
        readerKind: kinds[Number((state & kindMask) >> kindShift)] ?? 'unknown',
        heldMs: Math.max(0, ms(end - (state >> stampShift))),
        queuedMs: null,
      };
    }
    const queued = !!(state & reader);
    return {
      code,
      writerWaitMs: waited,
      readerState: queued ? 'queued-only' : 'none',
      readerKind: queued
        ? (kinds[Number(Atomics.load(this.words, 3))] ?? 'unknown')
        : 'unknown',
      heldMs: null,
      queuedMs: queued
        ? Math.max(0, ms(at - Atomics.load(this.words, 2)))
        : null,
    };
  }
}

export function writerPermit(
  buffer: SharedArrayBuffer,
  observe: (ms: number) => void,
  onTimeout: (event: GateDiagnostic) => void,
  onContention?: (event: GateDiagnostic) => void,
) {
  const permit = new SharedPermit(buffer);
  let failed = false;
  let watch: { sequence: bigint; waited: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastBypass = -Infinity;
  const report = (
    fn: ((event: GateDiagnostic) => void) | undefined,
    event: GateDiagnostic,
  ) => {
    try {
      fn?.(event);
    } catch {
      // Diagnostics cannot change the transaction outcome.
    }
  };
  const latch = (state: bigint, at: bigint, waited: number) => {
    if (failed) return;
    failed = true;
    report(
      onTimeout,
      permit.diagnostic(state, at, waited, 'writer_gate_timeout'),
    );
  };

  const arm = () => {
    if (timer) clearTimeout(timer);
    if (!watch || failed) return;
    timer = setTimeout(
      () => {
        if (inspectWatch() !== undefined) arm();
      },
      Math.max(0, Math.ceil(ms(watch.sequence + limit - now()))),
    );
    timer.unref();
  };

  // A later blocking permit wait must not postpone an earlier hold deadline.
  // Release can also latch the watched acquisition before a successor.
  function inspectWatch(): bigint | undefined {
    while (watch && !failed) {
      const state = permit.load();
      const sequence = state >> stampShift;
      if (sequence !== watch.sequence || !(state & heldReader)) {
        watch = undefined;
        if (timer) clearTimeout(timer);
        return;
      }
      const deadline = sequence + limit;
      const at = now();
      if (!(state & fatal) && at < deadline) return deadline;
      if (state & fatal || permit.swap(state, state | fatal))
        latch(state, at, watch.waited);
    }
  }

  return () => {
    const start = now();
    const deadline = start + limit;
    permit.request(writer, start);
    try {
      for (;;) {
        const watchingUntil = inspectWatch();
        if (failed) throw new WriterGateTimeout();
        const state = permit.load();
        if (state & fatal) continue; // inspect the matching late release
        const at = now();
        if (at >= deadline) {
          const waited = ms(at - start);
          if (state & heldReader) {
            const sequence = state >> stampShift;
            // Classify at the save cutoff, even if the OS delivered the wake
            // late. A younger acquisition gets the watch (which may already
            // be due), not a retroactively extended save deadline.
            if (deadline >= sequence + limit) {
              if (!permit.swap(state, state | fatal)) continue;
              latch(
                state,
                at,
                watch?.sequence === sequence ? watch.waited : waited,
              );
              throw new WriterGateTimeout();
            }
            if (watch?.sequence !== sequence) {
              if (!permit.swap(state, state | watched)) continue;
              watch = { sequence, waited };
              arm();
            }
          } else if (state !== permit.load()) continue;
          report(
            onContention,
            permit.diagnostic(state, at, waited, 'writer_gate_contention'),
          );
          throw new WriterGateContention();
        }

        const bypass =
          (state & (reader | preferReader)) === (reader | preferReader);
        const owner = permit.acquire(state, writer, at);
        if (owner !== undefined) {
          const waited = ms(at - start);
          const event =
            bypass && ms(at) - lastBypass >= 1000
              ? permit.diagnostic(state, at, waited, 'writer_gate_bypass')
              : undefined;
          return () => {
            permit.release(owner);
            try {
              observe(waited);
              if (event) {
                lastBypass = ms(at);
                report(onContention, event);
              }
            } catch {
              // A diagnostic cannot change the transaction outcome.
            }
          };
        }
        const until = !(state & owned) && bypass ? permit.cutoff() : deadline;
        const wait = Math.min(
          ms(deadline - at),
          ms(until - at),
          watchingUntil === undefined ? Infinity : ms(watchingUntil - at),
        );
        if (wait > 0) Atomics.wait(permit.words, 0, state, wait);
      }
    } finally {
      permit.cancel(writer);
    }
  };
}

interface Work {
  queuedAt: bigint;
  deadline: bigint;
  kind: Kind;
  run: () => void;
  cancel: () => void;
  aborted?: boolean;
}

export class PublicationPermit {
  readonly buffer = new SharedArrayBuffer(5 * BigInt64Array.BYTES_PER_ELEMENT);
  readonly #permit = new SharedPermit(this.buffer);
  readonly #queue: Work[] = [];
  #pumping = false;

  run<T>(
    fn: () => Synchronous<T>,
    signal?: AbortSignal,
    kind: Kind = 'unknown',
  ): Promise<T> {
    assertSynchronousCallback(fn);
    if (this.#queue.length >= 64 || signal?.aborted)
      return Promise.reject(new PublicationUnavailable());
    return new Promise((resolve, reject) => {
      const finish = () => signal?.removeEventListener('abort', abort);
      const queuedAt = now();
      const work: Work = {
        queuedAt,
        deadline: queuedAt + limit,
        kind,
        run() {
          finish();
          try {
            const value = fn();
            assertSynchronousResult(value);
            resolve(value);
          } catch (error) {
            reject(error);
          }
        },
        cancel: () => {
          finish();
          reject(new PublicationUnavailable());
        },
      };
      const abort = () => {
        work.aborted = true;
        work.cancel();
        const index = this.#queue.indexOf(work);
        if (index > 0) this.#queue.splice(index, 1);
        else if (index === 0) this.#permit.cancel(reader);
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.#queue.push(work);
      if (!this.#pumping) void this.#pump();
    });
  }

  async #pump() {
    this.#pumping = true;
    try {
      while (this.#queue.length) {
        const work = this.#queue[0]!;
        this.#permit.request(reader, work.queuedAt, work.kind);
        for (;;) {
          const state = this.#permit.load();
          const at = now();
          const remaining = ms(work.deadline - at);
          if (work.aborted || remaining <= 0 || state & fatal) {
            this.#permit.cancel(reader);
            work.cancel();
            break;
          }
          const owner = this.#permit.acquire(state, reader, at, work.kind);
          if (owner !== undefined) {
            try {
              work.run();
            } finally {
              const next = this.#queue[1];
              if (next) this.#permit.request(reader, next.queuedAt, next.kind);
              this.#permit.release(owner);
            }
            break;
          }
          await Atomics.waitAsync(this.#permit.words, 0, state, remaining)
            .value;
        }
        this.#queue.shift();
      }
    } finally {
      this.#pumping = false;
    }
  }
}
