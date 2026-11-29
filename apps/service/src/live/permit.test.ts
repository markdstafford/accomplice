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
      const shared = new Int32Array(gate.buffer);
      const until = performance.now() + 200;
      while (!(Atomics.load(shared, 0) & 1) && performance.now() < until) {
        /* barrier */
      }
      expect(Atomics.load(shared, 0) & 1).toBe(1);
      record(2);
    });
    const b = gate.run(() => record(4));
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
    await Promise.all([a, b]);
    expect(await exited).toEqual([0]);
    expect(Array.from(sync.slice(2))).toEqual([1, 2, 3, 4]);
    expect(Math.max(...waits)).toBeLessThanOrEqual(250);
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
