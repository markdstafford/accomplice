import {
  initialHealth,
  monotonicMilliseconds,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { BrowseProofPending } from '../browse-proof-basis.js';
import { advance } from './transport.js';
import { WorkBudgetExceeded } from './replay.js';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { sql } from 'drizzle-orm';

import Fastify, { type FastifyReply } from 'fastify';
import { routes, streamEvent } from '@accomplice/contract';
import * as conversations from '@accomplice/conversations';
import { createAttentionLive } from '../attention-live.js';
import {
  addMessage,
  referenceFixture,
  viewer,
} from '../reference-resolution.test-support.js';
import { groupingDateChanged, type ViewHandoff } from '@accomplice/views';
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
import {
  LiveProviders,
  UnsafeProjection,
  type LiveProvider,
} from './providers.js';
import { LiveTransport, type RestReadFixture } from './transport.js';

class SocketResponse extends EventEmitter {
  statusCode?: number;
  headersSent = false;
  shouldKeepAlive = true;
  destroyed = false;
  writableNeedDrain = false;
  writableEnded = false;
  bytes: string[] = [];
  writeHead(status: number, readonlyHeaders: Record<string, string>) {
    expect(readonlyHeaders['Cache-Control']).toBe('no-store');
    this.statusCode = status;
    this.headersSent = true;
  }
  write(data: string) {
    this.bytes.push(data);
    return true;
  }
  end(data?: string) {
    if (data !== undefined) this.write(data);
    this.writableEnded = true;
    this.emit('close');
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
  reply() {
    return {
      raw: this,
      request: { url: '/fixture' },
      hijack() {},
    } as unknown as FastifyReply;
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

function reconcilingTransport(built = true) {
  let ready = false;
  transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([
      { ...scratchProvider, ready: () => ready, reconciling: () => built },
    ]),
    2,
    log,
    undefined,
    () => 0,
  );
  return {
    settle() {
      ready = true;
      transport.wake();
    },
  };
}

test('Fastify keeps the opening response pending until reconciliation', async () => {
  vi.useRealTimers();
  const f = reconcilingTransport();
  const app = Fastify();
  const returned = Promise.withResolvers<void>();
  app.get('/stream', async (_request, reply) => {
    await transport.stream(views, undefined, reply);
    returned.resolve();
  });
  try {
    const response = app.inject({ url: '/stream', payloadAsStream: true });
    await returned.promise;
    // Let Fastify process the handler's return before the next commit.
    await new Promise<void>((resolve) => setImmediate(resolve));
    f.settle();
    const result = await response;
    try {
      expect(result.headers['content-type']).toBe('text/event-stream');
    } finally {
      result.raw.res.destroy();
    }
  } finally {
    transport.closeStreams();
    await app.close();
  }
});

test('an opening stream waits for views to reconcile instead of forcing a resnapshot', async () => {
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'hideScratchItem',
      params: { id: 'one' },
      body: undefined,
    }),
  );
  const f = reconcilingTransport();
  const socket = new SocketResponse();
  await transport.stream(views, undefined, socket.reply());
  // A commit burst lands while the views are still reconciling.
  writer.transaction((tx) =>
    mutateScratch(tx, {
      route: 'createScratchItem',
      params: undefined,
      body: { id: 'two', title: 'later', rank: 1 },
    }),
  );
  transport.wake();
  await vi.advanceTimersByTimeAsync(14_000);
  expect(socket.headersSent).toBe(false);
  expect(socket.bytes).toEqual([]);
  f.settle();
  await vi.advanceTimersByTimeAsync(0);
  // The first batch keeps its opening semantics, including current denials.
  expect(socket.headersSent).toBe(true);
  expect(socket.events().map(({ type }) => type)).toEqual([
    'withdrawn',
    'caught-up',
  ]);
});

test('an opening stream refuses at once while a view is rebuilding', async () => {
  reconcilingTransport(false);
  log.warn.mockClear();
  const socket = new SocketResponse();
  await transport.stream(views, undefined, socket.reply());
  expect(socket.events()).toEqual([
    expect.objectContaining({
      type: 'snapshot-required',
      reason: 'not-replayable',
    }),
  ]);
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'not-replayable', views: 'rebuilding' }),
    expect.any(String),
  );
});

test('an opening stream still waiting at the heartbeat falls back to a resnapshot', async () => {
  reconcilingTransport();
  log.warn.mockClear();
  const socket = new SocketResponse();
  await transport.stream(views, undefined, socket.reply());
  await vi.advanceTimersByTimeAsync(14_999);
  expect(socket.bytes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(socket.events()).toEqual([
    expect.objectContaining({
      type: 'snapshot-required',
      reason: 'not-replayable',
    }),
  ]);
  expect(socket.writableEnded).toBe(true);
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'not-replayable',
      views: 'reconcile-wait-expired',
    }),
    expect.any(String),
  );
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

const lag = {
  behind: [{ view: 'local-all', ready: true, input: 3, applied: 2 }],
  dirtyItems: 1,
  head: 7,
  recent: [{ kind: 'views.fenced', count: 1 }],
};
function handoffTransport(
  fixture: RestReadFixture,
  mode: 'prefix' | 'ordinary' | 'ready' = 'prefix',
) {
  vi.useRealTimers();
  log.warn.mockClear();
  log.debug.mockClear();
  const pending: ViewHandoff = {
    databaseId: writer.read(readLogHead).databaseId,
    publication: 'p-10',
    state: 'pending',
  };
  let handoff = mode === 'prefix' ? pending : undefined;
  let ready = mode === 'ready';
  let built = true;
  let fresh = false;
  let elapsed = 0;
  let saves = 0;
  const readiness = vi.fn(() => ready);
  const readLag = vi.fn(() => lag);
  const proof = vi.fn(() => handoff);
  const permit = new PublicationPermit();
  transport = new LiveTransport(
    reader,
    permit,
    new LiveProviders([
      {
        ...scratchProvider,
        kind: 'conversation',
        views: ['local-catch-up', 'local-all'],
        ready: readiness,
        reconciling: () => built,
        restHandoff: proof,
        lag: readLag,
        prepareRest(_db, body) {
          return {
            expired: () => false,
            steps: (function* () {
              body.append(fresh ? '{"fresh":true}' : '{"old":true}');
              yield;
            })(),
          };
        },
      },
    ]),
    2,
    log,
    undefined,
    () => 0,
    fixture,
    () => elapsed,
  );
  return {
    permit,
    readiness,
    proof,
    readLag,
    clock(ms: number, wake = true) {
      elapsed = ms;
      if (wake) transport.wake();
    },
    commit(prefix = true) {
      writer.transaction((tx) =>
        mutateScratch(tx, {
          route: 'setScratchTitle',
          params: { id: 'one' },
          body: { title: 'published ' + ++saves },
        }),
      );
      handoff = prefix ? pending : undefined;
      ready = false;
      transport.wake();
    },
    settle() {
      handoff = { ...pending, state: 'settled' };
      fresh = ready = true;
      transport.wake();
    },
    changeProof(publication?: string) {
      handoff = publication ? { ...pending, publication } : undefined;
      transport.wake();
    },
    rebuild(publication?: string) {
      built = false;
      this.changeProof(publication);
    },
  };
}

test.each(['directory', 'snapshot'] as const)(
  '%s that prepared old bytes waits without a permit and admits the newer head',
  async (route) => {
    const parked = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const trace = vi.fn<RestReadFixture['trace']>((event) => {
      if (event.kind === 'waiting') waiting.resolve();
    });
    let prepared = false;
    const f = handoffTransport(
      {
        trace,
        afterPrepare() {
          if (prepared) return;
          prepared = true;
          parked.resolve();
          return release.promise;
        },
      },
      'ready',
    );
    const socket = new SocketResponse();
    const oldHead = writer.read(readLogHead).head;
    const result =
      route === 'directory'
        ? transport.listViews(socket.reply())
        : transport.snapshot('local-catch-up', socket.reply());
    await parked.promise;
    // Only the read is parked. Both writer turns take the normal permit.
    await f.permit.run(() => f.commit());
    const newHead = writer.read(readLogHead).head;
    expect(newHead).toBeGreaterThan(oldHead);
    release.resolve();
    await waiting.promise;
    expect(socket.headersSent).toBe(false);
    await f.permit.run(() => f.settle());
    await result;
    expect(socket.statusCode).toBe(200);
    expect(socket.bytes.map(String)).toEqual(['{"fresh":true}']);
    expect(trace.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'waiting', path: '/fixture' },
      {
        kind: 'admitted',
        path: '/fixture',
        firstHead: oldHead,
        head: newHead,
        waitedMs: expect.any(Number),
      },
    ]);
    expect(log.debug).toHaveBeenCalledWith(
      expect.objectContaining({ restarts: 1 }),
      expect.any(String),
    );
  },
);

const waitModes = ['prefix', 'ordinary'] as const;

test.each(waitModes)(
  '%s rechecks after registering even if settlement wins the subscription race',
  async (mode) => {
    const f = handoffTransport(
      {
        trace(event) {
          if (event.kind === 'waiting') f.settle();
        },
      },
      mode,
    );
    const socket = new SocketResponse();
    await transport.listViews(socket.reply());
    expect(socket.bytes.map(String)).toEqual(['{"fresh":true}']);
  },
);

test.each(waitModes)(
  '%s absolute wait timeout sends no bytes and a later settled read succeeds',
  async (mode) => {
    const waiting = Promise.withResolvers<void>();
    const f = handoffTransport({ trace: () => waiting.resolve() }, mode);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const expired = new SocketResponse();
    const another = new SocketResponse();
    const refusals = [expired, another].map((socket) =>
      expect(transport.listViews(socket.reply())).rejects.toBeInstanceOf(
        PublicationUnavailable,
      ),
    );
    await waiting.promise;
    await nextTurn();
    f.clock(751);
    await nextTurn();
    expect(f.readLag).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    f.clock(1300, false);
    vi.advanceTimersByTime(1300); // No commit is required to expire a stuck wait.
    await Promise.all(refusals);
    expect(expired.headersSent || another.headersSent).toBe(false);
    expect(f.readLag).not.toHaveBeenCalled(); // The refusal does not await diagnostics.
    await nextTurn();
    expect(f.readLag).toHaveBeenCalledTimes(mode === 'ordinary' ? 1 : 0);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(
      {
        code:
          mode === 'prefix'
            ? 'view_handoff_timeout'
            : 'view_reconciliation_timeout',
        route: 'directory',
        importing: false,
        durationMs: 1300,
        restarts: 0,
        ...(mode === 'ordinary' && {
          lagObserved: 'at_or_after_expiry',
          ...lag,
        }),
      },
      expect.any(String),
    );
    f.settle();
    const current = new SocketResponse();
    await transport.listViews(current.reply());
    expect(current.bytes.map(String)).toEqual(['{"fresh":true}']);
  },
);

test.each([undefined, 'p-11'])(
  'a waiting request refuses a rebuild (%s) instead of following a new handoff',
  async (publication) => {
    const waiting = Promise.withResolvers<void>();
    const f = handoffTransport({
      trace(event) {
        if (event.kind === 'waiting') waiting.resolve();
      },
    });
    const socket = new SocketResponse();
    const refused = expect(
      transport.listViews(socket.reply()),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    await waiting.promise;
    f.rebuild(publication);
    await refused;
    expect(socket.headersSent).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      {
        code: 'directory_unsafe_projection',
        reason: 'wait_ineligible',
        importing: false,
        waitedForHandoff: true,
        firstHead: expect.any(Number),
      },
      expect.any(String),
    );
    expect(f.readLag).not.toHaveBeenCalled();
  },
);

test.each(['judgment', 'replacement', 'expiry'] as const)(
  'prefix precedence yields to ordinary eligibility on %s without resetting the cutoff',
  async (trigger) => {
    const waiting = Promise.withResolvers<void>();
    const f = handoffTransport({
      trace(event) {
        if (event.kind === 'waiting') waiting.resolve();
      },
    });
    const socket = new SocketResponse();
    const result = transport.listViews(socket.reply());
    const done =
      trigger === 'expiry'
        ? expect(result).rejects.toBeInstanceOf(PublicationUnavailable)
        : result;
    await waiting.promise;
    expect(log.debug).toHaveBeenCalledWith(
      { code: 'view_handoff_wait', route: 'directory' },
      expect.any(String),
    );
    f.clock(750);
    if (trigger === 'replacement') f.changeProof('p-11');
    else await f.permit.run(() => f.commit(false));
    await nextTurn();
    const calls = f.proof.mock.calls.length;
    f.clock(1200);
    await f.permit.run(() => f.commit(false));
    f.changeProof('p-12');
    await nextTurn();
    expect(f.proof).toHaveBeenCalledTimes(calls); // Never follow another publication.
    expect(socket.headersSent).toBe(false);
    if (trigger === 'expiry') f.clock(1300);
    else f.settle();
    await done;
    if (trigger === 'expiry') {
      await nextTurn();
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'view_reconciliation_timeout',
          durationMs: 1300,
        }),
        expect.any(String),
      );
    } else {
      expect(socket.bytes.map(String)).toEqual(['{"fresh":true}']);
      expect(log.debug).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'directory_admitted', restarts: 0 }),
        expect.any(String),
      );
    }
  },
);

test.each(['settles', 'expires', 'cannot-repark'] as const)(
  'after prefix settlement a further judgment parks ordinarily and %s on the original budget',
  async (outcome) => {
    const first = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    let waits = 0;
    const f = handoffTransport({
      trace(event) {
        if (event.kind !== 'waiting') return;
        if (++waits === 1) first.resolve();
        else second.resolve();
      },
      afterPrepare() {
        prepared.resolve();
        if (waits === 1) return release.promise;
      },
    });
    const socket = new SocketResponse();
    const result = transport.listViews(socket.reply());
    const done =
      outcome !== 'settles'
        ? expect(result).rejects.toBeInstanceOf(PublicationUnavailable)
        : result;
    await first.promise;
    f.clock(800);
    f.settle();
    await prepared.promise;
    f.clock(outcome === 'cannot-repark' ? 1400 : 1050);
    await f.permit.run(() => f.commit(false));
    release.resolve();
    if (outcome !== 'cannot-repark') await second.promise;
    else await done;
    expect(waits).toBe(outcome === 'cannot-repark' ? 1 : 2);
    expect(socket.headersSent).toBe(false);
    if (outcome === 'expires') f.clock(1300);
    else if (outcome === 'settles') f.settle();
    if (outcome !== 'cannot-repark') await done;
    if (outcome !== 'settles') {
      await nextTurn();
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'view_reconciliation_timeout',
          durationMs: outcome === 'expires' ? 1300 : 1400,
          restarts: 1,
        }),
        expect.any(String),
      );
    } else {
      expect(socket.bytes.map(String)).toEqual(['{"fresh":true}']);
      expect(log.debug).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'directory_admitted', restarts: 1 }),
        expect.any(String),
      );
    }
  },
);

test.each(['request', 'park'] as const)(
  'a late first park expires when the controlled %s timer reaches the original request deadline',
  async (timer) => {
    const parked = Promise.withResolvers<void>();
    let elapsed = 0;
    const scheduled = new Map<() => void, number>();
    const f = handoffTransport(
      {
        clock: {
          now: () => elapsed,
          schedule(expire, delayMs) {
            scheduled.set(expire, elapsed + delayMs);
            return () => {
              scheduled.delete(expire);
            };
          },
        },
        afterPrepare() {
          elapsed = 1000;
          f.commit(false);
          return undefined;
        },
        trace(event) {
          if (event.kind === 'waiting') parked.resolve();
        },
      },
      'ready',
    );
    const socket = new SocketResponse();
    const done = expect(
      transport.listViews(socket.reply()),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    await parked.promise;
    expect([...scheduled.values()]).toEqual([2000, 2000]);
    elapsed = 1999;
    transport.wake();
    await nextTurn();
    expect(log.warn).not.toHaveBeenCalled();
    elapsed = 2000;
    const expire = [...scheduled.keys()][timer === 'request' ? 0 : 1]!;
    expire(); // Either timer can end the wait without a committed-change wake.
    await done;
    expect(scheduled.size).toBe(0);
    await nextTurn();
    expect(socket.headersSent).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'view_reconciliation_timeout',
        durationMs: 1000,
        restarts: 1,
      }),
      expect.any(String),
    );
  },
);

test('settled preparation may finish after the wait cutoff', async () => {
  const f = handoffTransport(
    {
      trace(event) {
        if (event.kind === 'waiting') {
          f.clock(1200);
          f.settle();
        }
      },
      afterPrepare() {
        f.clock(1400);
        return undefined;
      },
    },
    'ordinary',
  );
  const socket = new SocketResponse();
  await transport.listViews(socket.reply());
  expect(socket.bytes.map(String)).toEqual(['{"fresh":true}']);
});

test('a parked read refuses a different logical database even when it is settled', async () => {
  const parked = Promise.withResolvers<void>();
  const f = handoffTransport(
    {
      trace(event) {
        if (event.kind === 'waiting') parked.resolve();
      },
    },
    'ordinary',
  );
  const socket = new SocketResponse();
  const done = expect(
    transport.listViews(socket.reply()),
  ).rejects.toBeInstanceOf(PublicationUnavailable);
  await parked.promise;
  writer.transaction(({ db }) =>
    db.run(sql`UPDATE meta SET database_id = 'replacement'`),
  );
  f.settle();
  await done;
  expect(socket.headersSent).toBe(false);
});

test('a refused read with nothing to wait for logs which views were behind', async () => {
  const f = handoffTransport({ trace() {} });
  f.rebuild();
  await expect(
    transport.listViews(new SocketResponse().reply()),
  ).rejects.toBeInstanceOf(PublicationUnavailable);
  expect(log.warn).toHaveBeenCalledExactlyOnceWith(
    {
      code: 'directory_unsafe_projection',
      reason: 'views_unsettled',
      importing: false,
      waitedForHandoff: false,
      firstHead: expect.any(Number),
      ...lag,
    },
    expect.any(String),
  );
});

test('an ordinary park refuses as soon as one of the built views starts rebuilding', async () => {
  const waiting = Promise.withResolvers<void>();
  const f = handoffTransport(
    {
      trace: () => waiting.resolve(),
    },
    'ordinary',
  );
  const socket = new SocketResponse();
  const refused = expect(
    transport.listViews(socket.reply()),
  ).rejects.toBeInstanceOf(PublicationUnavailable);
  await waiting.promise;
  f.rebuild();
  await refused;
  expect(socket.headersSent).toBe(false);
  expect(f.readLag).not.toHaveBeenCalled();
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      reason: 'wait_ineligible',
      waitedForHandoff: false,
    }),
    expect.any(String),
  );
});

test.each(['prefix', 'ordinary', 'mixed'] as const)(
  '%s waiters share preparation capacity, release it on disconnect, and cancel on shutdown',
  async (mode) => {
    const full = Promise.withResolvers<void>();
    const replaced = Promise.withResolvers<void>();
    let count = 0;
    const f = handoffTransport(
      {
        trace(event) {
          if (event.kind !== 'waiting') return;
          count++;
          if (mode === 'mixed' && count === 8) f.changeProof();
          if (count === 16) full.resolve();
          if (count === 17) replaced.resolve();
        },
      },
      mode === 'mixed' ? 'prefix' : mode,
    );
    const turns = vi.spyOn(f.permit, 'run');
    const sockets = Array.from({ length: 16 }, () => new SocketResponse());
    const results = sockets.map((socket) =>
      expect(transport.listViews(socket.reply())).rejects.toBeInstanceOf(
        PublicationUnavailable,
      ),
    );
    await full.promise;
    await nextTurn();
    expect(turns).toHaveBeenCalledTimes(16);
    f.readiness.mockClear();
    for (let burst = 0; burst < 4; burst++) {
      for (let commit = 0; commit < 5; commit++) transport.wake();
      await nextTurn();
    }
    expect(f.readiness).toHaveBeenCalledTimes(4);
    expect(turns).toHaveBeenCalledTimes(16);
    expect(f.readLag).not.toHaveBeenCalled();
    await expect(
      transport.listViews(new SocketResponse().reply()),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    sockets[0]!.destroy();
    await results[0];
    const recovered = new SocketResponse();
    const replacement = expect(
      transport.listViews(recovered.reply()),
    ).rejects.toBeInstanceOf(PublicationUnavailable);
    await replaced.promise;
    transport.closeStreams();
    await Promise.all([...results, replacement]);
    expect(
      [...sockets, recovered].every(({ headersSent }) => !headersSent),
    ).toBe(true);
    expect(sockets[0]!.shouldKeepAlive).toBe(true);
    expect(
      [...sockets.slice(1), recovered].every(
        ({ shouldKeepAlive }) => !shouldKeepAlive,
      ),
    ).toBe(true);
  },
);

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
            clock += route === 'snapshot' ? 17 : 13;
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

test.each([
  ['head', 'snapshot'],
  ['revision', 'snapshot'],
  ['head', 'preview'],
  ['revision', 'preview'],
])(
  'a changed %s after encoding discards the old %s under the final fence',
  async (changed, route) => {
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
    if (route === 'preview')
      await transport.preview('scratch', 'one', socket.reply());
    else await transport.snapshot('scratch', socket.reply());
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

test('advance packs cheap steps to the soft target and checks the hard guard even on completion', () => {
  let work = 0;
  let steps = 0;
  function* bodies() {
    for (;;) {
      work = ++steps / 100;
      yield;
    }
  }
  expect(advance(bodies(), () => work).done).toBe(false);
  expect(steps).toBe(1200);
  expect(work).toBe(12);
  function* costly() {
    yield;
    work = 25;
    return 'cannot publish';
  }
  work = 0;
  expect(() => advance(costly(), () => work)).toThrow(WorkBudgetExceeded);
});

test('a costly cold proof page yields at the snapshot turn target and still sends the full body', async () => {
  vi.useRealTimers();
  referenceFixture(writer);
  writer.transaction((tx) => {
    addMessage(tx, 0, 'Synthetic visible snapshot');
    tx.db.run(sql`
      INSERT INTO material_state(material_ref,current_version,accessible)
      VALUES ('source-message:message-0',1,1)
    `);
    const proof = JSON.stringify([
      [
        {
          materialRef: 'source-message:message-0',
          observedVersion: 1,
          accessEpoch: 0,
        },
      ],
    ]);
    tx.db.run(sql`
      WITH RECURSIVE pages(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM pages WHERE n < 32)
      INSERT INTO conversation_projected_rows(viewer,address,born,explanations)
        SELECT ${viewer},printf('%043d',n),1,${proof} FROM pages
    `);
  });
  let cpu = 0;
  const original = conversations.proveBrowsePlacement;
  const prove = vi
    .spyOn(conversations, 'proveBrowsePlacement')
    .mockImplementation((...args) => {
      original(...args);
      cpu += 3;
    });
  const stats = { debug: vi.fn(), warn: vi.fn() };
  const instance = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([{ ...createAttentionLive(), ready: () => true }]),
    20,
    stats,
    undefined,
    () => cpu,
  );
  const socket = new SocketResponse();
  try {
    await instance.snapshot('local-all', socket.reply());
    const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
      JSON.parse(socket.bytes.map(String).join('')),
    );
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]?.fields.title).toBe('Synthetic visible snapshot');
    expect(
      prove.mock.results.filter(({ type }) => type === 'return'),
    ).toHaveLength(32);
    const admitted = stats.debug.mock.calls
      .map(([event]) => event)
      .find(({ code }) => code === 'snapshot_admitted');
    expect(admitted).toMatchObject({ workMs: 18 });
    expect(admitted?.turns).toBeGreaterThan(3);
  } finally {
    prove.mockRestore();
    instance.closeStreams();
  }
});

test('preview optional work stops at 1.2 s but finishing uses the existing request deadline', async () => {
  let wall = 0;
  let optionalSteps = 0;
  let finishingSteps = 0;
  const providers = new LiveProviders([
    {
      ...scratchProvider,
      kind: 'conversation',
      prepareRest: (_db, body, _view, _marker, _catchingUp, _id, expired) => ({
        expired: () => false,
        steps: (function* () {
          while (!expired!()) {
            wall += 10;
            optionalSteps++;
            yield;
          }
          for (let i = 0; i < 50; i++) {
            wall += 10;
            finishingSteps++;
            yield;
          }
          body.append('{"finished":true}');
        })(),
      }),
    },
  ]);
  const instance = new LiveTransport(
    reader,
    new PublicationPermit(),
    providers,
    2,
    log,
    undefined,
    () => 0,
    undefined,
    () => wall,
  );
  const socket = new SocketResponse();
  try {
    await instance.preview('scratch', 'one', socket.reply());
    expect(optionalSteps).toBe(120);
    expect(finishingSteps).toBe(50);
    expect(socket.bytes.map(String)).toEqual(['{"finished":true}']);
    // With no reader CPU used on this clock, all 170 steps fit in one
    // preparation turn; assembly and final admission each take one more.
    expect(log.debug).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'preview_admitted', turns: 3 }),
      expect.any(String),
    );
  } finally {
    instance.closeStreams();
  }
});

test.each([false, true])(
  'deferred live placement holds back at the same marker (denied=%s)',
  async (denied) => {
    vi.useRealTimers();
    const view = 'local-all';
    const viewSet = new Set([view]);
    const socket = new SocketResponse();
    const continued = Promise.withResolvers<void>();
    let changed = false;
    let proved = false;
    const provider: LiveProvider = {
      kind: 'conversation',
      views: [view],
      continueProof() {
        expect(socket.writableEnded).toBe(true);
        expect(socket.events().map(({ type }) => type)).toEqual(['caught-up']);
        proved = true;
        continued.resolve();
        return true;
      },
      read(_db, _check, defer) {
        return {
          view: () => ({ snapshot: () => [] }),
          visibility: {
            isVisible: () => true,
            denied: () => [],
            withdrawal: () => undefined,
            prepareRows() {
              if (changed && !proved && defer)
                throw new BrowseProofPending('placement');
              if (proved && denied) throw new UnsafeProjection();
            },
            project: () => [],
          },
        };
      },
    };
    transport = new LiveTransport(
      reader,
      new PublicationPermit(),
      new LiveProviders([provider]),
      20,
      log,
    );
    await transport.stream(viewSet, undefined, socket.reply());
    const event = socket.events()[0]!;
    expect(event.type).toBe('caught-up');
    if (event.type !== 'caught-up') throw new Error('missing marker');
    const at = decodeMarker(event.marker);
    writer.changeLog.registerKind('fixture.browse-changed', {});
    writer.transaction((tx) =>
      tx.recordChange({
        kind: 'fixture.browse-changed',
        subjectKind: 'conversation',
        subjectId: 'fixture',
        viewHints: [view],
        withdrawal: false,
        requiresResnapshot: false,
        data: {},
      }),
    );
    changed = true;
    transport.wake();
    await continued.promise;
    const resumed = new SocketResponse();
    await transport.stream(viewSet, at, resumed.reply());
    expect(resumed.events().map(({ type }) => type)).toEqual([
      denied ? 'snapshot-required' : 'caught-up',
    ]);
  },
);

test.each(['late join', 'temporary permit refusal'] as const)(
  'opening Browse proof can reach caught-up after %s',
  async (scenario) => {
    vi.useRealTimers();
    const gate = new PublicationPermit();
    const run = vi.spyOn(gate, 'run');
    const firstProof = Promise.withResolvers<void>();
    const first = new SocketResponse();
    const late = new SocketResponse();
    const view = 'local-all';
    const all = new Set([view]);
    const isLate = scenario === 'late join';
    let turns = 0;
    let cpu = 0;
    let wall = 0;
    let proved = false;
    let refused = false;
    const provider: LiveProvider = {
      kind: 'conversation',
      views: [view],
      continueProof() {
        if (++turns === 1 && isLate) {
          cpu += 12;
          wall = 1900;
          firstProof.resolve();
          return false;
        }
        proved = true;
        return true;
      },
      read() {
        return {
          view: () => ({ snapshot: () => [] }),
          visibility: {
            isVisible: () => true,
            denied: () => [],
            withdrawal: () => undefined,
            project: () => [],
            prepareRows() {
              if (proved) return;
              if (!isLate && !refused) {
                refused = true;
                run.mockRejectedValueOnce(new PublicationUnavailable());
              }
              throw new BrowseProofPending('placement');
            },
          },
        };
      },
    };
    const instance = new LiveTransport(
      reader,
      gate,
      new LiveProviders([provider]),
      20,
      log,
      undefined,
      () => cpu,
      undefined,
      () => wall,
    );
    const { databaseId, head } = reader.readCommitted(readLogHead);
    const marker = { databaseId, position: head };
    try {
      const opening = instance.stream(all, marker, first.reply());
      if (isLate) {
        await firstProof.promise;
        const joining = instance.stream(all, marker, late.reply());
        // Let the later request attach to the original flight before its next
        // turn, then pass the first request's deadline but not the second's.
        await Promise.resolve();
        wall = 2000;
        await Promise.all([opening, joining]);
        expect(first.events().map(({ type }) => type)).toEqual([
          'snapshot-required',
        ]);
        expect(late.events().map(({ type }) => type)).toEqual(['caught-up']);
        expect(turns).toBe(2);
      } else {
        await opening;
        expect(first.events().map(({ type }) => type)).toEqual(['caught-up']);
        expect(
          run.mock.calls.filter(([, , kind]) => kind === 'browse-proof'),
        ).toHaveLength(2);
      }
    } finally {
      instance.closeStreams();
    }
  },
);

test('a tentative Slack gate expires on an otherwise idle Browse marker', async () => {
  const view = 'local-all';
  registerSourceChanges(writer);
  writer.transaction((tx) => {
    writeSlackConnection(
      tx,
      'fixture-slack',
      {
        workspaceId: 'TFIXTURE',
        workspaceName: 'Fixture',
        workspaceDomain: 'fixture',
        appId: 'AFIXTURE',
        grantedScopes: [],
        slackUserId: 'UFIXTURE',
        slackUserDisplayName: null,
      },
      Date.now(),
      false,
    );
    writeSourceHealth(
      tx,
      'fixture-slack',
      initialHealth(Date.now()),
      Date.now(),
    );
    const wall = Date.now() - 19_000;
    const mono = monotonicMilliseconds() - 19_000;
    tx.db.run(sql`
      INSERT INTO slack_live_state(source_id,binding,opening_ms,confirmed_ms,confirmed_monotonic_ms)
      VALUES ('fixture-slack','binding',${wall},${wall},${mono})
    `);
  });
  const { head } = reader.readCommitted(readLogHead);
  const provider: LiveProvider = {
    ...scratchProvider,
    views: [view],
    kind: 'conversation',
  };
  transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([provider]),
    20,
    log,
  );
  const socket = new SocketResponse();
  await transport.stream(new Set([view]), undefined, socket.reply());
  expect(socket.events().map(({ type }) => type)).toEqual(['caught-up']);
  await vi.advanceTimersByTimeAsync(1_001);
  expect(reader.readCommitted(readLogHead).head).toBe(head);
  expect(socket.events().map(({ type }) => type)).toEqual([
    'caught-up',
    'snapshot-required',
  ]);
});
