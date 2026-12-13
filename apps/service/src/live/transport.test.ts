import { EventEmitter } from 'node:events';
import { sql } from 'drizzle-orm';

import type { FastifyReply } from 'fastify';
import { streamEvent } from '@accomplice/contract';
import { groupingDateChanged } from '@accomplice/views';
import {
  ApplicationDatabase,
  openCommittedReader,
  readLogHead,
  readViewReadFence,
  type CommittedReader,
} from '@accomplice/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mutateScratch, registerScratch } from '../dev/scratch/actions.js';
import { scratchProvider } from '../dev/scratch/provider.js';
import { decodeMarker } from './marker.js';
import { PublicationPermit, PublicationUnavailable } from './permit.js';
import { LiveProviders, type LiveProvider } from './providers.js';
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

type PrepareRest = NonNullable<LiveProvider['prepareRest']>;
type TestPlan = (...args: Parameters<PrepareRest>) => {
  steps(): Generator<void>;
  expired(): boolean;
};

function boundedTransport(
  prepare: TestPlan,
  workNow: () => number = () => 0,
  committedReader: CommittedReader = reader,
) {
  vi.useRealTimers();
  log.warn.mockClear();
  log.debug.mockClear();
  transport = new LiveTransport(
    committedReader,
    new PublicationPermit(),
    new LiveProviders([
      {
        ...scratchProvider,
        kind: 'conversation',
        prepareRest(...args) {
          const plan = prepare(...args);
          return { steps: plan.steps(), expired: plan.expired };
        },
      },
    ]),
    2,
    log,
    undefined,
    workNow,
  );
  return transport;
}

test.each(['snapshot', 'directory'] as const)(
  '%s yields, releases the writer, and restarts on a same-head change',
  async (route) => {
    let clock = 0;
    const seen: string[] = [];
    const initial = writer.read(readLogHead).head;
    boundedTransport(
      (scope, body) => ({
        expired: () => false,
        *steps() {
          const revision = readViewReadFence(scope()).revision;
          seen.push(revision);
          if (seen.length === 1) {
            setImmediate(() =>
              writer.transaction((tx) => {
                tx.db.run(
                  sql`INSERT INTO config_records VALUES ('ui', 'timeZone', '"UTC"', 1, 0)`,
                );
              }),
            );
            clock += 13;
            yield;
            throw new Error('stale read continued');
          }
          body.append('{"complete":true}');
        },
      }),
      () => clock,
    );
    const socket = new SocketResponse();
    if (route === 'snapshot')
      await transport.snapshot('scratch', socket.reply());
    else await transport.listViews(socket.reply());
    expect(writer.read(readLogHead).head).toBe(initial);
    expect(new Set(seen).size).toBe(2);
    expect(socket.bytes.map(String)).toEqual(['{"complete":true}']);
    expect(log.debug).toHaveBeenCalledWith(
      expect.objectContaining({ restarts: 1 }),
      expect.any(String),
    );
  },
);

test.each(['snapshot', 'directory'] as const)(
  '%s aborts on a genuine CPU overrun without sending a header',
  async (route) => {
    let clock = 0;
    const prepare = vi.fn<TestPlan>((_db, body) => ({
      expired: () => false,
      *steps() {
        body.append('{"partial":');
        clock += 26;
        yield;
      },
    }));
    boundedTransport(prepare, () => clock);
    const socket = new SocketResponse();
    await expect(
      route === 'snapshot'
        ? transport.snapshot('scratch', socket.reply())
        : transport.listViews(socket.reply()),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    expect(socket.headersSent).toBe(false);
    expect(socket.bytes).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      { code: route + '_work_budget_exceeded' },
      expect.any(String),
    );
    expect(prepare).toHaveBeenCalledTimes(1);
  },
);

test.each(['head', 'revision'])(
  'a changed %s after encoding discards the old response under the final fence',
  async (changed) => {
    writer.transaction(({ db }) =>
      db.run(
        sql`INSERT INTO config_records VALUES ('ui', 'timeZone', '"UTC"', 1, 0)`,
      ),
    );
    let renders = 0;
    let scopes = 0;
    boundedTransport(
      (scope, body, _id, marker) => ({
        expired: () => false,
        *steps() {
          renders++;
          body.append(
            JSON.stringify({
              marker,
              revision: readViewReadFence(scope()).revision,
            }),
          );
          yield;
        },
      }),
      () => 0,
      {
        ...reader,
        readCommitted(callback) {
          if (++scopes === 2) {
            writer.transaction((tx) => {
              if (changed === 'revision')
                tx.db
                  .run(sql`UPDATE config_records SET value_json = '"Europe/London"'
                WHERE namespace = 'ui' AND key = 'timeZone'`);
              else
                mutateScratch(tx, {
                  route: 'hideScratchItem',
                  params: { id: 'one' },
                  body: undefined,
                });
            });
          }
          return reader.readCommitted(callback);
        },
      },
    );
    const socket = new SocketResponse();
    await transport.snapshot('scratch', socket.reply());
    expect(renders).toBe(2);
    const { marker, revision } = JSON.parse(String(socket.bytes[0]));
    expect(decodeMarker(marker)?.position).toBe(writer.read(readLogHead).head);
    expect(revision).toBe(writer.read(readViewReadFence).revision);
  },
);

test('a grouping day that expires during assembly triggers a fresh attempt', async () => {
  let wall = Date.parse('2026-12-13T07:59:59Z');
  let plans = 0;
  boundedTransport((_scope, body) => {
    const changed = groupingDateChanged(wall, 'America/Los_Angeles');
    const plan = ++plans;
    return {
      expired: () => changed(wall),
      *steps() {
        body.append(JSON.stringify({ plan }));
        if (plan === 1)
          setImmediate(() => {
            wall += 2000;
          });
        yield;
      },
    };
  });
  const socket = new SocketResponse();
  await transport.snapshot('scratch', socket.reply());
  expect(socket.bytes.map(String)).toEqual(['{"plan":2}']);
});

test('bounded publication aborts rather than retrying an overrun at final admission', async () => {
  let clock = 0;
  let scopes = 0;
  boundedTransport(
    (_scope, body) => ({
      expired: () => false,
      *steps() {
        body.append('{}');
        yield;
      },
    }),
    () => clock,
    {
      ...reader,
      readCommitted(callback) {
        if (++scopes === 2) clock += 26;
        return reader.readCommitted(callback);
      },
    },
  );
  const socket = new SocketResponse();
  await expect(
    transport.snapshot('scratch', socket.reply()),
  ).rejects.toBeInstanceOf(PublicationUnavailable);
  expect(scopes).toBe(2);
  expect(socket.headersSent).toBe(false);
  expect(log.warn).toHaveBeenCalledWith(
    { code: 'snapshot_work_budget_exceeded' },
    expect.any(String),
  );
});

test('a native submission overrun is observed after the irrevocable success', async () => {
  let clock = 0;
  boundedTransport(
    (_scope, body) => ({
      expired: () => false,
      *steps() {
        body.append('{}');
        yield;
      },
    }),
    () => clock,
  );
  class SlowSocket extends SocketResponse {
    override end(data: string) {
      super.end(data);
      clock += 26;
    }
  }
  const socket = new SlowSocket();
  await transport.snapshot('scratch', socket.reply());
  expect(socket.bytes.map(String)).toEqual(['{}']);
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'snapshot_submission_overrun',
      submissionMs: 26,
    }),
    expect.any(String),
  );
});

test('continued invalidation is limited to three attempts', async () => {
  let rendered = 0;
  boundedTransport((_db, body) => ({
    expired: () => true,
    *steps() {
      rendered++;
      body.append('{}');
      yield;
    },
  }));
  const socket = new SocketResponse();
  await expect(transport.listViews(socket.reply())).rejects.toBeInstanceOf(
    PublicationUnavailable,
  );
  expect(rendered).toBe(3);
  expect(log.warn).toHaveBeenCalledWith(
    { code: 'view_read_invalidated' },
    expect.any(String),
  );
  expect(socket.bytes).toEqual([]);
});

test.each(['disconnect', 'shutdown'])(
  '%s discards a preparation before admission',
  async (end) => {
    boundedTransport((_db, body) => ({
      expired: () => false,
      *steps() {
        body.append('{}');
        setImmediate(() =>
          end === 'disconnect' ? socket.destroy() : transport.closeStreams(),
        );
        yield;
      },
    }));
    const socket = new SocketResponse();
    await expect(transport.listViews(socket.reply())).rejects.toBeInstanceOf(
      PublicationUnavailable,
    );
    expect(socket.bytes).toEqual([]);
    expect(socket.listenerCount('close')).toBe(0);
  },
);
