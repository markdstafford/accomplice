/// <reference lib="es2024.sharedmemory" />
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import {
  PublicationPermit,
  PublicationUnavailable,
  writerPermit,
  type GateDiagnostic,
  type ReaderKind,
} from './permit.js';
import { publicationDiagnostic } from './permit-telemetry.js';
import { vi } from 'vitest';

const module = new URL('../../dist/live/permit.js', import.meta.url).href;
const makeWriter = (
  buffer: SharedArrayBuffer,
  sync: Int32Array,
  script: string,
) =>
  new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { writerPermit } = await import(workerData.module);
      const sync = workerData.sync;
      const enter = writerPermit(workerData.buffer,
        (ms) => parentPort.postMessage({ ms }),
        (timeout) => parentPort.postMessage({ timeout }),
        (diagnostic) => parentPort.postMessage({ diagnostic }));
      const record = (value) => Atomics.store(sync, Atomics.add(sync, 1, 1) + 2, value);
      const notify = (index, value) => {
        Atomics.store(sync, index, value);
        Atomics.notify(sync, index);
      };
      ${script}
    })().catch((error) => { throw error; });
  `,
    { eval: true, workerData: { module, buffer, sync } },
  );

test('alternates queued publications with a competing writer without taking a SQLite lock', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(6 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const first = enter();
    record(1);
    parentPort.postMessage('held');
    Atomics.wait(sync, 0, 0, 1500);
    first();
    const second = enter();
    record(3);
    second();
  `,
  );
  const exited = once(writer, 'exit');
  const waits: number[] = [];
  writer.on('message', (message) => {
    if (typeof message.ms === 'number') waits.push(message.ms);
  });
  try {
    expect(await once(writer, 'message')).toEqual(['held']);
    const record = (value: number) =>
      Atomics.store(sync, Atomics.add(sync, 1, 1) + 2, value);
    const a = gate.run(() => {
      // Keep the first publication admitted until the writer is actually queued.
      const shared = new BigInt64Array(gate.buffer);
      const until = performance.now() + 1_500;
      while (!(Atomics.load(shared, 0) & 1n) && performance.now() < until) {
        /* barrier */
      }
      expect(Atomics.load(shared, 0) & 1n).toBe(1n);
      record(2);
    });
    const b = gate.run(() => record(4));
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    await Promise.all([a, b]);
    expect(await exited).toEqual([0]);
    expect(Array.from(sync.slice(2))).toEqual([1, 2, 3, 4]);
    expect(waits.length).toBeGreaterThan(0);
  } finally {
    await writer.terminate();
  }
});

test('publication queue timeout does not steal an active writer turn', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(6 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const release = enter();
    parentPort.postMessage('held');
    Atomics.wait(sync, 0, 0, 2200);
    release();
  `,
  );
  const exited = once(writer, 'exit');
  try {
    expect(await once(writer, 'message')).toEqual(['held']);
    await expect(
      gate.run(() => {
        throw new Error('admitted illegally');
      }),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    expect(await exited).toEqual([0]);
    await expect(gate.run(() => 'recovered')).resolves.toBe('recovered');
  } finally {
    await writer.terminate();
  }
});

test('a 1.2 s main stall with queued-only intent does not make the writer fail', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(6 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const first = enter();
    parentPort.postMessage('held');
    Atomics.wait(sync, 0, 0, 1500);
    first();
    const second = enter();
    Atomics.store(sync, 2, 1);
    second();
  `,
  );
  const exited = once(writer, 'exit');
  try {
    expect(await once(writer, 'message')).toEqual(['held']);
    const read = gate.run(() => {
      throw new Error('queued turn ran after expiry');
    });
    const refused = expect(read).rejects.toBeInstanceOf(PublicationUnavailable);
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    // Deliberately deschedule the HTTP FIFO, not a database owner.
    Atomics.wait(sync, 3, 0, 1200);
    expect(Atomics.load(sync, 2)).toBe(1);
    await refused;
    expect(await exited).toEqual([0]);
    await expect(gate.run(() => 'healthy')).resolves.toBe('healthy');
  } finally {
    await writer.terminate();
  }
});

test('the same stall while actually holding a reader turn latches the service', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(6 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    parentPort.postMessage('ready');
    Atomics.wait(sync, 0, 0, 1500);
    try {
      enter()();
      Atomics.store(sync, 2, 1);
    } catch (error) {
      Atomics.store(sync, 2, error.constructor.name === 'WriterGateTimeout' ? 2 : 3);
    }
  `,
  );
  const exited = once(writer, 'exit');
  const messages: unknown[] = [];
  writer.on('message', (event) => messages.push(event));
  try {
    expect(await once(writer, 'message')).toEqual(['ready']);
    await gate.run(
      () => {
        Atomics.store(sync, 0, 1);
        Atomics.notify(sync, 0);
        Atomics.wait(sync, 3, 0, 1200);
        expect(Atomics.load(sync, 2)).toBe(2);
      },
      undefined,
      'stream',
    );
    expect(await exited).toEqual([0]);
    expect(messages).toContainEqual({
      timeout: {
        code: 'writer_gate_timeout',
        writerWaitMs: expect.any(Number),
        readerState: 'held',
        readerKind: 'stream',
        heldMs: expect.any(Number),
        queuedMs: null,
      },
    });
    await expect(gate.run(() => 'illegal')).rejects.toBeInstanceOf(
      PublicationUnavailable,
    );
  } finally {
    await writer.terminate();
  }
});

test('a read admitted within grace gets its own exact acquisition watch', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(6 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const first = enter();
    parentPort.postMessage('held');
    Atomics.wait(sync, 0, 0, 1500);
    first();
    // Keep the worker alive but do not submit a second save after contention.
    const keepAlive = setTimeout(() => {}, 1300);
    try {
      enter()();
      Atomics.store(sync, 2, 1);
    } catch (error) {
      Atomics.store(sync, 2, error.code === 'writer_gate_contention' ? 2 : 3);
      Atomics.notify(sync, 2);
    }
  `,
  );
  const exited = once(writer, 'exit');
  const messages: unknown[] = [];
  writer.on('message', (event) => messages.push(event));
  try {
    expect(await once(writer, 'message')).toEqual(['held']);
    const gateWord = new BigInt64Array(gate.buffer);
    const read = gate.run(
      () => {
        const cutoff = Atomics.load(gateWord, 1);
        const acquired = Atomics.load(gateWord, 0) >> 12n;
        expect(acquired).toBeGreaterThan(cutoff - 10_000n);
        expect(acquired).toBeLessThan(cutoff);
        Atomics.wait(sync, 2, 0, 1200);
        expect(Atomics.load(sync, 2)).toBe(2);
        // Wait for the timer's own latch, with the main/HTTP thread blocked.
        const stopBy = performance.now() + 200;
        while (
          !(Atomics.load(gateWord, 0) & 64n) &&
          performance.now() < stopBy
        ) {
          // shared-state barrier
        }
        expect(Atomics.load(gateWord, 0) & 64n).toBe(64n);
      },
      undefined,
      'snapshot',
    );
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    // Keep the queued publication off CPU until the next save enters grace.
    const stopBy = performance.now() + 900;
    while (performance.now() < stopBy) {
      const state = Atomics.load(gateWord, 0);
      if (
        (state & 13n) === 1n &&
        Number(Atomics.load(gateWord, 1)) / 1000 - performance.now() <= 5
      )
        break;
    }
    await read;
    expect(await exited).toEqual([0]);
    const diagnostic = messages.flatMap((event) =>
      typeof event === 'object' && event && 'diagnostic' in event
        ? [event.diagnostic as GateDiagnostic]
        : [],
    );
    const timeout = messages.flatMap((event) =>
      typeof event === 'object' && event && 'timeout' in event
        ? [event.timeout as GateDiagnostic]
        : [],
    );
    expect(diagnostic).toEqual([
      {
        code: 'writer_gate_contention',
        writerWaitMs: expect.any(Number),
        readerState: 'held',
        readerKind: 'snapshot',
        heldMs: expect.any(Number),
        queuedMs: null,
      },
    ]);
    expect(diagnostic[0]!.writerWaitMs).toBeGreaterThanOrEqual(1000);
    expect(timeout).toEqual([
      {
        ...diagnostic[0],
        code: 'writer_gate_timeout',
        heldMs: expect.any(Number),
      },
    ]);
    expect(timeout[0]!.heldMs).toBeGreaterThanOrEqual(1000);
  } finally {
    await writer.terminate();
  }
});

function holdUntil(deadline: number, sync: Int32Array) {
  while (performance.now() < deadline)
    Atomics.wait(sync, 0, Atomics.load(sync, 0), deadline - performance.now());
}

test('a young reader after a writer pause can release before its deadline without stopping a successor', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(4 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const or = Atomics.or;
    Atomics.or = (words, index, value) => {
      // Deschedule the save after taking its start timestamp, before publishing
      // intent. Let the test admit a reader well inside that save's deadline.
      Atomics.wait(sync, 3, 0, 550);
      parentPort.postMessage('paused');
      Atomics.wait(sync, 0, 0, 1500);
      Atomics.or = or;
      return or(words, index, value);
    };
    try { enter()(); }
    catch (error) { notify(1, error.code === 'writer_gate_contention' ? 1 : -1); }
    // Let the actual timer run while the successor owns the gate.
    parentPort.on('message', () => {
      enter()();
      parentPort.close();
    });
  `,
  );
  const exited = once(writer, 'exit');
  const messages: unknown[] = [];
  writer.on('message', (event) => messages.push(event));
  const words = new BigInt64Array(gate.buffer);
  try {
    expect(await once(writer, 'message')).toEqual(['paused']);
    let first = 0n;
    const acquired = () => Atomics.load(words, 0) >> 12n;
    await gate.run(
      () => {
        first = acquired();
        Atomics.store(sync, 0, 1);
        Atomics.notify(sync, 0);
        Atomics.wait(sync, 1, 0, 1000);
        expect(Atomics.load(sync, 1)).toBe(1);
        expect(Atomics.load(words, 0) & 32n).toBe(32n);
        const deadline = Number(first) / 1000 + 1000;
        // Leave scheduling headroom before the final pre-deadline release.
        holdUntil(deadline - 225, sync);
        while (performance.now() < deadline - 70) {
          /* monotonic barrier */
        }
        expect(performance.now()).toBeLessThan(Number(first) / 1000 + 1000);
      },
      undefined,
      'preview',
    );
    await gate.run(() => {
      expect(acquired()).toBeGreaterThan(first);
      holdUntil(Number(first) / 1000 + 30 + 1000, sync);
      expect(Atomics.load(words, 0) & 64n).toBe(0n);
    });
    writer.postMessage('check');
    expect(await exited).toEqual([0]);
    const reports = messages.filter(
      (event) =>
        typeof event === 'object' &&
        event &&
        ('diagnostic' in event || 'timeout' in event),
    );
    expect(reports).toEqual([
      {
        diagnostic: {
          code: 'writer_gate_contention',
          writerWaitMs: expect.any(Number),
          readerState: 'held',
          readerKind: 'preview',
          heldMs: expect.any(Number),
          queuedMs: null,
        },
      },
    ]);
    const { diagnostic } = reports[0] as { diagnostic: GateDiagnostic };
    expect(diagnostic.writerWaitMs).toBeGreaterThanOrEqual(1000);
    expect(diagnostic.heldMs).toBeLessThan(1000);
  } finally {
    await writer.terminate();
  }
});

test('the grace cutoff closes even if the writer is paused before acquiring a free gate', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(5 * 4));
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    enter()(); // prefer a reader on the next contested free turn
    const cas = Atomics.compareExchange;
    Atomics.compareExchange = (words, index, before, after) => {
      Atomics.compareExchange = cas;
      parentPort.postMessage('paused');
      Atomics.wait(sync, 0, 0, 1000);
      return cas(words, index, before, after);
    };
    const release = enter();
    record(1);
    release();
  `,
  );
  const exited = once(writer, 'exit');
  try {
    await new Promise<void>((resolve) =>
      writer.on('message', (event) => {
        if (event === 'paused') resolve();
      }),
    );
    const words = new BigInt64Array(gate.buffer);
    const cutoff = Number(Atomics.load(words, 1)) / 1000;
    holdUntil(cutoff, sync);
    const read = gate.run(() => {
      Atomics.store(sync, Atomics.add(sync, 1, 1) + 2, 2);
    });
    // The first pump attempt ran synchronously against the free gate.
    expect(Atomics.load(sync, 1)).toBe(0);
    expect(Atomics.load(words, 0) & 15n).toBe(3n);
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    await read;
    expect(await exited).toEqual([0]);
    expect(Array.from(sync.slice(2, 4))).toEqual([1, 2]);
  } finally {
    await writer.terminate();
  }
});

test('continuous saves alternate with FIFO reads through cancel and release races', async () => {
  const gate = new PublicationPermit();
  const sync = new Int32Array(new SharedArrayBuffer(12 * 4));
  const words = new BigInt64Array(gate.buffer);
  // Both isolates use one frozen permit clock. Only the fixture's hang
  // guard uses elapsed time (performance.now has a shared origin).
  const realNow = performance.now.bind(performance);
  const deadline = realNow() + 20_000;
  const remaining = () => Math.max(0, deadline - realNow());
  const permitTime = 1_000;
  const writer = makeWriter(
    gate.buffer,
    sync,
    `
    const realNow = performance.now.bind(performance);
    const original = Object.getOwnPropertyDescriptor(performance, 'now');
    Object.defineProperty(performance, 'now', {
      configurable: true, value: () => ${permitTime},
    });
    try {
      let release = enter();
      parentPort.postMessage('held');
      if (Atomics.wait(sync, 0, 0, Math.max(0, ${deadline} - realNow())) === 'timed-out')
        throw new Error('Timed out waiting for reader intent');
      for (let round = 0; round < 4; round++) {
        record(1 + round);
        release();
        release = enter();
      }
      record(5);
      release();
    } finally {
      if (original) Object.defineProperty(performance, 'now', original);
      else delete performance.now;
    }
  `,
  );
  const clock = vi.spyOn(performance, 'now').mockReturnValue(permitTime);
  const first = new AbortController();
  const middle = new AbortController();
  const active = new AbortController();
  const rest = new AbortController();
  const exited = once(writer, 'exit');
  const expired = Promise.withResolvers<never>();
  const guard = setTimeout(
    () => expired.reject(new Error('Timed out coordinating permit turns')),
    remaining(),
  );
  const exercise = async () => {
    expect(await once(writer, 'message')).toEqual(['held']);
    const reject = () => {
      throw new Error('Canceled waiter acquired');
    };
    const a = expect(gate.run(reject, first.signal)).rejects.toBeInstanceOf(
      PublicationUnavailable,
    );
    const drop = expect(gate.run(reject, middle.signal)).rejects.toBeInstanceOf(
      PublicationUnavailable,
    );
    const reads = Array.from({ length: 4 }, (_, i) =>
      gate.run(
        () => {
          // A read cannot overlap a writer. Wait for the writer's next intent
          // before yielding this owner, so competition continues at every release.
          let state = Atomics.load(words, 0);
          expect(state & 12n).toBe(4n);
          Atomics.store(sync, Atomics.add(sync, 1, 1) + 2, 10 + i);
          if (i === 0) active.abort();
          // The real writer notifies this word when it publishes its intent.
          state = Atomics.load(words, 0);
          while (!(state & 1n)) {
            if (Atomics.wait(words, 0, state, remaining()) === 'timed-out')
              throw new Error('Timed out waiting for writer requeue');
            state = Atomics.load(words, 0);
          }
          expect(state & 12n).toBe(4n);
        },
        i === 0 ? active.signal : rest.signal,
      ),
    );
    const startTurns = async () => {
      // Cancel the middle waiter before it can become head and publish intent.
      middle.abort();
      first.abort();
      // The head's abort clears reader intent. Wait for the first surviving
      // read to republish it while the initial writer still holds the permit.
      let state = Atomics.load(words, 0);
      while (!(state & 2n)) {
        const wake = await Atomics.waitAsync(words, 0, state, remaining())
          .value;
        if (wake === 'timed-out')
          throw new Error('Timed out waiting for successor reader intent');
        state = Atomics.load(words, 0);
      }
      Atomics.store(sync, 0, 1);
      Atomics.notify(sync, 0);
    };
    await Promise.all([a, drop, ...reads, startTurns()]);
  };
  try {
    await Promise.race([Promise.all([exercise(), exited]), expired.promise]);
    expect(await exited).toEqual([0]);
    expect(Array.from(sync.slice(2, 11))).toEqual([
      1, 10, 2, 11, 3, 12, 4, 13, 5,
    ]);
  } finally {
    clearTimeout(guard);
    for (const controller of [first, middle, active, rest]) controller.abort();
    clock.mockRestore();
    await writer.terminate();
  }
});

test('queued-only expiry reports every fixed reader kind and never maps private data into a log', () => {
  const kinds = [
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
    'unknown',
  ] as const satisfies readonly (ReaderKind | 'unknown')[];
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1100);
  try {
    for (const kind of kinds) {
      const gate = new PublicationPermit();
      const words = new BigInt64Array(gate.buffer);
      // Hold a synthetic writer while enqueuing through the actual FIFO.
      Atomics.store(words, 0, 8n | 16n);
      const cancel = new AbortController();
      clock.mockReturnValueOnce(50).mockReturnValueOnce(50);
      const pending = gate.run(
        () => {},
        cancel.signal,
        kind === 'unknown' ? ('SENTINEL_PRIVATE_KIND' as ReaderKind) : kind,
      );
      void pending.catch(() => {});
      // The writer resumes after its cutoff with intent only, never a holder.
      Atomics.and(words, 0, ~8n);
      clock.mockReturnValueOnce(100);
      const warn = vi.fn();
      const fatal = vi.fn();
      const enter = writerPermit(
        gate.buffer,
        () => {},
        fatal,
        (event) => {
          const withPrivateFields = {
            ...event,
            url: '/SENTINEL_PRIVATE_PATH',
            itemId: 'SENTINEL_PRIVATE_ITEM',
            body: 'SENTINEL_PRIVATE_BODY',
            error: new Error('SENTINEL_PRIVATE_CAUSE'),
            token: 'SENTINEL_PRIVATE_TOKEN',
          };
          warn(publicationDiagnostic(withPrivateFields));
        },
      );
      expect(enter).toThrow(
        expect.objectContaining({ code: 'writer_gate_contention' }),
      );
      expect(fatal).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledExactlyOnceWith({
        code: 'writer_gate_contention',
        writerWaitMs: 1000,
        readerState: 'queued-only',
        readerKind: kind,
        heldMs: null,
        queuedMs: 1050,
        mainLoopGapMs: null,
        mainLoopSampleAgeMs: null,
        mainGcMs: null,
        mainGcCoverage: 'unavailable',
        rssBytes: null,
        mainHeapUsedBytes: null,
        memorySampleAgeMs: null,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('SENTINEL_PRIVATE');
      cancel.abort();
    }
  } finally {
    clock.mockRestore();
  }
});

test('telemetry reports exact ages and treats an interrupted sample as unavailable', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1100);
  const event: GateDiagnostic = {
    code: 'writer_gate_timeout',
    writerWaitMs: 1000,
    readerState: 'held',
    readerKind: 'stream',
    heldMs: 1010,
    queuedMs: null,
  };
  const sample = new BigInt64Array(
    new SharedArrayBuffer(7 * BigInt64Array.BYTES_PER_ELEMENT),
  );
  sample.set([2n, 1_000_000n, 12_000n, 4500n, 500_000n, 100_000n, 995_000n]);
  try {
    expect(
      publicationDiagnostic(event, sample.buffer as SharedArrayBuffer),
    ).toEqual({
      ...event,
      mainLoopGapMs: 12,
      mainLoopSampleAgeMs: 100,
      mainGcMs: 4.5,
      mainGcCoverage: 'partial',
      rssBytes: 500_000,
      mainHeapUsedBytes: 100_000,
      memorySampleAgeMs: 105,
    });
    Atomics.add(sample, 0, 1n);
    expect(
      publicationDiagnostic(event, sample.buffer as SharedArrayBuffer),
    ).toEqual(publicationDiagnostic(event));
  } finally {
    clock.mockRestore();
  }
});
