import type { VectorFixture } from '../vector-fixture.js';
import type { ConversationReservation } from '../conversation-reservation.js';
import type { ClaudeRuntime } from '../claude-runtime.js';
import { createClient } from '@accomplice/sdk';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, readdir, copyFile } from 'node:fs/promises';
import { constants, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import Sqlite from 'better-sqlite3';
import {
  ApplicationDatabase,
  openCommittedReader,
  MemorySecretStore,
  type SecretStore,
} from '@accomplice/store';
import {
  type OriginalsRequest,
  type OriginalsResult,
} from '@accomplice/sources';
import {
  createLiveSocket,
  createSlackReadTransport,
  type SlackReadTransport,
  type SlackReadRequest,
  type SlackHistoryEvent,
} from '@accomplice/source-slack';
import { source, slackSubmitResult, type Source } from '@accomplice/contract';
import { afterAll, afterEach, expect, onTestFailed, vi } from 'vitest';
import type { AiFetch } from '@accomplice/ai';
import { waitFor } from '../wait-for.test-support.js';
import { freePort, requester } from '../network.test-support.js';
import type {
  ConversationFixture,
  RebuildTrace,
} from '../database-protocol.js';
import type { RestReadFixture, RestReadTrace } from '../live/transport.js';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic protocol fixture; not a runtime edge.
import {
  fakeSlack,
  pair,
} from '../../../../packages/source-slack/test/fake-slack/index.js';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic wire fixture.
import {
  eventFrame,
  fakeSocketMode,
} from '../../../../packages/source-slack/test/fake-slack/socket.js';

// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic workspace fixture.
import { syntheticHistory } from '../../../../packages/source-slack/test/fixtures/history.js';

const dist = (filename: string) =>
  new URL('../../dist/' + filename, import.meta.url).href;
const { buildApp } = (await import(
  /* @vite-ignore */ dist('app.js')
)) as typeof import('../app.js');
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ dist('database-client.js')
)) as typeof import('../database-client.js');
const { CoveredHttp } = (await import(
  /* @vite-ignore */ dist('covered-http.js')
)) as typeof import('../covered-http.js');
const { ProfileHttp } = (await import(
  /* @vite-ignore */ dist('profile-http.js')
)) as typeof import('../profile-http.js');
const { PublicationPermit } = (await import(
  /* @vite-ignore */ dist('live/permit.js')
)) as typeof import('../live/permit.js');
const { AiHttp } = (await import(
  /* @vite-ignore */ dist('ai-http.js')
)) as typeof import('../ai-http.js');
const { broker } = (await import(
  /* @vite-ignore */ dist('ai-broker.js')
)) as typeof import('../ai-broker.js');
const { apiAdapter, claudeAdapter } = (await import(
  /* @vite-ignore */ dist('ai-adapters.js')
)) as typeof import('../ai-adapters.js');
const { SendPermits } = (await import(
  /* @vite-ignore */ dist('ai-send-permits.js')
)) as typeof import('../ai-send-permits.js');
const { TopicsHttp } = (await import(
  /* @vite-ignore */ dist('topics-http.js')
)) as typeof import('../topics-http.js');
const { AttentionHttp } = (await import(
  /* @vite-ignore */ dist('attention-http.js')
)) as typeof import('../attention-http.js');
const { ConversationHttp } = (await import(
  /* @vite-ignore */ dist('conversation-http.js')
)) as typeof import('../conversation-http.js');
const { ManagedSecrets } = (await import(
  /* @vite-ignore */ dist('managed-secrets.js')
)) as typeof import('../managed-secrets.js');
const { SourceCoordinator } = (await import(
  /* @vite-ignore */ dist('sources/coordinator.js')
)) as typeof import('./coordinator.js');
const { SlackLiveCoordinator } = (await import(
  /* @vite-ignore */ dist('sources/live.js')
)) as typeof import('./live.js');
const { logSlackHistory } = (await import(
  /* @vite-ignore */ dist('sources/history-log.js')
)) as typeof import('./history-log.js');
const { readSettings } = (await import(
  /* @vite-ignore */ dist('settings.js')
)) as typeof import('../settings.js');

const { renderBatch } = (await import(
  /* @vite-ignore */ dist('live/replay.js')
)) as typeof import('../live/replay.js');
const { LiveProviders } = (await import(
  /* @vite-ignore */ dist('live/providers.js')
)) as typeof import('../live/providers.js');
const { LiveTransport } = (await import(
  /* @vite-ignore */ dist('live/transport.js')
)) as typeof import('../live/transport.js');
const { ViewsHttp } = (await import(
  /* @vite-ignore */ dist('views-http.js')
)) as typeof import('../views-http.js');
const { topicsLive } = (await import(
  /* @vite-ignore */ dist('topics-live.js')
)) as typeof import('../topics-live.js');
const { attentionLive } = (await import(
  /* @vite-ignore */ dist('attention-live.js')
)) as typeof import('../attention-live.js');

class FakeSlots implements SecretStore {
  readonly values = new Map<string, string>();
  writes = 0;
  failWrite = 0;
  failDelete = false;
  failRead = false;
  async has(key: string) {
    return this.values.has(key);
  }
  async get(key: string) {
    if (this.failRead) throw new Error(pair.userToken);
    return this.values.get(key);
  }
  async set(key: string, value: string) {
    if (++this.writes === this.failWrite) throw new Error(pair.appToken);
    this.values.set(key, value);
  }
  async delete(key: string) {
    if (this.failDelete) throw new Error(pair.appToken);
    this.values.delete(key);
  }
}

const cleanups: (() => Promise<void>)[] = [];
const postWorkerMessage = Worker.prototype.postMessage;
const coordinatorWait = { timeout: 5000, interval: 50 };
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Copy a closed, migrated database with no test records. Each test keeps its
// own writer, WAL, clock, provider state and cleanup.
let schemaDirectory: string | undefined;
let schema: Promise<string> | undefined;
afterAll(async () => {
  if (schemaDirectory)
    await rm(schemaDirectory, { force: true, recursive: true });
});

function migratedSchema() {
  return (schema ??= (async () => {
    schemaDirectory = await mkdtemp(join(tmpdir(), 'accomplice-slack-schema-'));
    const path = join(schemaDirectory, 'empty.sqlite');
    const database = new ApplicationDatabase(path);
    try {
      database.migrate();
    } finally {
      database.close();
    }
    return path;
  })());
}

async function fixture(realtime = false, { unmigrated = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'accomplice-slack-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const filename = join(root, 'db.sqlite');
  if (!unmigrated)
    await copyFile(
      await migratedSchema(),
      filename,
      constants.COPYFILE_FICLONE,
    );
  let time = 1_000_000;
  const now = () => (realtime ? Date.now() : time);
  const clock = (ms: number) => {
    time += ms;
  };
  const slack = fakeSlack(now);
  const slots = new FakeSlots();
  const otherPair = {
    userToken: 'xoxp-fixture-replacement',
    appToken: 'xapp-fixture-replacement',
  };
  const needles = [
    ...Object.values(pair),
    ...Object.values(otherPair),
    'fake-ephemeral-ticket',
  ];
  const checkSafe = (wire: string) => {
    for (const needle of needles) expect(wire).not.toContain(needle);
  };
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
    this: Worker,
    request,
    transfer,
  ) {
    checkSafe(JSON.stringify(request));
    return postWorkerMessage.call(this, request, transfer);
  });
  const bearer = Buffer.alloc(32, 12);
  const logs: string[] = [];
  const events: string[] = [];
  const settings = readSettings({});
  cleanups.push(slack.close);

  async function restart({
    start = true,
    collect = true,
    history = false,
    live = false,
    liveFaults = false,
    onLiveWarning,
    afterRead,
    conversations = false,
    views = false,
    pauseConversationSeed = false,
    afterConversationRead,
    afterConversationOffer,
    afterCoveredOffer,
    groupingFetch,
    generatedProvider,
    claudeRuntime,
    vectors,
    reconciliationFixtureStart,
    logLevel,
    rest,
    onJobEvent,
    onHistoryCommit,
  }: {
    start?: boolean;
    collect?: boolean;
    history?: boolean;
    live?: boolean;
    liveFaults?: boolean;
    onLiveWarning?: (value: object) => void;
    conversations?: boolean;
    views?: boolean;
    pauseConversationSeed?: boolean;
    afterConversationRead?: () => Promise<void>;
    afterConversationOffer?: (
      reservation: ConversationReservation,
      last: boolean,
    ) => Promise<void>;
    afterCoveredOffer?: (
      input: import('../database-protocol.js').CoveredRequest,
      reservation: ConversationReservation,
      last: boolean,
      offer: import('../database-protocol.js').CoveredOffer,
    ) => Promise<void>;
    groupingFetch?: AiFetch;
    generatedProvider?: typeof fetch;
    claudeRuntime?: ClaudeRuntime;
    vectors?: VectorFixture;
    reconciliationFixtureStart?: number;
    logLevel?: 'debug';
    rest?: RestReadFixture;
    onJobEvent?: ConstructorParameters<typeof DatabaseWorker>[2];
    onHistoryCommit?: (event: SlackHistoryEvent) => void;
    afterRead?: (...args: Parameters<SlackReadTransport>) => Promise<void>;
  } = {}) {
    const read = createSlackReadTransport(
      (slot) => slots.get(slot),
      slack.send,
    );

    const permit = conversations || views ? new PublicationPermit() : undefined;
    let liveTransport: InstanceType<typeof LiveTransport> | undefined;
    // The worker can emit the startup hold before its ready reply. Keep it
    // until this fixture has built the service logger.
    const earlyHistory: SlackHistoryEvent[] = [];
    let logHistory = (event: SlackHistoryEvent) => {
      earlyHistory.push(event);
    };
    const onHistoryEvent = (event: SlackHistoryEvent) => {
      events.push(JSON.stringify(event));
      logHistory(event);
      onHistoryCommit?.(event);
    };
    const database = new DatabaseWorker(
      {
        filename,
        composition: 'development',
        ...(reconciliationFixtureStart === undefined
          ? {}
          : { reconciliationFixtureStart }),
        ...(permit
          ? {
              publicationGate: permit.buffer,
              ...(generatedProvider ? { conversationFixtureClock: true } : {}),
              conversationFixture: pauseConversationSeed
                ? 'pause-seed-after-first-place'
                : true,
            }
          : {}),
        ...(vectors && { vectorFixture: vectors }),
        ...(history ? { slackHistoryTestSpeed: 1000 } : {}),
        ...(live
          ? {
              slackLive: {
                overlap: 0,
                ...(liveFaults ? { testFaults: true } : {}),
              },
            }
          : {}),
      },
      () => {
        throw new Error('Worker exited');
      },
      onJobEvent,
      views
        ? {
            wake: () => liveTransport?.wake(),
            writerWait() {},
            gateTimeout() {},
          }
        : undefined,
      history
        ? async (...args) => {
            const result = await read(...args);
            await afterRead?.(...args);
            return result;
          }
        : undefined,
      onHistoryEvent,
    );
    expect(await database.ready).toBeUndefined();
    const secrets = new ManagedSecrets(
      database,
      new MemorySecretStore(),
      slots,
      () => events.push('cleanup-failed'),
    );
    const provider = groupingFetch ?? generatedProvider;
    const permits = new SendPermits();
    const adapters = {
      api: apiAdapter(secrets, provider),
      ...(claudeRuntime && {
        'claude-subscription': claudeAdapter(claudeRuntime),
      }),
    };
    if (provider) database.attachBroker(broker(database, adapters, permits));
    const wire = fakeSocketMode();
    const coordinator = live
      ? new SlackLiveCoordinator(
          database,
          (slot) => slots.get(slot),
          createLiveSocket(slack.send, wire.connect),
          (event) => events.push(JSON.stringify(event)),
          now,
        )
      : undefined;
    const sources = new SourceCoordinator(
      database,
      secrets,
      slack.validate,
      now,
      (event) => events.push(JSON.stringify(event)),
      () => coordinator?.refresh(),
    );
    const reader = permit ? openCommittedReader(filename) : undefined;
    if (views && reader && permit)
      liveTransport = new LiveTransport(
        reader,
        permit,
        new LiveProviders([topicsLive, attentionLive]),
        settings.replayLimit,
        {
          debug() {},
          warn(value) {
            onLiveWarning?.(value);
          },
        },
        undefined,
        undefined,
        rest,
      );
    const covered =
      permit &&
      new CoveredHttp(
        permit,
        {
          covered(...args) {
            const result = database.covered(...args);
            const [input, reservation, last] = args;
            return {
              ...result,
              offer: result.offer.then(async (offer) => {
                if (offer)
                  await afterCoveredOffer?.(input, reservation, last, offer);
                return offer;
              }),
            };
          },
        },
        {
          debug(fields) {
            if (logLevel === 'debug') logs.push(JSON.stringify(fields));
          },
          warn(fields) {
            logs.push(JSON.stringify(fields));
          },
        },
      );
    const app = buildApp({
      ...(generatedProvider && reader
        ? {
            ai: new AiHttp(
              database,
              secrets,
              reader,
              adapters,
              permits,
              generatedProvider,
            ),
          }
        : {}),
      ...(reader && permit
        ? {
            topics: new TopicsHttp(covered!, bearer),
            attention: new AttentionHttp(covered!),
            profile: new ProfileHttp(covered!),
            conversations: new ConversationHttp(
              permit,
              {
                async conversation(...args) {
                  const result = await database.conversation(...args);
                  if (result) {
                    await afterConversationOffer?.(args[2], args[3]);
                    await afterConversationRead?.();
                  }
                  return result;
                },
              },
              { debug: () => {}, warn: () => {} },
            ),
          }
        : {}),
      settings,
      ...(liveTransport
        ? { live: liveTransport, views: new ViewsHttp(database) }
        : {}),
      database,
      sources,
      secrets,
      now,
      accessSecret: bearer,
      lifecycle: { status: 'ready' },
      version: '0.0.0',
      logger: {
        level: logLevel ?? settings.logLevel,
        stream: { write: (line: string) => logs.push(line) },
      },
    });
    logHistory = (event) => logSlackHistory(app.log, event);
    for (const event of earlyHistory.splice(0)) logHistory(event);
    if (collect) secrets.start();
    coordinator?.start();
    if (start) sources.start();
    let closed = false;
    const stop = async () => {
      if (closed) return;
      closed = true;
      covered?.beginDrain();
      sources.beginDrain();
      secrets.beginDrain();
      liveTransport?.closeStreams();
      await app.close();
      reader?.close();
      await coordinator?.close();
      await sources.close();
      await secrets.close();
      await database.close();
    };
    cleanups.push(stop);
    const viewRequests: string[] = [];
    const sdk = views
      ? createClient({
          baseUrl: `http://127.0.0.1:${settings.port}`,
          secret: bearer.toString('base64url'),
          // Keep the authenticated routes, publication permit, and SSE
          // writer. Only replace the loopback network connection.
          fetch: async (input, init) => {
            const url = new URL(String(input));
            viewRequests.push(url.pathname);
            const headers = new Headers(init?.headers);
            headers.set('host', url.host);
            const signal = init?.signal ?? undefined;
            const response = await app.inject({
              url: url.pathname + url.search,
              headers: Object.fromEntries(headers),
              remoteAddress: '127.0.0.1',
              payloadAsStream: true,
              ...(signal && { signal }),
            });
            const raw = response.raw.res;
            const cancel = () => raw.destroy();
            if (signal?.aborted) cancel();
            else signal?.addEventListener('abort', cancel, { once: true });
            raw.once('close', () =>
              signal?.removeEventListener('abort', cancel),
            );
            return new Response(
              Readable.toWeb(response.stream()) as ReadableStream<Uint8Array>,
              {
                status: response.statusCode,
                headers: response.headers as Record<string, string>,
              },
            );
          },
        })
      : undefined;
    const requestRaw = async (
      url: string,
      method: 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE' = 'GET',
      payload?: object,
      identity = randomUUID() as string,
      authorized = true,
    ) => {
      const response = await app.inject({
        url,
        method,
        remoteAddress: '127.0.0.1',
        headers: {
          host: `127.0.0.1:${settings.port}`,
          ...(authorized
            ? { authorization: 'Bearer ' + bearer.toString('base64url') }
            : {}),
          ...(identity ? { 'idempotency-key': identity } : {}),
        },
        ...(payload ? { payload } : {}),
      });
      checkSafe(response.body);
      expect(response.headers['cache-control']).toBe('no-store');
      return response;
    };
    const request = async (...args: Parameters<typeof requestRaw>) => {
      const response = await requestRaw(...args);
      return {
        status: response.statusCode,
        body: response.body ? response.json<unknown>() : undefined,
      };
    };
    async function list(): Promise<Source[]> {
      const reply = await request('/v1/sources');
      expect(reply.status).toBe(200);
      return (reply.body as { sources: unknown[] }).sources.map((value) =>
        source.parse(value),
      );
    }
    return {
      database,
      permit,
      sources,
      secrets,
      wire,
      sdk,
      viewRequests,
      onHistoryEvent,
      bearer: bearer.toString('base64url'),
      stop,
      request,
      requestRaw,
      list,
    };
  }

  const inspect = async () => {
    for (const entry of await readdir(root, { withFileTypes: true }))
      if (entry.isFile())
        checkSafe((await readFile(join(root, entry.name))).toString());
    checkSafe(logs.join(''));
    checkSafe(events.join(''));
  };
  return {
    filename,
    slack,
    slots,
    now,
    clock,
    events,
    logs,
    restart,
    inspect,
    otherPair,
  };
}

const tokens = '/v1/sources/slack/tokens';
const route = (id: string, operation: string) =>
  `/v1/sources/${id}/${operation}`;
function connected(body: unknown): Source {
  const result = slackSubmitResult.parse(body);
  if (result.outcome !== 'connected')
    throw new Error('Expected a connected fixture');
  return result.source;
}

function query<T>(filename: string, sql: string, ...params: unknown[]): T[] {
  const db = new Sqlite(filename, { readonly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

const historySettleTimeoutMs = 60_000;
const historyTestTimeoutMs = historySettleTimeoutMs + 20_000;
// The 12-place import is the largest fixture, and hosted macOS runners vary
// widely: the same commit range took 37 s and 109 s for this test on main on
// 2026-12-01, with every test in the file about 2.3 times slower in the second
// run. This bounds a hung import; it is not a speed budget. The test's own
// timeout is two of these waits plus 90 s.
const largeImportSettleTimeoutMs = 180_000;
const fixtureState = (description: string) => ({
  deadlineMs: 10_000,
  intervalMs: 100,
  description,
});

const liveSettleMs = 30_000;
const liveTestTimeoutMs = 120_000;
const settle = (description: string, deadlineMs = liveSettleMs) => ({
  deadlineMs,
  intervalMs: 20,
  description,
});
// Wait for a settled state, never for elapsed time.
function until(
  description: string,
  condition: () => boolean | Promise<boolean>,
) {
  return waitFor(
    async () => ((await condition()) ? true : undefined),
    settle(description),
  );
}
function acked(socket: { acks: readonly string[] }, envelope: string) {
  return until(`the ${envelope} ack`, () => socket.acks.includes(envelope));
}

function waitForHistory(
  list: () => Promise<Source[]>,
  sourceId: string,
  deadlineMs = historySettleTimeoutMs,
) {
  // Known gaps can coexist with Loading until the remaining windows settle.
  return waitFor(
    async () => {
      const row = (await list()).find(({ id }) => id === sourceId);
      const status = row?.health.history.status;
      if (status === 'complete' || status === 'limited') return row;
    },
    {
      deadlineMs,
      intervalMs: 200,
      description: 'terminal Slack history coverage',
    },
  );
}

type ProcessResult = { status: number; body?: unknown };
async function launchHistory(
  f: Awaited<ReturnType<typeof fixture>>,
  hold = false,
  participants = false,
) {
  const directory = dirname(f.filename);
  const bearer = Buffer.alloc(32, 44).toString('base64url');
  const child = fork(
    new URL('./history-process.test-support.mjs', import.meta.url),
    {
      execPath: process.execPath,
      execArgv: [],
      cwd: directory,
      env: { ...process.env, FORCE_COLOR: undefined },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let captured = '';
  child.stdout!.on('data', (data) => {
    captured += String(data);
  });
  child.stderr!.on('data', (data) => {
    captured += String(data);
  });
  const exited = once(child, 'close');
  let next = 0;
  let signalReady!: () => void;
  let signalHeld!: (
    request: Extract<SlackReadRequest, { method: 'conversations.history' }>,
  ) => void;
  const ready = new Promise<void>((resolve) => {
    signalReady = resolve;
  });
  const held = new Promise<
    Extract<SlackReadRequest, { method: 'conversations.history' }>
  >((resolve) => {
    signalHeld = resolve;
  });
  const pending = new Map<
    number,
    (event: { value?: unknown; failed?: boolean }) => void
  >();
  const historyEvents: SlackHistoryEvent[] = [];
  // The service child's warning codes and any refusal detail, in order. A failing test prints them.
  const diagnostics: string[] = [];
  onTestFailed(() => {
    console.error(
      'History service warnings: ' +
        (diagnostics.length ? diagnostics.join(', ') : 'none'),
    );
  });
  let profileGate:
    { user: string; captured: () => void; released: Promise<void> } | undefined;
  type Event =
    | { kind: 'ready' }
    | { kind: 'history-event'; event: SlackHistoryEvent }
    | { kind: 'diagnostic'; code: string; detail?: object }
    | {
        kind: 'held';
        request: Extract<SlackReadRequest, { method: 'conversations.history' }>;
      }
    | { kind: 'slack'; id: number; url: string; body?: string }
    | { kind: 'result'; id: number; value?: unknown; failed?: boolean };
  child.on('message', (message: Event) => {
    switch (message.kind) {
      case 'ready':
        signalReady();
        break;
      case 'history-event':
        historyEvents.push(message.event);
        break;
      case 'diagnostic':
        diagnostics.push(
          message.detail && Object.keys(message.detail).length
            ? message.code + ' ' + JSON.stringify(message.detail)
            : message.code,
        );
        break;
      case 'held':
        signalHeld(message.request);
        break;
      case 'result':
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        break;
      case 'slack': {
        void (async () => {
          const user = new URLSearchParams(message.body).get('user');
          const gate =
            message.url.endsWith('/users.profile.get') &&
            profileGate?.user === user
              ? profileGate
              : undefined;
          if (gate) profileGate = undefined;
          const token = message.url.endsWith('/apps.connections.open')
            ? pair.appToken
            : pair.userToken;
          const response = await f.slack.send(message.url, {
            method: 'POST',
            redirect: 'error',
            signal: new AbortController().signal,
            headers: {
              authorization: 'Bearer ' + token,
              'content-type': 'application/x-www-form-urlencoded',
            },
            ...(message.body !== undefined ? { body: message.body } : {}),
          });
          const result = {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: await response.text(),
          };
          if (gate) {
            gate.captured();
            await gate.released;
          }
          if (child.connected)
            child.send(
              { op: 'provider', id: message.id, response: result },
              () => {},
            );
        })().catch(() => {
          if (child.connected)
            child.send(
              {
                op: 'provider',
                id: message.id,
                response: { status: 502, body: '{}' },
              },
              () => {},
            );
        });
        break;
      }
    }
  });
  async function stop(crash = false) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (crash) child.kill('SIGKILL');
    else child.send({ op: 'stop' });
    expect(await exited).toEqual(crash ? [null, 'SIGKILL'] : [0, null]);
    expect(captured).toBe('');
  }
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  });
  child.send({
    filename: f.filename,
    bearer,
    hold,
    appId: f.slack.state.appId,
    participants,
  });
  await waitFor(
    () =>
      Promise.race([
        ready.then(() => true),
        exited.then(() => {
          throw new Error('History fixture exited before startup');
        }),
      ]),
    fixtureState('the emitted history worker to start'),
  );
  function exchange(input: object): Promise<unknown> {
    const id = ++next;
    return new Promise((resolve, reject) => {
      pending.set(id, (event) =>
        event.failed
          ? reject(new Error('History fixture request failed'))
          : resolve(event.value),
      );
      child.send({ ...input, id }, (error) => {
        if (error) reject(error);
      });
    });
  }
  const request = (
    url: string,
    method: 'GET' | 'POST' | 'PUT' = 'GET',
    payload?: object,
    identity: string = randomUUID(),
  ) =>
    exchange({
      op: 'request',
      url,
      method,
      payload,
      identity,
    }) as Promise<ProcessResult>;
  const sdk = createClient({
    baseUrl: 'http://127.0.0.1:43127',
    secret: bearer,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const response = await request(
        url.pathname + url.search,
        init?.method as 'GET' | 'POST' | 'PUT',
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as object)
          : undefined,
        headers.get('idempotency-key') ?? randomUUID(),
      );
      return new Response(
        response.body === undefined ? null : JSON.stringify(response.body),
        {
          status: response.status,
          headers: { 'content-type': 'application/json' },
        },
      );
    },
  });
  return {
    held,
    historyEvents,
    diagnostics,
    holdProfileReply(user: string) {
      if (profileGate) throw new Error('Profile reply gate already armed');
      const captured = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      profileGate = {
        user,
        captured: captured.resolve,
        released: released.promise,
      };
      cleanups.push(async () => released.resolve());
      return { captured: captured.promise, release: released.resolve };
    },
    stop,
    request,
    sdk,
    async list(): Promise<Source[]> {
      const result = await request('/v1/sources');
      expect(result.status).toBe(200);
      return (result.body as { sources: unknown[] }).sources.map((row) =>
        source.parse(row),
      );
    },
    database: {
      fetchSlackOriginals: (request: OriginalsRequest) =>
        exchange({ op: 'originals', request }) as Promise<OriginalsResult>,
    },
  };
}

type LiveClient = Awaited<
  ReturnType<Awaited<ReturnType<typeof fixture>>['restart']>
>;
async function hello(client: LiveClient, index = 0) {
  const socket = await waitFor(
    () => client.wire.sockets[index],
    settle('the fixture socket'),
  );
  socket.hello();
  return socket;
}
function openGate(client: LiveClient) {
  return until('the access gate to open', async () => {
    const { health } = (await client.list())[0]!;
    return (
      health.live.status === 'behind' && health.accessCheckPending === undefined
    );
  });
}
function liveAgain(client: LiveClient) {
  return waitFor(async () => {
    const health = (await client.list())[0]!.health;
    if (health.live.status === 'current') return health;
  }, settle('live to be current again'));
}
function pause() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    async read(signal: AbortSignal) {
      if (signal.aborted) return;
      let abort!: () => void;
      const stop = new Promise<void>((resolve) => {
        abort = resolve;
        signal.addEventListener('abort', abort, { once: true });
      });
      try {
        await Promise.race([ready, stop]);
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
  };
}

export {
  fixture,
  pair,
  syntheticHistory,
  tokens,
  route,
  connected,
  cleanups,
  coordinatorWait,
  query,
  historySettleTimeoutMs,
  historyTestTimeoutMs,
  largeImportSettleTimeoutMs,
  fixtureState,
  liveTestTimeoutMs,
  settle,
  until,
  acked,
  eventFrame,
  waitForHistory,
  launchHistory,
  type LiveClient,
  hello,
  liveAgain,
  openGate,
  pause,
};

function generatedFixtureSdk(resumed: LiveClient) {
  return createClient({
    baseUrl: 'http://127.0.0.1:43127',
    secret: resumed.bearer,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const result = await resumed.request(
        url.pathname + url.search,
        init?.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        init?.body ? (JSON.parse(String(init.body)) as object) : undefined,
        headers.get('idempotency-key') ?? '',
      );
      return result.status === 204
        ? new Response(null, { status: 204 })
        : Response.json(result.body, { status: result.status });
    },
  });
}

export {
  generatedFixtureSdk,
  renderBatch,
  LiveProviders,
  topicsLive,
  attentionLive,
};

export async function launchPrefixRebuild(accountHome: string, data: string) {
  const port = await freePort();
  const bearer = Buffer.alloc(32, 61).toString('base64url');
  const child = fork(
    new URL('./prefix-rebuild-process.test-support.mjs', import.meta.url),
    {
      cwd: accountHome,
      execPath: process.execPath,
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        FORCE_COLOR: undefined,
        ACCOMPLICE_PORT: String(port),
        ACCOMPLICE_DATA_DIR: data,
        ACCOMPLICE_SECRET_STORE: 'memory',
        ACCOMPLICE_DEV_FIXTURES: '0',
      },
    },
  );
  const closed = once(child, 'close') as Promise<
    [number | null, string | null]
  >;
  const ready = Promise.withResolvers<void>();
  const pending = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<unknown>>
  >();
  const trace: RebuildTrace[] = [];
  const reads: RestReadTrace[] = [];
  let stdout = '';
  let stderr = '';
  let next = 0;
  child.stdout!.on('data', (data) => {
    stdout += String(data);
  });
  child.stderr!.on('data', (data) => {
    stderr += String(data);
  });
  child.on(
    'message',
    (
      event:
        | { kind: 'ready' }
        | { kind: 'trace'; trace: RebuildTrace }
        | { kind: 'read'; event: RestReadTrace }
        | { kind: 'reply'; id: number; error?: string; value?: unknown },
    ) => {
      if (event.kind === 'ready') ready.resolve();
      else if (event.kind === 'trace') trace.push(event.trace);
      else if (event.kind === 'read') reads.push(event.event);
      else {
        if (event.error) pending.get(event.id)?.reject(new Error(event.error));
        else pending.get(event.id)?.resolve(event.value);
        pending.delete(event.id);
      }
    },
  );
  void closed.then(([code, signal]) => {
    const error = new Error(
      `Rebuild child exited: ${code ?? signal}\n${stderr}`,
    );
    for (const reply of pending.values()) reply.reject(error);
    pending.clear();
  });
  const log = () => {
    try {
      return stdout + readFileSync(join(data, 'service.log'), 'utf8');
    } catch {
      return stdout;
    }
  };
  const diagnostics = async () =>
    [
      stdout,
      stderr,
      (await readFile(join(data, 'service.log'), 'utf8').catch(() => '')).slice(
        -8000,
      ),
    ].join('\n');
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    await closed;
  });
  child.send({ accountHome, bearer });
  await waitFor(
    () =>
      Promise.race([
        ready.promise.then(() => true),
        closed.then(async ([code, signal]) => {
          throw new Error(
            `Rebuild child exited at startup (${code ?? signal})\n${await diagnostics()}`,
          );
        }),
      ]),
    fixtureState('prefix rebuild worker startup'),
  );
  return {
    child,
    closed,
    trace,
    reads,
    baseUrl: 'http://127.0.0.1:' + port,
    bearer,
    diagnostics,
    log,
    request: requester(port, bearer),
    async command(
      command: ConversationFixture | { kind: 'overrun-next-stream' },
    ) {
      const id = ++next;
      const reply = Promise.withResolvers<unknown>();
      pending.set(id, reply);
      child.send({ id, command }, (error) => {
        if (error) reply.reject(error);
      });
      try {
        return await waitFor(
          () => reply.promise.then((value) => ({ value })),
          fixtureState('rebuild fixture command ' + id),
        );
      } finally {
        pending.delete(id);
      }
    },
    async verifyExit() {
      const status = await waitFor(
        () => closed,
        fixtureState('rebuild child exit'),
      );
      expect(status, await diagnostics()).toEqual([0, null]);
      expect([stdout, stderr]).toEqual(['', '']);
    },
  };
}
