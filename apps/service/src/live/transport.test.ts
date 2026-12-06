import { EventEmitter } from 'node:events';
import type { FastifyReply } from 'fastify';
import { streamEvent } from '@accomplice/contract';
import {
  ApplicationDatabase,
  openCommittedReader,
  readLogHead,
  type CommittedReader,
  type ReadDatabase,
} from '@accomplice/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mutateScratch, registerScratch } from '../dev/scratch/actions.js';
import { scratchProvider } from '../dev/scratch/provider.js';
import { decodeMarker } from './marker.js';
import { PublicationPermit, PublicationUnavailable } from './permit.js';
import { LiveProviders } from './providers.js';
import { LiveTransport } from './transport.js';

class SocketResponse extends EventEmitter {
  headersSent = false;
  destroyed = false;
  writableNeedDrain = false;
  writableEnded = false;
  bytes: string[] = [];
  writeHead(_status: number, readonlyHeaders: Record<string, string>) {
    expect(readonlyHeaders['Cache-Control']).toBe('no-store');
    this.headersSent = true;
  }
  write(data: string) {
    this.bytes.push(data);
    return true;
  }
  end(data: string) {
    this.write(data);
    this.writableEnded = true;
    this.emit('close');
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
  reply() {
    return { raw: this, hijack() {} } as unknown as FastifyReply;
  }
  events() {
    return this.bytes.flatMap((part) =>
      part
        .trim()
        .split('\n\n')
        .filter(Boolean)
        .map((line) => streamEvent.parse(JSON.parse(line.slice(6)))),
    );
  }
}

let root: string;
let writer: ApplicationDatabase;
let reader: ReturnType<typeof openCommittedReader>;
let transport: LiveTransport;
const views = new Set(['scratch']);
const log = { warn: vi.fn(), debug: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), 'accomplice-publication-'));
  const filename = join(root, 'views.sqlite');
  writer = new ApplicationDatabase(filename);
  writer.migrate();
  registerScratch(writer);
  reader = openCommittedReader(filename);
  transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([scratchProvider]),
    2,
    log,
    undefined,
    () => 0,
  );
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'createScratchItem',
      params: undefined,
      body: { id: 'one', title: 'fixture', rank: 0 },
    }),
  );
});
afterEach(() => {
  transport.closeStreams();
  reader.close();
  writer.close();
  rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
});

test('a raw subscription checks current denials and heartbeats recover missed wakes', async () => {
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'hideScratchItem',
      params: { id: 'one' },
      body: undefined,
    }),
  );
  const socket = new SocketResponse();
  await transport.stream(views, undefined, socket.reply());
  expect(socket.events().map(({ type }) => type)).toEqual([
    'withdrawn',
    'caught-up',
  ]);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(socket.events()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(socket.events().at(-1)).toEqual({ type: 'heartbeat', position: 4 });
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'restoreScratchItem',
      params: { id: 'one' },
      body: undefined,
    }),
  );
  await vi.advanceTimersByTimeAsync(15_000);
  expect(
    socket
      .events()
      .slice(3)
      .map(({ type }) => type),
  ).toEqual(['entered', 'count', 'caught-up', 'heartbeat']);
  const snapshot = new SocketResponse();
  await transport.snapshot('scratch', snapshot.reply());
  expect(JSON.parse(snapshot.bytes[0]!)).toMatchObject({
    count: 1,
    items: [{ fields: { title: 'fixture' } }],
  });
});

test('backpressure closes the socket without admitting subsequent content', async () => {
  const socket = new SocketResponse();
  await transport.stream(views, undefined, socket.reply());
  socket.writableNeedDrain = true;
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'setScratchTitle',
      params: { id: 'one' },
      body: { title: 'new title' },
    }),
  );
  transport.wake();
  await vi.advanceTimersByTimeAsync(0);
  expect(socket.destroyed).toBe(true);
  expect(socket.events().map(({ type }) => type)).toEqual(['caught-up']);
  expect(log.warn).toHaveBeenCalledWith(
    { code: 'stream_backpressure' },
    expect.any(String),
  );
});

test('wall-clock delay is diagnosed but does not spend the snapshot CPU budget', async () => {
  const saved = performance.now();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(saved);
  try {
    const delayed: CommittedReader = {
      readCommitted(fn) {
        const result = reader.readCommitted(fn);
        clock.mockReturnValue(saved + 100);
        return result;
      },
      close: () => reader.close(),
    };
    transport = new LiveTransport(
      delayed,
      new PublicationPermit(),
      new LiveProviders([scratchProvider]),
      2,
      log,
    );
    const snapshot = new SocketResponse();
    await transport.snapshot('scratch', snapshot.reply());
    expect(snapshot.bytes).toHaveLength(1);
    expect(log.debug).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'snapshot_admitted', holdMs: 100 }),
      'snapshot publication',
    );
  } finally {
    clock.mockRestore();
  }
});

test('a snapshot reaching the work deadline emits no bytes', async () => {
  let now = 0;
  const delayed: CommittedReader = {
    readCommitted(fn) {
      const result = reader.readCommitted(fn);
      now = 25;
      return result;
    },
    close: () => reader.close(),
  };
  transport = new LiveTransport(
    delayed,
    new PublicationPermit(),
    new LiveProviders([scratchProvider]),
    2,
    log,
    undefined,
    () => now,
  );
  const snapshot = new SocketResponse();
  await expect(transport.snapshot('scratch', snapshot.reply())).rejects.toThrow(
    PublicationUnavailable,
  );
  expect(snapshot.bytes).toEqual([]);
  expect(log.warn).toHaveBeenCalledWith(
    { code: 'snapshot_work_budget_exceeded' },
    'snapshot not admitted',
  );
});

test('indexed snapshot pages are discarded as a unit when the committed head changes', async () => {
  vi.useRealTimers();
  let attempts = 0;
  const released = vi.fn();
  const provider = {
    ...scratchProvider,
    pagedSnapshot(db: ReadDatabase) {
      const attempt = ++attempts;
      const head = readLogHead(db).head;
      const items: string[] = [];
      return {
        items,
        directory: { views: [] },
        readPage() {
          items.push(
            JSON.stringify({
              itemRef: { kind: 'scratch', id: String(items.length) },
              fields: { title: 'head ' + head },
            }),
          );
          if (attempt === 1) {
            // Commit between reader turns, never from inside the read.
            setImmediate(() => {
              writer.transaction((tx) =>
                mutateScratch(tx, {
                  route: 'setScratchTitle',
                  params: { id: 'one' },
                  body: { title: 'replacement' },
                }),
              );
              released();
            });
          }
          return items.length === 2;
        },
      };
    },
  };
  transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([provider]),
    2,
    log,
  );
  const response = new SocketResponse();
  await transport.snapshot('scratch', response.reply());
  expect(released).toHaveBeenCalledTimes(1);
  expect(attempts).toBe(2);
  const expected = writer.read(readLogHead).head;
  const snapshot = JSON.parse(response.bytes[0]!);
  expect(decodeMarker(snapshot.marker)?.position).toBe(expected);
  expect(snapshot.count).toBe(2);
  expect(
    snapshot.items.map(
      ({ fields }: { fields: { title: string } }) => fields.title,
    ),
  ).toEqual(['head ' + expected, 'head ' + expected]);
});

test('the snapshot CPU guard also fails closed on a later indexed page', async () => {
  vi.useRealTimers();
  let cpu = 0;
  let pages = 0;
  transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([
      {
        ...scratchProvider,
        pagedSnapshot: () => ({
          items: [],
          directory: { views: [] },
          readPage() {
            if (++pages === 2) cpu = 25;
            return pages === 2;
          },
        }),
      },
    ]),
    2,
    log,
    undefined,
    () => cpu,
  );
  const response = new SocketResponse();
  await expect(transport.snapshot('scratch', response.reply())).rejects.toThrow(
    PublicationUnavailable,
  );
  expect(pages).toBe(2);
  expect(response.bytes).toEqual([]);
});

test('expiry before socket admission rejects the entire replay and requires a snapshot', async () => {
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'createScratchItem',
      params: undefined,
      body: { id: 'two', title: 'two', rank: 0 },
    }),
  );
  const { databaseId, head: position } = reader.readCommitted(readLogHead);
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'setScratchTitle',
      params: { id: 'one' },
      body: { title: 'permitted' },
    }),
  );
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'hideScratchItem',
      params: { id: 'two' },
      body: undefined,
    }),
  );
  const { head } = reader.readCommitted(readLogHead);
  let now = 0;
  const delayed: CommittedReader = {
    readCommitted(fn) {
      const result = reader.readCommitted(fn);
      // Only the first batch crosses the deadline, after rendering but before admission.
      now = 25;
      return result;
    },
    close: () => reader.close(),
  };
  transport = new LiveTransport(
    delayed,
    new PublicationPermit(),
    new LiveProviders([scratchProvider]),
    3,
    log,
    undefined,
    () => now,
  );

  const rejected = new SocketResponse();
  await transport.stream(views, { databaseId, position }, rejected.reply());
  expect(rejected.writableEnded).toBe(true);
  expect(rejected.events()).toEqual([
    { type: 'snapshot-required', position: head, reason: 'not-replayable' },
  ]);

  // At a constant clock the same retained range is replayable.
  const unexpired = new SocketResponse();
  await transport.stream(views, { databaseId, position }, unexpired.reply());
  expect(unexpired.events().map(({ type }) => type)).toEqual([
    'withdrawn',
    'property',
    'count',
    'caught-up',
  ]);

  // Reopening at a replacement snapshot yields a denial at the head, not the logged withdrawal.
  const snapshot = new SocketResponse();
  await transport.snapshot('scratch', snapshot.reply());
  const { marker } = JSON.parse(snapshot.bytes[0]!);
  expect(decodeMarker(marker)).toEqual({ databaseId, position: head });
  const recovered = new SocketResponse();
  await transport.stream(views, decodeMarker(marker), recovered.reply());
  expect(recovered.events()).toEqual([
    {
      type: 'withdrawn',
      itemRefs: [{ kind: 'scratch', id: 'two' }],
      position: head,
      early: true,
    },
    { type: 'caught-up', position: head, marker },
  ]);
});
