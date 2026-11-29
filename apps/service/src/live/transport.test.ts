import { EventEmitter } from 'node:events';
import type { FastifyReply } from 'fastify';
import { streamEvent } from '@accomplice/contract';
import { ApplicationDatabase, openCommittedReader } from '@accomplice/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mutateScratch, registerScratch } from '../dev/scratch/actions.js';
import { scratchProvider } from '../dev/scratch/provider.js';
import { PublicationPermit } from './permit.js';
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
