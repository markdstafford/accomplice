/// <reference lib="es2024.sharedmemory" />
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { PublicationPermit, PublicationUnavailable } from './permit.js';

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
        (ms) => parentPort.postMessage({ ms }), () => parentPort.postMessage({ timeout: true }));
      const record = (value) => Atomics.store(sync, Atomics.add(sync, 1, 1) + 2, value);
      ${script}
    })().catch(() => { process.exitCode = 1; });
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
    expect(messages).toContainEqual({ timeout: true });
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
    expect(
      messages.filter(
        (event) => typeof event === 'object' && event && 'timeout' in event,
      ),
    ).toHaveLength(1);
  } finally {
    await writer.terminate();
  }
});
