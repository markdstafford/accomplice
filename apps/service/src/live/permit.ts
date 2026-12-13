// One shared word: waiter bits, one owner, and the preferred next class.
// Only the worker blocks; HTTP waits asynchronously at the front of a FIFO.
/// <reference lib="es2024.sharedmemory" />
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  type Synchronous,
} from '@accomplice/store';

const writer = 1;
const reader = 2;
const owned = 4;
const preferReader = 8;
type Turn = typeof writer | typeof reader;

export class PublicationUnavailable extends Error {}
export class WriterGateTimeout extends Error {}

class SharedPermit {
  readonly #word: Int32Array;
  constructor(buffer: SharedArrayBuffer) {
    this.#word = new Int32Array(buffer);
  }
  request(turn: Turn): void {
    Atomics.or(this.#word, 0, turn);
    Atomics.notify(this.#word, 0);
  }
  cancel(turn: Turn): void {
    Atomics.and(this.#word, 0, ~turn);
    Atomics.notify(this.#word, 0);
  }
  acquire(turn: Turn): number | undefined {
    for (;;) {
      const state = Atomics.load(this.#word, 0);
      const other = turn === writer ? reader : writer;
      if (
        state & owned ||
        (state & other && (state & preferReader ? reader : writer) === other)
      )
        return state;
      const next =
        (state & ~(turn | preferReader)) |
        owned |
        (turn === writer ? preferReader : 0);
      if (Atomics.compareExchange(this.#word, 0, state, next) === state) return;
    }
  }
  release(): void {
    Atomics.and(this.#word, 0, ~owned);
    Atomics.notify(this.#word, 0);
  }
  wait(state: number, timeout: number) {
    return Atomics.wait(this.#word, 0, state, timeout);
  }
  waitAsync(state: number, timeout: number) {
    return Atomics.waitAsync(this.#word, 0, state, timeout).value;
  }
}

export function writerPermit(
  buffer: SharedArrayBuffer,
  observe: (ms: number) => void,
  onTimeout: () => void,
) {
  const permit = new SharedPermit(buffer);
  let failed = false;
  return () => {
    if (failed) throw new WriterGateTimeout();
    const start = performance.now();
    permit.request(writer);
    for (;;) {
      const remaining = start + 1000 - performance.now();
      if (remaining <= 0) {
        permit.cancel(writer);
        failed = true;
        onTimeout();
        throw new WriterGateTimeout();
      }
      const state = permit.acquire(writer);
      if (state === undefined) {
        const waited = performance.now() - start;
        return () => {
          permit.release();
          try {
            observe(waited);
          } catch {
            // A diagnostic cannot change the transaction outcome.
          }
        };
      }
      permit.wait(state, remaining);
    }
  };
}

interface Work {
  deadline: number;
  run: () => void;
  cancel: () => void;
  aborted?: boolean;
}

export class PublicationPermit {
  readonly buffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  readonly #permit = new SharedPermit(this.buffer);
  readonly #queue: Work[] = [];
  #pumping = false;

  run<T>(fn: () => Synchronous<T>, signal?: AbortSignal): Promise<T> {
    assertSynchronousCallback(fn);
    if (this.#queue.length >= 64 || signal?.aborted)
      return Promise.reject(new PublicationUnavailable());
    return new Promise((resolve, reject) => {
      const finish = () => signal?.removeEventListener('abort', abort);
      const work: Work = {
        deadline: performance.now() + 1000,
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
        work.run = () => {};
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
        this.#permit.request(reader);
        const work = this.#queue[0]!;
        for (;;) {
          const remaining = work.deadline - performance.now();
          if (work.aborted || remaining <= 0) {
            this.#permit.cancel(reader);
            work.cancel();
            break;
          }
          const state = this.#permit.acquire(reader);
          if (state === undefined) {
            try {
              work.run();
            } finally {
              if (this.#queue.length > 1) this.#permit.request(reader);
              this.#permit.release();
            }
            break;
          }
          await this.#permit.waitAsync(state, remaining);
        }
        this.#queue.shift();
      }
    } finally {
      this.#pumping = false;
    }
  }
}
