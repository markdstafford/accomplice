import { createClient, ApiError } from '@accomplice/sdk';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import {
  mkdtemp,
  readFile,
  rm,
  readdir,
  mkdir,
  copyFile,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  openCommittedReader,
  readLogHead,
  type ReadDatabase,
  type Synchronous,
  MemorySecretStore,
  type SecretStore,
} from '@accomplice/store';
import { registerConversationTuning } from '@accomplice/conversations';
import {
  CommonRecords,
  initialHealth,
  lockSourceIdentity,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
  type OriginalsRequest,
  type OriginalsResult,
} from '@accomplice/sources';
import {
  createLiveSocket,
  createSlackReadTransport,
  slackTime,
  requiredUserScopes,
  type SlackReadTransport,
  type SlackReadRequest,
  type SlackHistoryEvent,
} from '@accomplice/source-slack';
import {
  conversationResponse,
  conversationGeneratedResponse,
  conversationLifecycleResponse,
  topicDetail,
  streamEvent,
  type StreamEvent,
  source,
  slackSubmitResult,
  type Source,
} from '@accomplice/contract';
import { afterEach, expect, test, vi } from 'vitest';
import {
  installGroupingRoute,
  scriptedGrouping,
  groupingTransport,
  pairAnswer,
  type ModelTurn,
  type OutcomeTurn,
  type AskTurn,
  type TopicTurn,
  type PolicyTurn,
} from '../grouping.test-support.js';
import type { ConversationFixture } from '../database-protocol.js';
import type { AiFetch } from '@accomplice/ai';
import { waitFor } from '../wait-for.test-support.js';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic protocol fixture; not a runtime edge.
import {
  fakeSlack,
  pair,
} from '../../../../packages/source-slack/test/fake-slack/index.js';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic fixture.
import { syntheticHistory } from '../../../../packages/source-slack/test/fixtures/history.js';

// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic wire fixture.
import { fakeSocketMode } from '../../../../packages/source-slack/test/fake-slack/socket.js';

const dist = (filename: string) =>
  new URL('../../dist/' + filename, import.meta.url).href;
const { buildApp } = (await import(
  /* @vite-ignore */ dist('app.js')
)) as typeof import('../app.js');
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ dist('database-client.js')
)) as typeof import('../database-client.js');
const { PublicationPermit } = (await import(
  /* @vite-ignore */ dist('live/permit.js')
)) as typeof import('../live/permit.js');
const { AiHttp } = (await import(
  /* @vite-ignore */ dist('ai-http.js')
)) as typeof import('../ai-http.js');
const { broker } = (await import(
  /* @vite-ignore */ dist('ai-broker.js')
)) as typeof import('../ai-broker.js');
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
const { readSettings } = (await import(
  /* @vite-ignore */ dist('settings.js')
)) as typeof import('../settings.js');

const { renderBatch } = (await import(
  /* @vite-ignore */ dist('live/replay.js')
)) as typeof import('../live/replay.js');
const { LiveProviders } = (await import(
  /* @vite-ignore */ dist('live/providers.js')
)) as typeof import('../live/providers.js');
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

async function fixture(realtime = false) {
  const root = await mkdtemp(join(tmpdir(), 'accomplice-slack-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const filename = join(root, 'db.sqlite');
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
    afterRead,
    conversations = false,
    pauseConversationSeed = false,
    afterConversationRead,
    groupingFetch,
    generatedProvider,
  }: {
    start?: boolean;
    collect?: boolean;
    history?: boolean;
    live?: boolean;
    liveFaults?: boolean;
    conversations?: boolean;
    pauseConversationSeed?: boolean;
    afterConversationRead?: () => Promise<void>;
    groupingFetch?: AiFetch;
    generatedProvider?: typeof fetch;
    afterRead?: (...args: Parameters<SlackReadTransport>) => Promise<void>;
  } = {}) {
    const read = createSlackReadTransport(
      (slot) => slots.get(slot),
      slack.send,
    );

    const permit = conversations ? new PublicationPermit() : undefined;
    const database = new DatabaseWorker(
      {
        filename,
        composition: 'development',
        ...(permit
          ? {
              publicationGate: permit.buffer,
              ...(generatedProvider ? { conversationFixtureClock: true } : {}),
              conversationFixture: pauseConversationSeed
                ? 'pause-seed-after-first-place'
                : true,
            }
          : {}),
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
      undefined,
      undefined,
      history
        ? async (...args) => {
            const result = await read(...args);
            await afterRead?.(...args);
            return result;
          }
        : undefined,
    );
    expect(await database.ready).toBeUndefined();
    const secrets = new ManagedSecrets(
      database,
      new MemorySecretStore(),
      slots,
      () => events.push('cleanup-failed'),
    );
    const provider = groupingFetch ?? generatedProvider;
    if (provider) database.attachBroker(broker(database, secrets, provider));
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
    const app = buildApp({
      ...(generatedProvider && reader
        ? { ai: new AiHttp(database, secrets, reader, generatedProvider) }
        : {}),
      ...(reader && permit
        ? {
            topics: new TopicsHttp(reader, permit, database, bearer),
            attention: new AttentionHttp(reader, permit, {
              async attention(request) {
                const result = await database.attention(request);
                await afterConversationRead?.();
                return result;
              },
            }),
            conversations: new ConversationHttp(
              reader,
              permit,
              {
                conversation: async (address, generated) => {
                  const result = await database.conversation(
                    address,
                    generated,
                  );
                  await afterConversationRead?.();
                  return result;
                },
              },
              { debug: () => {} },
            ),
          }
        : {}),
      settings,
      database,
      sources,
      secrets,
      now,
      accessSecret: bearer,
      lifecycle: { status: 'ready' },
      version: 'test',
      logger: {
        level: 'trace',
        stream: { write: (line: string) => logs.push(line) },
      },
    });
    if (collect) secrets.start();
    coordinator?.start();
    if (start) sources.start();
    let closed = false;
    const stop = async () => {
      if (closed) return;
      closed = true;
      sources.beginDrain();
      secrets.beginDrain();
      await app.close();
      reader?.close();
      await coordinator?.close();
      await sources.close();
      await secrets.close();
      await database.close();
    };
    cleanups.push(stop);
    const request = async (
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
      sources,
      secrets,
      wire,
      bearer: bearer.toString('base64url'),
      stop,
      request,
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

test('strict guarded routes, staged setup, safe receipt replay, and guarded forgetting', async () => {
  const f = await fixture();
  const client = await f.restart();
  expect(
    await client.request(
      '/v1/sources/slack/setup',
      'GET',
      undefined,
      '',
      false,
    ),
  ).toMatchObject({ status: 401 });
  expect(await client.request('/v1/sources/slack/setup')).toMatchObject({
    status: 200,
    body: { manifest: expect.stringContaining('socket_mode_enabled: true') },
  });
  expect(
    await client.request(tokens, 'POST', { ...pair, extra: pair.userToken }),
  ).toMatchObject({ status: 400 });
  expect(await client.request(tokens, 'POST', pair, '')).toMatchObject({
    status: 400,
  });
  expect(
    await client.request(tokens, 'POST', {
      userToken: pair.appToken,
      appToken: pair.userToken,
    }),
  ).toMatchObject({
    status: 200,
    body: { outcome: 'needs-attention', issue: { code: 'wrong-token-type' } },
  });
  expect(f.slack.calls).toEqual([]);
  f.slack.state.scopes = requiredUserScopes
    .filter((scope) => scope !== 'search:read')
    .join(',');
  expect(await client.request(tokens, 'POST', pair, 'missing')).toMatchObject({
    status: 200,
    body: {
      outcome: 'needs-attention',
      issue: { code: 'missing-scopes', missingScopes: ['search:read'] },
    },
  });
  expect(await client.list()).toEqual([]);
  expect(f.slots.writes).toBe(0);
  f.slack.state.scopes = requiredUserScopes.join(',');
  const created = await client.request(tokens, 'POST', pair, 'setup');
  const saved = connected(created.body);
  expect(saved).toMatchObject({
    lastValidatedAt: f.now(),
    workspaceName: 'Acme',
    slackUserDisplayName: 'Priya',
    health: {
      live: { status: 'not-started' },
      history: { status: 'not-started' },
    },
  });
  const calls = f.slack.calls.length;
  expect(await client.request(tokens, 'POST', pair, 'setup')).toEqual(created);
  expect(f.slack.calls).toHaveLength(calls);
  expect(f.slots.writes).toBe(2);
  expect(
    await client.request(tokens, 'POST', f.otherPair, 'setup'),
  ).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_key_reused' } },
  });
  expect(await client.request(tokens, 'POST', pair)).toMatchObject({
    status: 409,
    body: { error: { code: 'slack_source_exists' } },
  });
  expect(
    await client.request(route(saved.id, 'forget-setup'), 'POST'),
  ).toMatchObject({ status: 409 });
  const privateName = 'slack-private.' + saved.id + '.user';
  expect(await client.request('/v1/secrets/' + privateName)).toMatchObject({
    status: 403,
  });
  expect(
    await client.request('/v1/secrets/' + privateName, 'PUT', {
      value: pair.userToken,
    }),
  ).toMatchObject({ status: 403 });
  f.slots.failDelete = true;
  expect(
    await client.request(route(saved.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 204 });
  await client.secrets.collect();
  expect(f.slots.values.size).toBe(2);
  expect((await client.list())[0]).toMatchObject({
    id: saved.id,
    status: 'disconnected',
    canForgetSetup: true,
    lastValidatedAt: saved.lastValidatedAt,
  });
  f.slack.state.userId = 'UOTHER';
  expect(
    await client.request(tokens, 'POST', { ...pair, sourceId: saved.id }),
  ).toMatchObject({
    status: 200,
    body: { issue: { code: 'workspace-mismatch' } },
  });
  const forgotten = await client.request(
    route(saved.id, 'forget-setup'),
    'POST',
    undefined,
    'forget',
  );
  expect(forgotten.status).toBe(204);
  expect(await client.list()).toEqual([]);
  const second = connected(
    (await client.request(tokens, 'POST', f.otherPair)).body,
  );
  expect(second.id).not.toBe(saved.id);
  expect(second.slackUserId).toBe('UOTHER');
  expect(
    await client.request(
      route(saved.id, 'forget-setup'),
      'POST',
      undefined,
      'forget',
    ),
  ).toEqual(forgotten);
  expect(
    await client.request(route(saved.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 404 });
  expect(
    await client.request(tokens, 'POST', { ...pair, sourceId: saved.id }),
  ).toMatchObject({ status: 404 });
  expect((await client.list())[0]?.id).toBe(second.id);
  await client.stop();

  f.slots.failDelete = false;
  const resumed = await f.restart({ start: false });
  await resumed.secrets.collect();
  expect([...f.slots.values.values()].sort()).toEqual(
    Object.values(f.otherPair).sort(),
  );
  await f.inspect();
}, 20_000);

test('checks preserve coverage and distinguish rate delay, transient failures, revocation, and recovery across restart', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  const check = route(first.id, 'recheck');
  f.clock(600);
  f.slack.state.limited = true;
  const limited = await client.request(check, 'POST', undefined, 'rate');
  expect(limited).toMatchObject({
    body: {
      source: {
        health: {
          live: first.health.live,
          history: first.health.history,
          rateLimitDelay: { retryAt: f.now() + 30_000 },
        },
        lastValidatedAt: first.lastValidatedAt,
        canReplaceCredentials: false,
      },
    },
  });
  expect(
    await client.request(tokens, 'POST', {
      ...f.otherPair,
      sourceId: first.id,
    }),
  ).toMatchObject({ status: 409 });
  const callCount = f.slack.calls.length;
  await client.stop();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  client = await f.restart({ collect: false });
  expect(await client.request(check, 'POST', undefined, 'rate')).toEqual(
    limited,
  );
  expect(await client.request(check, 'POST', undefined, 'suppressed')).toEqual(
    limited,
  );
  expect(f.slack.calls).toHaveLength(callCount);

  f.slack.state.limited = false;
  f.slack.state.userError = 'invalid_auth';
  f.clock(30_000);
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"needs-attention"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  let saved = (await client.list())[0]!;
  expect(saved).toMatchObject({
    canReplaceCredentials: true,
    lastValidatedAt: f.now(),
    health: {
      accessIssue: { code: 'token-revoked' },
      live: { status: 'needs-attention', reason: 'access expired' },
      history: first.health.history,
      rateLimitDelay: null,
    },
  });
  f.clock(42);
  f.slack.state.down = true;
  const transient = await client.request(check, 'POST');
  expect(transient).toMatchObject({
    body: {
      source: {
        lastValidatedAt: saved.lastValidatedAt,
        health: {
          live: saved.health.live,
          history: saved.health.history,
          accessIssue: saved.health.accessIssue,
          validationNotice: { code: 'slack-unreachable' },
        },
      },
    },
  });
  f.slack.state.down = false;
  f.slack.state.userError = undefined;
  f.clock(15_000);
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"verified"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  saved = (await client.list())[0]!;
  expect(saved).toMatchObject({
    canReplaceCredentials: false,
    lastValidatedAt: f.now(),
    health: {
      live: first.health.live,
      history: first.health.history,
      accessIssue: null,
      validationNotice: null,
      rateLimitDelay: null,
    },
  });
  await f.inspect();
});

test('half-stage failure leaves the old pair active; an uncertain reply replays without staging again', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.userError = 'token_revoked';
  f.clock(100);
  await client.request(route(first.id, 'recheck'), 'POST');
  f.slack.state.userError = undefined;
  f.slack.state.appId = 'ANEWAPP';
  const before = await client.list();
  const refs = (await client.database.slackState(f.now()))!.version;
  f.slots.failWrite = 4;
  const replace = { ...f.otherPair, sourceId: first.id };
  expect(
    await client.request(tokens, 'POST', replace, 'replace'),
  ).toMatchObject({ status: 503 });
  expect(await client.list()).toEqual(before);
  expect((await client.database.slackState(f.now()))!.version).toEqual(refs);
  await client.secrets.collect();
  expect(f.slots.values.size).toBe(2);
  f.clock(100);
  const result = await client.request(tokens, 'POST', replace, 'replace');
  expect(connected(result.body)).toMatchObject({
    id: first.id,
    createdAt: first.createdAt,
    workspaceId: first.workspaceId,
    slackUserId: first.slackUserId,
    appId: 'ANEWAPP',
    lastValidatedAt: f.now(),
    canReplaceCredentials: false,
  });
  const writes = f.slots.writes;
  const calls = f.slack.calls.length;
  await client.stop();
  const resumed = await f.restart({ start: false });
  expect(await resumed.request(tokens, 'POST', replace, 'replace')).toEqual(
    result,
  );
  expect(f.slots.writes).toBe(writes);
  expect(f.slack.calls).toHaveLength(calls);
  await f.inspect();
});

test('offline boot retries with no timestamp change; Keychain read errors are not access issues', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  await client.stop();
  f.clock(1000);
  f.slack.state.down = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  client = await f.restart({ collect: false });
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"startup"') &&
            event.includes('"outcome":"check-deferred"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  expect((await client.list())[0]).toMatchObject({
    lastValidatedAt: first.lastValidatedAt,
    health: {
      accessIssue: null,
      validationNotice: { code: 'slack-unreachable' },
    },
  });
  f.slack.state.down = false;
  f.clock(15_000);
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"verified"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  const [recovered] = await client.list();
  expect(recovered?.health.validationNotice).toBeNull();
  f.slots.failRead = true;
  const check = route(first.id, 'recheck');
  expect(await client.request(check, 'POST', undefined, 'read')).toMatchObject({
    status: 503,
  });
  expect((await client.list())[0]).toEqual(recovered);
  f.slots.failRead = false;
  f.clock(100);
  expect(await client.request(check, 'POST', undefined, 'read')).toMatchObject({
    status: 200,
    body: { source: { lastValidatedAt: f.now() } },
  });
  await f.inspect();
});

test('reservations serialize conflicting retries and disconnect discards stale checks; ingestion lock is permanent', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  let begin!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    begin = resolve;
  });
  f.slack.state.beforeAuth = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      begin();
    });
  const check = route(first.id, 'recheck');
  const slow = client.request(check, 'POST', undefined, 'same');
  await entered;
  expect(await client.request(check, 'POST', undefined, 'same')).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_in_progress' } },
  });
  expect(
    await client.request(
      route(first.id, 'disconnect'),
      'POST',
      undefined,
      'same',
    ),
  ).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_key_reused' } },
  });
  const disconnecting = client.request(route(first.id, 'disconnect'), 'POST');
  f.slack.state.beforeAuth = undefined;
  release();
  expect((await slow).status).toBe(200);
  expect((await disconnecting).status).toBe(204);
  expect((await client.list())[0]?.status).toBe('disconnected');
  await client.stop();
  client = await f.restart({ start: false });
  connected(
    (await client.request(tokens, 'POST', { ...pair, sourceId: first.id }))
      .body,
  );
  await client.stop();

  const store = new ApplicationDatabase(f.filename);
  try {
    expect(store.transaction((tx) => lockSourceIdentity(tx, first.id))).toBe(
      true,
    );
    expect(store.transaction((tx) => lockSourceIdentity(tx, 'stale'))).toBe(
      false,
    );
  } finally {
    store.close();
  }
  client = await f.restart({ start: false });
  expect(
    await client.request(route(first.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 204 });
  expect((await client.list())[0]?.canForgetSetup).toBe(false);
  expect(
    await client.request(route(first.id, 'forget-setup'), 'POST'),
  ).toMatchObject({ status: 409 });
  const db = new Sqlite(f.filename, { readonly: true });
  try {
    expect(db.prepare('SELECT identity_locked FROM sources').get()).toEqual({
      identity_locked: 1,
    });
  } finally {
    db.close();
  }
  await f.inspect();
});

test('candidate rate limits suppress new attempts, never schedule unsaved work, and honor fallback deadlines', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  f.slack.state.limited = true;
  f.slack.state.retryAfter = 'invalid';
  const deferred = await client.request(tokens, 'POST', pair, 'slow');
  expect(deferred).toMatchObject({
    status: 200,
    body: {
      outcome: 'check-deferred',
      notice: { code: 'slack-unreachable', retryAt: f.now() + 15_000 },
    },
  });
  expect(await client.request(tokens, 'POST', pair)).toEqual(deferred);
  expect(f.slack.calls).toHaveLength(1);
  expect(f.slots.writes).toBe(0);
  expect(await client.list()).toEqual([]);
  f.clock(15_000);
  expect(await client.request(tokens, 'POST', pair, 'slow')).toEqual(deferred);
  expect(f.slack.calls).toHaveLength(1);
  f.slack.state.limited = false;
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.limited = true;
  const saved = await client.request(route(first.id, 'recheck'), 'POST');
  expect(saved).toMatchObject({
    status: 200,
    body: {
      source: {
        lastValidatedAt: first.lastValidatedAt,
        health: { rateLimitDelay: { retryAt: f.now() + 15_000 } },
      },
    },
  });
});

test('draining cancels the network and publishes neither stale health nor a receipt', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  let begin!: () => void;
  const entered = new Promise<void>((resolve) => {
    begin = resolve;
  });
  f.slack.state.beforeAuth = (signal) =>
    new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
      begin();
    });
  const check = route(first.id, 'recheck');
  const pending = client.request(check, 'POST', undefined, 'draining');
  await entered;
  client.sources.beginDrain();
  expect(await pending).toMatchObject({ status: 503 });
  expect((await client.list())[0]).toEqual(first);
  const store = new Sqlite(f.filename, { readonly: true });
  try {
    expect(
      store
        .prepare('SELECT 1 FROM action_requests WHERE identity = ?')
        .get('draining'),
    ).toBeUndefined();
  } finally {
    store.close();
  }
});

test('an invalid second activation rolls the writer back even after binding the first slot', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.userError = 'token_revoked';
  await client.request(route(first.id, 'recheck'), 'POST');
  const prior = await client.database.slackState(f.now());
  const [stage] = await client.database.reserveSecretPair();
  await f.slots.set(stage, f.otherPair.userToken);
  await expect(
    client.database.commitSource({
      action: {
        identity: 'failed-activation',
        route: 'submitSlackTokens',
        requestHash: 'fixture',
      },
      now: f.now() + 100,
      effect: {
        kind: 'candidate',
        target: first.id,
        id: first.id,
        slots: [stage, 'keychain-unreserved-fixture'],
        check: {
          outcome: 'verified',
          identity: {
            appId: 'ANEWAPP',
            grantedScopes: first.grantedScopes,
            slackUserDisplayName: first.slackUserDisplayName,
            slackUserId: first.slackUserId,
            workspaceDomain: first.workspaceDomain,
            workspaceId: first.workspaceId,
            workspaceName: first.workspaceName,
          },
        },
      },
    }),
  ).rejects.toThrow('Invalid worker result');
  expect(await client.database.slackState(f.now())).toEqual(prior);
  expect(
    await client.database.lookupSourceAction({
      identity: 'failed-activation',
      route: 'submitSlackTokens',
      requestHash: 'fixture',
    }),
  ).toEqual({ state: 'new' });
  await client.secrets.collect();
  expect([...f.slots.values.values()].sort()).toEqual(
    Object.values(pair).sort(),
  );
  await f.inspect();
});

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
  let profileGate:
    { user: string; captured: () => void; released: Promise<void> } | undefined;
  type Event =
    | { kind: 'ready' }
    | { kind: 'history-event'; event: SlackHistoryEvent }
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

test('emitted service imports the 12-place workspace newest first, resumes the exact held page, and retrieves originals', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  let throttled = false;
  let historyRetriedAt: number | undefined;
  f.slack.history.override = (method) => {
    if (method === 'conversations.history' && !throttled) {
      throttled = true;
      return {
        status: 429,
        retryAfter: '1',
        body: { ok: false, error: 'ratelimited' },
      };
    }
    if (method === 'conversations.history') historyRetriedAt ??= Date.now();
  };
  const client = await launchHistory(f, true);
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  expect(saved.health.history).toMatchObject({
    status: 'loading',
    completed: 0,
    unit: 'places',
  });
  // Observe the committed pacing event rather than sampling a transient one-
  // second health delay. Pacing's controlled-clock test covers the health field.
  const rateLimit = await waitFor(
    () => client.historyEvents.find(({ code }) => code === 'rate-limited'),
    fixtureState('the committed Slack history rate limit'),
  );
  const request = await waitFor(
    () => client.held,
    fixtureState('the held history page'),
  );
  expect(rateLimit).toMatchObject({ method: 'conversations.history' });
  expect(historyRetriedAt).toBeGreaterThanOrEqual(rateLimit.retryAt!);
  expect((await client.list())[0]?.health.history).toMatchObject({
    status: 'loading',
    total: 12,
    completed: 0,
  });
  // Probe the real browse snapshot and setup routes while background
  // history work still owns a live page and its durable checkpoint.
  const snapshot = await waitFor(async () => {
    try {
      return await client.sdk.getViewSnapshot({
        params: { viewId: 'local-all' },
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'storage_unavailable')
        return;
      throw error;
    }
  }, fixtureState('Browse all conversations during history import'));
  expect(snapshot.viewId).toBe('local-all');
  expect(snapshot.marker).toBeTruthy();
  const boundedRead = () => ({ signal: AbortSignal.timeout(5_000) });
  const [health, onboarding, directory, routes] = await Promise.all([
    client.sdk.health(boundedRead()),
    client.sdk.getOnboarding(boundedRead()),
    client.sdk.listViews(boundedRead()),
    client.sdk.listAiRoutes(boundedRead()),
  ]);
  expect(health).toMatchObject({ status: 'ready', database: 'ok' });
  expect(onboarding.steps.length).toBeGreaterThan(0);
  expect(directory.views.some(({ key }) => key === 'all')).toBe(true);
  const route = routes.items.find(({ task }) => task === 'attention')!;
  expect(
    await client.sdk.updateAiRoute({
      ...boundedRead(),
      params: { task: 'attention' },
      body: { profileId: 'stronger', expectedVersion: route.version },
    }),
  ).toMatchObject({ profileId: 'stronger' });
  expect((await client.list())[0]?.health.history.status).toBe('loading');
  const interrupted = f.slack.historyCalls.find(
    ({ method, params }) =>
      method === request.method &&
      params.channel === request.channel &&
      params.cursor === request.cursor,
  )!;
  expect(
    query(
      f.filename,
      'SELECT count(*) AS count FROM source_messages WHERE place_id=?',
      interrupted.params.channel,
    )[0],
  ).toMatchObject({ count: 3 });
  expect(
    query(
      f.filename,
      "SELECT id FROM slack_history_page WHERE cursor = 'P3' AND state='pending' AND place_id=?",
      interrupted.params.channel,
    ),
  ).toHaveLength(1);
  const preCrash = [...f.slack.historyCalls];
  await client.stop(true);
  workspace.places.push({ ...workspace.places[0]!, id: 'CJOINEDLATER' });
  const restarted = await launchHistory(f);
  const finished = await waitForHistory(
    restarted.list,
    saved.id,
    largeImportSettleTimeoutMs,
  );
  expect(finished.health).toMatchObject({
    history: { status: 'complete' },
    live: { status: 'not-started' },
    rateLimitDelay: null,
  });
  expect(finished).toMatchObject({
    id: saved.id,
    canForgetSetup: false,
  });
  const calls = f.slack.historyCalls;
  expect(
    calls.filter(({ method }) => method === 'users.conversations'),
  ).toHaveLength(
    preCrash.filter(({ method }) => method === 'users.conversations').length,
  );
  expect(
    calls.filter(
      ({ params }) =>
        JSON.stringify(params) === JSON.stringify(interrupted.params),
    ),
  ).toHaveLength(2);
  expect(
    calls.some(
      ({ params }) =>
        params.channel === 'CJOINEDLATER' || params.channel === 'CUNJOINED',
    ),
  ).toBe(false);
  const firstHistory = calls.find(
    ({ method }) => method === 'conversations.history',
  )!;
  const older = calls.findIndex(
    ({ method, params }) =>
      method === 'conversations.history' &&
      params.oldest !== firstHistory.params.oldest,
  );
  expect(older).toBeGreaterThan(0);
  expect(
    new Set(
      calls
        .slice(0, older)
        .filter(({ method }) => method === 'conversations.history')
        .map(({ params }) => params.channel),
    ).size,
  ).toBe(12);
  expect(
    calls
      .slice(0, older)
      .filter(({ method }) => method === 'conversations.replies'),
  ).toHaveLength(2);
  const ordered = calls
    .filter(({ method }) => method === 'conversations.history')
    .map(({ params }) => Number(params.oldest));
  expect(ordered).toEqual([...ordered].sort((a, b) => b - a));
  expect(
    query<{ count: number }>(
      f.filename,
      'SELECT count(*) AS count FROM source_messages',
    )[0]!.count,
  ).toBeGreaterThan(1900);
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM source_places'),
  ).toEqual([{ count: 12 }]);
  expect(
    query(
      f.filename,
      'SELECT id FROM source_messages WHERE identifier = ?',
      'C0/' + workspace.root,
    ),
  ).toHaveLength(1);
  const [reply] = query<{ id: string; parent_id: string }>(
    f.filename,
    'SELECT id,parent_id FROM source_messages WHERE identifier = ?',
    'C0/' + workspace.reply,
  );
  expect(reply?.parent_id).toBe('C0/' + workspace.root);
  const [deleted] = query<{ id: string }>(
    f.filename,
    'SELECT id FROM source_messages WHERE identifier = ? AND deleted=1 AND text IS NULL',
    'C0/' + workspace.deleted,
  );
  expect(deleted).toBeDefined();
  expect(
    query(
      f.filename,
      "SELECT identifier,kind FROM source_accounts WHERE identifier = 'BTEST'",
    ),
  ).toEqual([{ identifier: 'BTEST', kind: 'app' }]);
  expect(
    query(
      f.filename,
      "SELECT count(*) AS count FROM source_evidence WHERE current=1 AND fact_key NOT LIKE 'participant-%'",
    ),
  ).toEqual([{ count: 13 }]);

  const normalizedRows = (filename: string) =>
    query(
      filename,
      `SELECT identifier,place_id,parent_id,timestamp,text,
    attachment_names,deleted FROM source_messages ORDER BY identifier`,
    );
  const recordChanges = (filename: string) =>
    query(
      filename,
      `SELECT kind,count(*) AS count
    FROM change_log WHERE kind LIKE 'source-message.%' GROUP BY kind ORDER BY kind`,
    );
  const afterCrashRows = normalizedRows(f.filename);
  const afterCrashChanges = recordChanges(f.filename);

  const missing = randomUUID();
  const recovered = await restarted.database.fetchSlackOriginals({
    messageIds: [reply!.id, deleted!.id, missing],
  });
  expect(recovered).toMatchObject({
    status: 'partial',
    originals: [
      {
        status: 'recovered',
        message: {
          id: reply!.id,
          parent: { identifier: 'C0/' + workspace.root },
        },
      },
      { status: 'deleted', id: deleted!.id },
      { status: 'unavailable', id: missing },
    ],
  });
  const time = Date.now();
  const range = await restarted.database.fetchSlackOriginals({
    place: { sourceId: saved.id, identifier: 'C0' },
    from: time - 600_000,
    to: time,
  });
  expect(range).toMatchObject({ status: 'complete', limits: [] });
  if (range.status === 'retryable')
    throw new Error('Expected a recovered range');
  expect(
    range.originals.some(
      (original) =>
        original.status === 'recovered' && original.message.id === reply!.id,
    ),
  ).toBe(true);
  expect(
    range.originals.some(
      (original) =>
        original.status === 'recovered' &&
        original.message.timestamp === workspace.root,
    ),
  ).toBe(false);
  await f.inspect();
  await restarted.stop();

  // The uninterrupted import sees the same provider data and no late join.
  vi.restoreAllMocks();
  workspace.places.pop();
  const baseline = await fixture(true);
  baseline.slack.history.workspace = workspace;
  const fresh = await baseline.restart({ history: true });
  const baselineSource = connected(
    (await fresh.request(tokens, 'POST', pair)).body,
  );
  const baselineFinished = await waitForHistory(
    fresh.list,
    baselineSource.id,
    largeImportSettleTimeoutMs,
  );
  expect(baselineFinished.health.history.status).toBe('complete');
  expect(normalizedRows(baseline.filename)).toEqual(afterCrashRows);
  expect(recordChanges(baseline.filename)).toEqual(afterCrashChanges);
}, 450_000);

test('repeated invalid cursors exhaust the exact page; source restrictions and operational gaps persist across restart', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(2);
  let firstWindow: string | null = null;
  f.slack.history.override = (method, form) => {
    if (method !== 'conversations.history') return;
    firstWindow ??= form.get('oldest');
    if (form.get('oldest') !== firstWindow) return;
    if (form.get('channel') === 'C0')
      return { body: { ok: false, error: 'retention_policy' } };
    if (form.get('channel') === 'G1' && form.get('cursor') === 'P3')
      return { body: { ok: false, error: 'invalid_cursor' } };
  };
  const client = await f.restart({ history: true });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  const state = (await waitForHistory(client.list, saved.id, 20_000)).health
    .history;
  expect(state).toMatchObject({
    status: 'limited',
    limits: [
      {
        description:
          'Accomplice could not finish reading this history after retrying.',
      },
      { description: 'Slack does not provide this history.' },
    ],
  });
  const [failed] = query<{
    cursor: string;
    generation: number;
    resets: number;
    job_id: number;
    state: string;
  }>(
    f.filename,
    "SELECT p.cursor,p.generation,p.resets,p.job_id,j.state FROM slack_history_page p JOIN jobs j ON j.id=p.job_id WHERE p.phase='history' AND p.state='limited' AND p.place_id='G1'",
  );
  expect(failed).toMatchObject({ cursor: 'P3', resets: 1, state: 'dead' });
  expect(
    query(
      f.filename,
      'SELECT count(*) AS count FROM job_attempts WHERE job_id=?',
      failed!.job_id,
    ),
  ).toEqual([{ count: 5 }]);
  expect(
    query(
      f.filename,
      "SELECT count(*) AS count FROM slack_history_page WHERE phase='history' AND state='covered'",
    ),
  ).toEqual([{ count: 58 }]);
  await client.stop();
  const count = f.slack.historyCalls.length;
  const restarted = await f.restart({ history: true });
  expect((await restarted.list())[0]?.health.history).toEqual(state);
  expect(f.slack.historyCalls).toHaveLength(count);
}, 30_000);

test.each([false, true])(
  'discovery exhaustion freezes only successfully returned pages (partial=%s)',
  async (partial) => {
    const f = await fixture(true);
    const workspace = (f.slack.history.workspace = syntheticHistory());
    // With partial discovery the first four places are committed before a malformed page.
    f.slack.history.override = (method, form) =>
      method === 'users.conversations' && (!partial || !!form.get('cursor'))
        ? { body: { ok: true, channels: [{ id: 'not valid' }] } }
        : undefined;
    const client = await f.restart({ history: true });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    const finished = await waitForHistory(client.list, saved.id);
    expect(finished.health.history).toMatchObject({
      status: 'limited',
      limits: [
        {
          description:
            'Accomplice could not finish reading this history after retrying.',
        },
      ],
    });
    expect(
      query(f.filename, 'SELECT count(*) AS count FROM slack_history_place'),
    ).toEqual([{ count: partial ? 4 : 0 }]);
    expect(
      query(
        f.filename,
        'SELECT discovery_complete FROM slack_history_run WHERE source_id=?',
        saved.id,
      ),
    ).toEqual([{ discovery_complete: 0 }]);
    expect(workspace.places.length).toBeGreaterThan(4);
  },
  historyTestTimeoutMs,
);

test('aborts publication across disconnect and resumes the same checkpoint on reconnect', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  const gate = Promise.withResolvers<void>();
  let first = true;
  let entered = false;
  const client = await f.restart({
    history: true,
    async afterRead(request) {
      if (!first || request.method !== 'conversations.history') return;
      first = false;
      entered = true;
      await gate.promise;
    },
  });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  try {
    await waitFor(
      () => entered || undefined,
      fixtureState('a history request to enter the gate'),
    );
    await client.request(route(saved.id, 'disconnect'), 'POST');
  } finally {
    gate.resolve();
  }
  await vi.waitFor(
    () => {
      const states = query(
        f.filename,
        `SELECT j.state FROM jobs j JOIN slack_history_page p ON p.job_id=j.id WHERE p.phase='history'`,
      );
      expect(states).toEqual([{ state: 'blocked' }]);
    },
    { timeout: 5000, interval: 100 },
  );
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM source_messages'),
  ).toEqual([{ count: 0 }]);
  const [checkpoint] = query(
    f.filename,
    "SELECT id,cursor FROM slack_history_page WHERE phase='history'",
  );
  expect(checkpoint).toMatchObject({ cursor: '' });
  expect((await client.list())[0]).toMatchObject({
    status: 'disconnected',
    canForgetSetup: false,
  });
  const resumed = connected(
    (
      await client.request(tokens, 'POST', {
        ...f.otherPair,
        sourceId: saved.id,
      })
    ).body,
  );
  expect(resumed.id).toBe(saved.id);
  expect(
    (await waitForHistory(client.list, saved.id, 10_000)).health.history.status,
  ).toBe('complete');
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM slack_history_run'),
  ).toEqual([{ count: 1 }]);
  expect(
    f.slack.historyCalls.filter(
      ({ method }) => method === 'users.conversations',
    ),
  ).toHaveLength(1);
}, 35_000);

test('confirmed read credential errors block without spending the page retry budget', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  f.slack.history.override = (method) =>
    method === 'conversations.history'
      ? { body: { ok: false, error: 'token_revoked' } }
      : undefined;
  const client = await f.restart({ history: true });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  await vi.waitFor(
    async () => {
      expect((await client.list())[0]?.health.accessIssue).toMatchObject({
        code: 'token-revoked',
      });
      expect(
        query(
          f.filename,
          `SELECT j.state,j.attempts,p.cursor FROM jobs j JOIN slack_history_page p ON p.job_id=j.id WHERE p.phase='history'`,
        ),
      ).toEqual([{ state: 'blocked', attempts: 0, cursor: '' }]);
    },
    { timeout: 5000, interval: 100 },
  );
  f.slack.history.override = () => undefined;
  expect(
    await client.request(route(saved.id, 'recheck'), 'POST'),
  ).toMatchObject({ status: 200 });
  expect(
    (await waitForHistory(client.list, saved.id, 10_000)).health,
  ).toMatchObject({
    accessIssue: null,
    live: { status: 'not-started' },
    history: { status: 'complete' },
  });
}, 30_000);

test('a legacy connection gets one configured run and empty successful discovery is complete', async () => {
  const f = await fixture(true);
  const legacy = await f.restart();
  const original = connected((await legacy.request(tokens, 'POST', pair)).body);
  expect(original.health.history.status).toBe('not-started');
  expect(
    await legacy.request('/v1/config/slack/backfillDays', 'PUT', { value: 29 }),
  ).toMatchObject({ status: 400 });
  expect(
    await legacy.request('/v1/config/slack/backfillDays', 'PUT', { value: 45 }),
  ).toMatchObject({ status: 200 });
  await legacy.stop();
  const client = await f.restart({ history: true });
  const saved = await waitForHistory(client.list, original.id, 10_000);
  if (saved.health.history.status !== 'complete')
    throw new Error('Incomplete empty discovery');
  expect(saved.id).toBe(original.id);
  const { from, to } = saved.health.history.period;
  expect(to - from).toBe(45 * 86_400_000);
  expect(
    await client.request('/v1/config/slack/backfillDays', 'PUT', { value: 60 }),
  ).toMatchObject({ status: 200 });
  expect(
    await client.request(route(saved.id, 'recheck'), 'POST'),
  ).toMatchObject({ status: 200 });
  expect(
    query(f.filename, 'SELECT depth,discovery_complete FROM slack_history_run'),
  ).toEqual([{ depth: 45, discovery_complete: 1 }]);
  expect((await client.list())[0]?.health.history).toEqual(
    saved.health.history,
  );
}, 30_000);

test.each(['tombstone', 'message_deleted'] as const)(
  'covers a Slack thread whose parent is returned as %s',
  async (subtype) => {
    const f = await fixture(true);
    const now = Date.now();
    const workspace = (f.slack.history.workspace = syntheticHistory(now));
    workspace.places.splice(1);
    const ts = (secondsAgo: number) =>
      `${Math.floor(now / 1000) - secondsAgo}.000000`;
    const root = ts(100);
    const reply = ts(50);
    const deleted =
      subtype === 'tombstone'
        ? { ts: root, subtype, reply_count: 1 }
        : {
            ts: ts(30),
            subtype,
            deleted_ts: root,
            previous_message: { ts: root, reply_count: 1 },
          };
    // Discovery must expand the tombstone itself, not rely on a broadcast
    // reply in channel history to discover the thread.
    workspace.messages.set('C0', [deleted]);
    workspace.threads.set(`C0/${root}`, [
      deleted,
      { ts: reply, thread_ts: root, user: 'UOWNER', text: 'Surviving reply' },
    ]);
    const client = await f.restart({ history: true });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    expect(
      (await waitForHistory(client.list, saved.id, 10_000)).health.history
        .status,
    ).toBe('complete');
    expect(
      query(
        f.filename,
        "SELECT state,root_seen FROM slack_history_page WHERE phase='thread'",
      ),
    ).toEqual([{ state: 'covered', root_seen: 1 }]);
    expect(query(f.filename, 'SELECT * FROM slack_history_limit')).toEqual([]);
    expect(
      query(
        f.filename,
        'SELECT identifier,deleted,text,parent_id FROM source_messages ORDER BY identifier',
      ),
    ).toEqual([
      { identifier: `C0/${root}`, deleted: 1, text: null, parent_id: null },
      {
        identifier: `C0/${reply}`,
        deleted: 0,
        text: 'Surviving reply',
        parent_id: `C0/${root}`,
      },
    ]);
    await expect(
      client.database.fetchSlackOriginals({
        place: { sourceId: saved.id, identifier: 'C0' },
        from: now - 600_000,
        to: now,
      }),
    ).resolves.toMatchObject({
      status: 'complete',
      limits: [],
      originals: [
        { status: 'deleted' },
        { status: 'recovered', message: { identifier: `C0/${reply}` } },
      ],
    });
  },
  30_000,
);

test.each([
  {
    reason: 'import-failed',
    failure: { ok: true, messages: [{ ts: 'bad' }] },
    description:
      'Accomplice could not finish reading this history after retrying.',
  },
  {
    reason: 'source-restriction',
    failure: { ok: false, error: 'thread_not_found' },
    description: 'Slack does not provide this history.',
  },
])(
  'keeps a $reason thread gap separate from ordinary place coverage',
  async ({ reason, failure, description }) => {
    const f = await fixture(true);
    const workspace = (f.slack.history.workspace = syntheticHistory());
    workspace.places.splice(2);
    // The latest day's records can finish, but the thread fails in the next window.
    const broadcast = workspace.messages.get('C0')!.shift()!;
    let newest: string | null = null;
    let nextWindowStarted = false;
    const gate = Promise.withResolvers<void>();
    const client = await f.restart({
      history: true,
      async afterRead(request) {
        if (request.method !== 'conversations.history') return;
        newest ??= request.oldest;
        if (request.oldest === newest || nextWindowStarted) return;
        nextWindowStarted = true;
        await gate.promise;
      },
    });
    f.slack.history.override = (method, form) => {
      if (method === 'conversations.replies') return { body: failure };
      if (
        method === 'conversations.history' &&
        newest !== null &&
        form.get('oldest') !== newest &&
        form.get('channel') === 'C0' &&
        form.get('cursor') === ''
      ) {
        if (
          nextWindowStarted &&
          f.slack.historyCalls.filter(
            ({ method, params }) =>
              method === 'conversations.history' &&
              params.oldest !== newest &&
              params.channel === 'C0' &&
              !params.cursor,
          ).length > 1
        )
          return;
        return {
          body: {
            ok: true,
            messages: [{ ...broadcast, ts: form.get('oldest')! }],
          },
        };
      }
    };
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    try {
      await waitFor(
        () => nextWindowStarted || undefined,
        fixtureState('the next history window to enter the gate'),
      );
      expect((await client.list())[0]?.health.history).toMatchObject({
        status: 'loading',
        total: 2,
        oldestCoveredAt: Math.round(Number(newest) * 1000),
      });
    } finally {
      gate.resolve();
    }
    const previous = (await waitForHistory(client.list, saved.id)).health
      .history;
    expect(previous.status).toBe('limited');
    expect(
      query(
        f.filename,
        'SELECT reason,place_id,thread_root FROM slack_history_limit',
      ),
    ).toEqual([{ reason, place_id: 'C0', thread_root: workspace.root }]);
    const threadLimit = { changeKind: 'Slack thread replies', description };
    expect(previous).toEqual({ status: 'limited', limits: [threadLimit] });
    expect(
      query(
        f.filename,
        'SELECT place_id,state FROM slack_history_place ORDER BY place_id',
      ),
    ).toEqual([
      { place_id: 'C0', state: 'covered' },
      { place_id: 'G1', state: 'covered' },
    ]);
    const now = Date.now();
    f.slack.history.override = () => undefined;
    const range = {
      place: { sourceId: saved.id, identifier: 'C0' },
      from: now - 600_000,
      to: now,
    };
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'complete',
      limits: [],
    });
    workspace.messages.get('C0')!.unshift(broadcast);
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'partial',
      limits: [threadLimit],
    });
    f.slack.history.override = (method) =>
      method === 'conversations.replies'
        ? { body: { ok: false, error: 'thread_not_found' } }
        : undefined;
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'partial',
      limits: expect.arrayContaining([
        {
          changeKind: 'Slack thread replies',
          description: 'Slack does not provide this history.',
        },
      ]),
    });
    await expect(
      client.database.fetchSlackOriginals({
        ...range,
        place: { ...range.place, identifier: 'G1' },
      }),
    ).resolves.toMatchObject({ status: 'complete', limits: [] });
    f.slack.history.override = (method) =>
      method === 'conversations.history'
        ? { status: 502, body: { ok: false } }
        : undefined;
    await expect(client.database.fetchSlackOriginals(range)).resolves.toEqual({
      status: 'retryable',
    });
    expect((await client.list())[0]?.health.history).toEqual(previous);
  },
  historyTestTimeoutMs,
);

test(
  'live wire acks committed intake while history loads and scopes an unknown DM check',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    f.slack.history.workspace = workspace;
    let releaseHistory!: () => void;
    let releaseMembers!: () => void;
    const history = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const members = new Promise<void>((resolve) => {
      releaseMembers = resolve;
    });
    let holdMembers = false;
    cleanups.push(async () => {
      releaseHistory();
      releaseMembers();
    });
    const client = await f.restart({
      live: true,
      history: true,
      conversations: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' ||
          (holdMembers && request.method === 'users.conversations')
        ) {
          const cancel = new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          await Promise.race([
            cancel,
            request.method === 'conversations.history' ? history : members,
          ]);
        }
      },
    });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    await until('the live socket', () => client.wire.sockets.length === 1);
    const socket = client.wire.sockets[0]!;
    socket.hello();
    const initial = await waitFor(async () => {
      const health = (await client.list())[0]!.health;
      if (
        health.live.status === 'current' &&
        health.history.status === 'loading' &&
        health.history.total === 12
      )
        return health.live;
    }, settle('live current while history loads'));
    const ts = slackTime(Date.now());
    const rootTs = slackTime(Date.now() - 30_000);
    const message = {
      type: 'message',
      channel: 'C0',
      ts,
      thread_ts: rootTs,
      text: 'Invented live message',
    };
    socket.deliver('env1', 'EvLive', message);
    await acked(socket, 'env1');
    const [placed] = query<{ id: string; time: number }>(
      f.filename,
      `
      SELECT m.id, c.committed_at AS time FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id
        JOIN conversation_history_members hm ON hm.message_id=m.id
        JOIN conversation_history h ON h.sequence=hm.sequence
        JOIN change_log c ON c.subject_id=h.id AND c.kind='conversation.membership.changed'
        JOIN conversation_units u ON u.id=cm.unit_id AND u.kind='thread' AND u.structural_key=?
      WHERE m.identifier=? AND hm.before_conversation IS NULL
    `,
      'C0/' + rootTs,
      'C0/' + ts,
    );
    expect(placed).toBeDefined();
    const address = await client.database.conversationFixture({
      kind: 'address',
      messageId: placed!.id,
    });
    expect(typeof address).toBe('string');
    const path = '/v1/conversations/' + address;
    expect(await client.request(path)).toMatchObject({
      status: 200,
      body: { kind: 'row', row: { address, visibleMessageIds: [placed!.id] } },
    });
    expect(Date.now() - placed!.time).toBeLessThan(1000);
    expect(
      await client.request(path, 'GET', undefined, '', false),
    ).toMatchObject({ status: 401 });
    expect(await client.request(path + '?viewer=UOTHER')).toMatchObject({
      status: 400,
    });
    expect(await client.request('/v1/conversations/a%20b')).toMatchObject({
      status: 400,
    });
    expect(await client.request('/v1/conversations/missing')).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    const log = () =>
      query(
        f.filename,
        `SELECT c.kind FROM change_log c JOIN source_messages m ON c.subject_id=m.id WHERE m.identifier=? AND c.kind LIKE 'source-message.%'`,
        'C0/' + ts,
      );
    expect(log()).toEqual([{ kind: 'source-message.new' }]);
    socket.deliver('env2', 'EvLive', message);
    await acked(socket, 'env2');
    expect(log()).toHaveLength(1);

    holdMembers = true;
    workspace.places.unshift({ ...workspace.places[2]!, id: 'DNEW' });
    const dm = { ...message, channel: 'DNEW', text: 'Invented direct message' };
    socket.deliver('env3', 'EvNewDM', dm);
    await until('the unknown DM check to be pending', async () => {
      const health = (await client.list())[0]!.health;
      return (
        health.conversationCheckPending === true &&
        isDeepStrictEqual(health.live, initial)
      );
    });
    expect(socket.acks).not.toContain('env3');
    expect(
      query(
        f.filename,
        'SELECT id FROM source_messages WHERE place_id=?',
        'DNEW',
      ),
    ).toHaveLength(0);
    socket.deliver('env4', 'EvSecond', {
      ...message,
      ts: slackTime(Date.now()),
    });
    await acked(socket, 'env4');
    releaseMembers();
    await acked(socket, 'env3');
    expect(
      query(
        f.filename,
        'SELECT id FROM source_messages WHERE place_id=?',
        'DNEW',
      ),
    ).toHaveLength(1);
    expect((await client.list())[0]!.health).toMatchObject({ live: initial });
    expect(
      (await client.list())[0]!.health.conversationCheckPending,
    ).toBeUndefined();

    socket.refresh();
    await until(
      'the replacement socket',
      () => client.wire.sockets.length === 2,
    );
    const replacement = client.wire.sockets[1]!;
    expect(socket.readyState).toBe(1);
    replacement.hello();
    await until(
      'the superseded socket to close',
      () => socket.readyState === 3,
    );
    expect((await client.list())[0]!.health).toMatchObject({ live: initial });
    expect(
      query(
        f.filename,
        'SELECT source_id FROM slack_event_receipt WHERE event_id=?',
        'EvLive',
      ),
    ).toEqual([{ source_id: saved.id }]);
    releaseHistory();
  },
  liveTestTimeoutMs,
);

test.each([false, true])(
  'restart checks access before recovering an hour (omit older search hit: %s)',
  async (omitHit) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(2);
    const now = Date.now();
    const interrupted = now - 60 * 60_000;
    const edit = slackTime(interrupted + 60_000);
    const deleted = slackTime(interrupted + 70_000);
    const oldRoot = slackTime(interrupted - 60 * 86_400_000);
    const newReply = slackTime(interrupted + 90_000);
    const missed = slackTime(interrupted + 120_000);
    workspace.messages.set('C0', [
      { ts: deleted, text: 'Will be deleted' },
      { ts: edit, text: 'Will be edited' },
    ]);
    workspace.messages.set('G1', [
      { ts: edit, text: 'Previously visible private content' },
    ]);
    f.slack.history.workspace = workspace;
    const first = await f.restart({ history: true, live: true });
    const saved = connected((await first.request(tokens, 'POST', pair)).body);
    await until('the first live socket', () => first.wire.sockets.length === 1);
    first.wire.sockets[0]!.hello();
    await until(
      'the first import of both places',
      () =>
        query(
          f.filename,
          'SELECT text FROM source_messages WHERE place_id IN (?,?)',
          'C0',
          'G1',
        ).length === 3,
    );
    const privateId = query<{ id: string }>(
      f.filename,
      'SELECT id FROM source_messages WHERE place_id=?',
      'G1',
    )[0]!.id;
    const publicId = query<{ id: string }>(
      f.filename,
      'SELECT id FROM source_messages WHERE identifier=?',
      'C0/' + edit,
    )[0]!.id;
    await first.stop();
    // Simulate an hour of sleep from the persisted checkpoint, without changing the host clock.
    const sqlite = new Sqlite(f.filename);
    sqlite
      .prepare('UPDATE slack_live_state SET confirmed_ms=?,gap_start_ms=NULL')
      .run(interrupted);
    sqlite.close();
    workspace.places.splice(1, 1, { ...workspace.places[0]!, id: 'CGAIN' });
    workspace.messages.set('C0', [
      { ts: missed, text: 'Missed message' },
      { ts: edit, text: 'Edited while asleep', edited: { ts: missed } },
    ]);
    workspace.messages.set('CGAIN', []);
    workspace.threads.set('C0/' + oldRoot, [
      { ts: oldRoot, text: 'Root from two months ago', reply_count: 2 },
      {
        ts: slackTime(interrupted - 59 * 86_400_000),
        thread_ts: oldRoot,
        text: 'Earlier reply',
      },
      { ts: newReply, thread_ts: oldRoot, text: 'Search-only reply' },
    ]);
    f.slack.history.search = omitHit
      ? []
      : [
          {
            channel: { id: 'C0' },
            ts: newReply,
            thread_ts: oldRoot,
            text: 'Do not use this snippet',
          },
          { channel: { id: 'G1' }, ts: newReply, thread_ts: oldRoot },
          { channel: { id: 'C0' }, ts: newReply, thread_ts: oldRoot },
        ];
    let allow!: () => void;
    const membership = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const second = await f.restart({
      history: true,
      live: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method !== 'users.conversations') return;
        await Promise.race([
          membership,
          new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          ),
        ]);
      },
    });
    await until(
      'the restarted live socket',
      () => second.wire.sockets.length === 1,
    );
    const openAt = Date.now();
    second.wire.sockets[0]!.hello();
    await until('the access check to hold the gap', async () => {
      const health = (await second.list())[0]!.health;
      return (
        health.live.status === 'behind' &&
        health.live.reason === 'catching up' &&
        health.accessCheckPending === true
      );
    });
    expect(
      await second.database.fetchSlackOriginals({
        messageIds: [publicId, privateId],
      }),
    ).toMatchObject({
      originals: [
        { status: 'unavailable', id: publicId },
        { status: 'unavailable', id: privateId },
      ],
    });
    allow();
    const live = await waitFor(async () => {
      const row = (await second.list()).find(
        (source) => source.id === saved.id,
      )!;
      if (row.health.live.status === 'current') return row.health;
    }, settle('live to be current after recovery'));
    expect(live.live).toMatchObject({ since: expect.any(Number) });
    if (live.live.status === 'current')
      expect(live.live.since - openAt).toBeLessThan(1000);
    expect(live.accessCheckPending).toBeUndefined();
    expect(live.coverageLimits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'older-thread-replies',
          period: expect.objectContaining({ from: interrupted }),
        }),
        expect.objectContaining({ kind: 'gap-edits-deletions' }),
      ]),
    );
    expect(
      query(
        f.filename,
        'SELECT place,visible FROM source_place_access WHERE place IN (?,?) ORDER BY place',
        'G1',
        'CGAIN',
      ),
    ).toEqual([
      { place: 'CGAIN', visible: 1 },
      { place: 'G1', visible: 0 },
    ]);
    expect(
      query(
        f.filename,
        'SELECT text,deleted FROM source_messages WHERE place_id=? AND timestamp=?',
        'C0',
        deleted,
      ),
    ).toEqual([{ text: null, deleted: 1 }]);
    expect(
      query(
        f.filename,
        'SELECT text FROM source_messages WHERE place_id=? AND timestamp IN (?,?) ORDER BY timestamp',
        'C0',
        edit,
        missed,
      ),
    ).toEqual([{ text: 'Edited while asleep' }, { text: 'Missed message' }]);
    expect(
      query(
        f.filename,
        'SELECT text FROM source_messages WHERE place_id=? AND (timestamp=? OR parent_id=?) ORDER BY timestamp',
        'C0',
        oldRoot,
        'C0/' + oldRoot,
      ),
    ).toEqual(
      omitHit
        ? []
        : [
            { text: 'Root from two months ago' },
            { text: 'Earlier reply' },
            { text: 'Search-only reply' },
          ],
    );
    expect(
      await second.database.fetchSlackOriginals({
        messageIds: [publicId, privateId],
      }),
    ).toMatchObject({
      originals: [
        { status: 'recovered' },
        { status: 'unavailable', id: privateId },
      ],
    });
  },
  liveTestTimeoutMs,
);

test(
  'pre-commit rollback leaves no ack; post-commit lost ack retries only the receipt',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      live: true,
      history: true,
      liveFaults: true,
      conversations: true,
    });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    const active = async (index: number) => {
      await until(
        `live socket ${index + 1}`,
        () => c.wire.sockets.length > index,
      );
      const socket = c.wire.sockets[index]!;
      socket.hello();
      await until(
        `live to be current on socket ${index + 1}`,
        async () => (await c.list())[0]!.health.live.status === 'current',
      );
      return socket;
    };
    const first = await active(0);
    await until('the first place access', () =>
      isDeepStrictEqual(
        query(f.filename, 'SELECT place FROM source_place_access'),
        [{ place: 'C0' }],
      ),
    );
    const ts = slackTime(Date.now());
    const event = {
      type: 'message',
      channel: 'C0',
      ts,
      text: 'Atomic test message',
    };
    const effect = () =>
      query(
        f.filename,
        'SELECT id FROM source_messages WHERE identifier=?',
        'C0/' + ts,
      );
    const receipts = () =>
      query(
        f.filename,
        'SELECT event_id FROM slack_event_receipt WHERE source_id=?',
        saved.id,
      );
    await waitForHistory(c.list, saved.id);
    const formation = () =>
      query(
        f.filename,
        `
      SELECT
        (SELECT count(*) FROM conversation_membership) AS members,
        (SELECT count(*) FROM conversation_history) AS history,
        (SELECT count(*) FROM conversation_history_members) AS history_members,
        (SELECT count(*) FROM change_log WHERE kind LIKE 'conversation.%') AS events,
        (SELECT json_group_array(json_array(id, last_trigger_seq)) FROM
          (SELECT id, last_trigger_seq FROM jobs WHERE type LIKE 'conversations.%' ORDER BY id)
        ) AS triggers
    `,
      );
    // Observe the rejected writer call before the coordinator commits the
    // independent socket gap, which legitimately writes visibility and jobs.
    let rolledBack: ReturnType<typeof formation> | undefined;
    const live = c.database.slackLive.bind(c.database);
    vi.spyOn(c.database, 'slackLive').mockImplementation(async (command) => {
      try {
        return await live(command);
      } catch (error) {
        if (command.kind === 'event' && command.event.eventId === 'EvCrash')
          rolledBack = formation();
        throw error;
      }
    });
    try {
      await c.database.setSlackTestFault('intake-commit', true);
      const before = formation();
      first.deliver('first', 'EvCrash', event);
      await until(
        'the failed intake to close its socket',
        () => first.readyState === 3,
      );
      expect(first.acks).not.toContain('first');
      expect(effect()).toHaveLength(0);
      expect(receipts()).toEqual([]);
      expect(rolledBack).toEqual(before);
      await c.database.setSlackTestFault('intake-commit', false);
      const second = await active(1);
      second.loseNextAck = true;
      expect(
        second.retry('first', 'second', 'EvCrash', event, Date.now()),
      ).toBe(true);
      await until(
        'the lost ack to close its socket',
        () => second.readyState === 3,
      );
      expect(second.acks).not.toContain('second');
      expect(effect()).toHaveLength(1);
      expect(receipts()).toEqual([{ event_id: 'EvCrash' }]);
      workspace.messages.set('C0', [{ ts, text: 'Atomic test message' }]);
      const third = await active(2);
      third.retry('second', 'third', 'EvCrash', event, Date.now());
      await acked(third, 'third');
      expect(effect()).toHaveLength(1);
      expect(receipts()).toEqual([{ event_id: 'EvCrash' }]);
      expect(
        query(
          f.filename,
          `SELECT c.kind FROM change_log c JOIN source_messages m ON c.subject_id=m.id WHERE m.identifier=? AND c.kind='source-message.new'`,
          'C0/' + ts,
        ),
      ).toHaveLength(1);
    } finally {
      await c.database.setSlackTestFault('intake-commit', false);
    }
  },
  liveTestTimeoutMs,
);

// Restart from a synthetic older durable point; the new worker still uses its
// actual clock, job leases, dedicated access lane and bound user-token bridge.
async function liveGapFixture(includeReply = false) {
  const f = await fixture(true);
  const from = Date.now() - 60 * 60_000;
  const stamp = slackTime(from + 60_000);
  const reply = slackTime(from + 70_000);
  const root = slackTime(from - 60 * 86_400_000);
  const place = 'C0';
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  const candidate = { ts: stamp, text: 'Previously observed candidate' };
  const threadReply = {
    ts: reply,
    thread_ts: root,
    text: 'Reply not in ordinary history',
  };
  workspace.messages.set(
    place,
    includeReply ? [candidate, threadReply] : [candidate],
  );
  if (includeReply)
    workspace.threads.set(place + '/' + root, [
      { ts: root, text: 'Pre-window root' },
      threadReply,
    ]);
  f.slack.history.workspace = workspace;

  const initial = await f.restart({ live: true, history: true });
  const saved = connected((await initial.request(tokens, 'POST', pair)).body);
  await hello(initial);
  const rows = await waitFor(() => {
    const rows = query<{ id: string; identifier: string }>(
      f.filename,
      'SELECT id,identifier FROM source_messages WHERE place_id=? ORDER BY timestamp',
      place,
    );
    if (rows.length === (includeReply ? 3 : 1)) return rows;
  }, settle('the initial live import'));
  await until('initial thread discovery to complete', () =>
    isDeepStrictEqual(
      query(
        f.filename,
        "SELECT state FROM slack_catch_up_run WHERE kind='initial-thread-discovery'",
      ),
      [{ state: 'complete' }],
    ),
  );
  await initial.stop();
  const sqlite = new Sqlite(f.filename);
  try {
    sqlite
      .prepare('UPDATE slack_live_state SET confirmed_ms=?, gap_start_ms=NULL')
      .run(from);
  } finally {
    sqlite.close();
  }
  workspace.messages.set(place, []);
  workspace.threads.clear();
  return { ...f, from, stamp, reply, root, candidate, place, saved, rows };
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
function gapMessage(filename: string, place: string, ts: string) {
  return query<{
    id: string;
    text: string | null;
    deleted: number;
    source_version: string;
  }>(
    filename,
    'SELECT id,text,deleted,source_version FROM source_messages WHERE place_id=? AND timestamp=?',
    place,
    ts,
  )[0];
}
function gapSteps(filename: string) {
  return query<{ kind: string; state: string; cursor: string; job_id: number }>(
    filename,
    `
    SELECT s.kind,s.state,s.cursor,s.job_id FROM slack_catch_up_step s
    JOIN slack_catch_up_run r ON r.id=s.run_id WHERE r.kind='gap' AND r.state='active'`,
  );
}

test.each(['partial', 'permission-denied', 'rate-limited'] as const)(
  'a %s history traversal cannot prove absence',
  async (mode) => {
    const f = await liveGapFixture();
    let attempts = 0;
    f.slack.history.override = (method, form) => {
      if (method !== 'conversations.history') return;
      attempts++;
      if (mode === 'partial')
        return form.get('cursor')
          ? { body: { ok: true, messages: [] } }
          : {
              body: {
                ok: true,
                is_limited: true,
                messages: [],
                response_metadata: { next_cursor: 'P1' },
              },
            };
      if (mode === 'rate-limited' && attempts === 1)
        return {
          status: 429,
          retryAfter: '2',
          body: { ok: false, error: 'ratelimited' },
        };
      return { body: { ok: false, error: 'not_in_channel' } };
    };
    const client = await f.restart({ live: true, history: true });
    await hello(client);
    if (mode === 'rate-limited') {
      await until('the rate-limit delay to be reported', async () => {
        const health = (await client.list())[0]!.health;
        return (
          health.live.status === 'behind' &&
          typeof health.rateLimitDelay?.retryAt === 'number'
        );
      });
      expect(attempts).toBe(1);
      expect(gapMessage(f.filename, f.place, f.stamp)?.deleted).toBe(0);
    }
    const health = await liveAgain(client);
    expect(attempts).toBe(mode === 'permission-denied' ? 1 : 2);
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      text: f.candidate.text,
      deleted: 0,
    });
    expect(health.coverageLimits?.map((x) => x.kind)).toEqual(
      expect.arrayContaining(['gap-read-limited', 'gap-edits-deletions']),
    );
  },
  liveTestTimeoutMs,
);

test(
  'ordinary history excludes replies from its absence proof; later positive evidence repairs only the inferred tombstone',
  async () => {
    const f = await liveGapFixture(true);
    const held = pause();
    let observed = false;
    const client = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'conversations.history' && !observed) {
          observed = true;
          await held.read(signal);
        }
      },
    });
    const socket = await hello(client);
    await until('the held history read', () => observed);
    const historyCandidates = query<{ native_id: string }>(
      f.filename,
      `
    SELECT e.native_id FROM slack_scan_evidence e
      JOIN slack_catch_up_step s ON s.id=e.step_id
      WHERE s.kind='history' AND s.place=? AND e.version IS NOT NULL`,
      f.place,
    );
    expect(historyCandidates).toEqual([{ native_id: f.place + '/' + f.stamp }]);
    expect(gapMessage(f.filename, f.place, f.reply)?.deleted).toBe(0);
    held.release();

    await liveAgain(client);
    const inferred = gapMessage(f.filename, f.place, f.stamp)!;
    expect(inferred).toMatchObject({ deleted: 1, text: null });
    expect(JSON.parse(inferred.source_version)).toMatchObject({
      kind: 'inferred-deleted',
    });
    expect(gapMessage(f.filename, f.place, f.reply)?.deleted).toBe(0);
    const explicit = slackTime(f.from + 80_000);
    socket.deliver('explicit', 'EvExplicit', {
      type: 'message',
      channel: f.place,
      subtype: 'message_deleted',
      deleted_ts: explicit,
      event_ts: slackTime(Date.now()),
    });
    await acked(socket, 'explicit');
    socket.deliver('old', 'EvOldOriginal', {
      type: 'message',
      channel: f.place,
      ts: f.stamp,
      text: 'Old delivery cannot repair inference',
    });
    await acked(socket, 'old');
    expect(gapMessage(f.filename, f.place, f.stamp)).toEqual(inferred);

    f.slack.history.workspace!.messages.set(f.place, [
      { ts: f.stamp, text: 'Later proof of existence' },
      { ts: explicit, text: 'Provider copy of explicitly deleted message' },
    ]);
    await client.database.fetchSlackOriginals({
      place: { sourceId: f.saved.id, identifier: f.place },
      from: f.from,
      to: f.from + 120_000,
    });
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      id: inferred.id,
      text: 'Later proof of existence',
      deleted: 0,
    });
    const terminal = gapMessage(f.filename, f.place, explicit)!;
    expect(terminal).toMatchObject({ deleted: 1, text: null });
    expect(JSON.parse(terminal.source_version)).toMatchObject({
      kind: 'deleted',
    });
  },
  liveTestTimeoutMs,
);

test.each([
  'new live edit',
  'new observation of identical text',
  'revoked and regained access',
] as const)(
  'stale gap evidence cannot delete a record after %s',
  async (change) => {
    const f = await liveGapFixture();
    const held = pause();
    let observed = false;
    const client = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'conversations.history' && !observed) {
          observed = true;
          await held.read(signal);
        }
      },
    });
    const socket = await hello(client);
    await until('the held history read', () => observed);
    expect(
      query(
        f.filename,
        'SELECT native_id FROM slack_scan_evidence WHERE version IS NOT NULL',
      ),
    ).toEqual([{ native_id: f.place + '/' + f.stamp }]);
    const send = async (id: string, event: object) => {
      socket.deliver(id, id, event);
      await acked(socket, id);
    };
    const message = {
      type: 'message',
      channel: f.place,
      ts: f.stamp,
      text: f.candidate.text,
    };
    if (change === 'revoked and regained access') {
      const revision = slackTime(Date.now());
      await send('leave', {
        type: 'member_left_channel',
        channel: f.place,
        user: 'UPRIYA',
        event_ts: revision,
      });
      await send('join', {
        type: 'member_joined_channel',
        channel: f.place,
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          f.place,
        ),
      ).toEqual([{ visible: 1 }]);
    } else if (change === 'new live edit') {
      const edited = slackTime(Date.now());
      await send('edit', {
        ...message,
        subtype: 'message_changed',
        event_ts: edited,
        message: { ts: f.stamp, text: 'New live edit', edited: { ts: edited } },
      });
    } else await send('same', message);
    held.release();
    await liveAgain(client);
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      id: f.rows.find((row) => row.identifier === f.place + '/' + f.stamp)!.id,
      deleted: 0,
      text: change === 'new live edit' ? 'New live edit' : f.candidate.text,
    });
  },
  liveTestTimeoutMs,
);

test(
  'only gap-held intake blocks promotion; an incomplete access traversal never releases the gate',
  async () => {
    const f = await liveGapFixture();
    const scoped = pause();
    let membershipPhase: 'incomplete' | 'complete' | 'scoped' = 'incomplete';
    let partialReads = 0;
    let scopeDispatched = false;
    f.slack.history.override = (method) => {
      if (
        method === 'users.conversations' &&
        membershipPhase === 'incomplete'
      ) {
        partialReads++;
        return { body: { ok: true, channels: [], is_limited: true } };
      }
      return;
    };
    const client = await f.restart({
      live: true,
      history: true,
      liveFaults: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'users.conversations' &&
          membershipPhase === 'scoped'
        ) {
          scopeDispatched = true;
          await scoped.read(signal);
        }
      },
    });
    const socket = await hello(client);
    const blocked = 'EvGapStage';
    const independent = 'EvScopedStage';
    const staged = () =>
      query<{ event_id: string; gap_run_id: string | null }>(
        f.filename,
        'SELECT event_id,gap_run_id FROM slack_live_pending_event ORDER BY event_id',
      );
    try {
      await until(
        'the incomplete access traversal to hold the gate',
        async () => {
          if (partialReads === 0) return false;
          const health = (await client.list())[0]!.health;
          return (
            health.live.status === 'behind' &&
            health.accessCheckPending === true
          );
        },
      );
      expect(gapSteps(f.filename)).toHaveLength(0);
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          f.place,
        ),
      ).toEqual([{ visible: 1 }]);
      expect(
        await client.database.fetchSlackOriginals({
          messageIds: [f.rows[0]!.id],
        }),
      ).toMatchObject({
        originals: [{ id: f.rows[0]!.id, status: 'unavailable' }],
      });

      // Fail just the receipt transaction, not staging or the recovery jobs. This
      // leaves a real gap-held event for the finish job to account for.
      await client.database.setSlackTestFault('gap-disposition', true);
      socket.deliver('gap-held', blocked, {
        type: 'message',
        channel: f.place,
        ts: slackTime(Date.now()),
        text: 'Wait for gap disposition',
      });
      await until('the gap-held event to be staged', () => {
        const rows = staged();
        return (
          rows.length === 1 &&
          rows[0]!.event_id === blocked &&
          typeof rows[0]!.gap_run_id === 'string'
        );
      });
      expect(socket.acks).not.toContain('gap-held');

      membershipPhase = 'complete';
      await openGate(client);
      membershipPhase = 'scoped';
      socket.deliver('scoped', independent, {
        type: 'message',
        channel: 'DWAIT',
        ts: slackTime(Date.now()),
        text: 'Scoped only',
      });
      await until(
        'the independent scoped event to wait behind the gap',
        async () => {
          const rows = staged();
          const steps = gapSteps(f.filename);
          if (
            rows.length !== 2 ||
            rows[0]!.event_id !== blocked ||
            typeof rows[0]!.gap_run_id !== 'string' ||
            rows[1]!.event_id !== independent ||
            rows[1]!.gap_run_id !== null ||
            !steps.some((x) => x.kind === 'search' && x.state === 'complete') ||
            !steps.some((x) => x.kind === 'finish' && x.state === 'pending')
          )
            return false;
          const health = (await client.list())[0]!.health;
          return (
            health.live.status === 'behind' &&
            health.conversationCheckPending === true
          );
        },
      );

      const opening = query<{ opening_ms: number }>(
        f.filename,
        'SELECT opening_ms FROM slack_live_state',
      )[0]!.opening_ms;
      await client.database.setSlackTestFault('gap-disposition', false);
      await until('the scoped membership read', () => scopeDispatched);
      expect(await liveAgain(client)).toMatchObject({
        live: { status: 'current', since: opening },
        conversationCheckPending: true,
      });
      expect(staged()).toEqual([{ event_id: independent, gap_run_id: null }]);
      await acked(socket, 'gap-held');
      expect(socket.acks).not.toContain('scoped');
      scoped.release();
      await until(
        'the scoped event to be acked and its check to clear',
        async () =>
          (await client.list())[0]!.health.conversationCheckPending ===
            undefined && socket.acks.includes('scoped'),
      );
      expect(
        query(
          f.filename,
          'SELECT id FROM source_messages WHERE place_id=?',
          'DWAIT',
        ),
      ).toEqual([]);
    } finally {
      scoped.release();
      await client.database.setSlackTestFault('gap-disposition', false);
    }
  },
  liveTestTimeoutMs,
);

test(
  'restart during a paged gap protects the committed page and preserves older search and provisional limits',
  async () => {
    const f = await liveGapFixture();
    const early = slackTime(f.from + 120_000);
    const later = slackTime(f.from + 180_000);
    {
      const sql = new Sqlite(f.filename);
      try {
        const write = sql.prepare(
          'INSERT INTO slack_coverage_limit (source_id,kind,from_ms,to_ms) VALUES (?,?,?,?)',
        );
        write.run(
          f.saved.id,
          'gap-history-scan-only',
          f.from - 60_000,
          f.from + 60_000,
        );
        write.run(
          f.saved.id,
          'older-thread-replies',
          f.from - 30_000,
          f.from + 60_000,
        );
      } finally {
        sql.close();
      }
    }
    f.slack.history.override = (method, form) =>
      method === 'conversations.history'
        ? form.get('cursor') === 'P1'
          ? {
              body: {
                ok: true,
                messages: [
                  { ts: later, text: 'Recovered on page two' },
                  f.candidate,
                ],
              },
            }
          : {
              body: {
                ok: true,
                messages: [{ ts: early, text: 'Committed before restart' }],
                response_metadata: { next_cursor: 'P1' },
              },
            }
        : undefined;
    const held = pause();
    let pageTwoStarted = false;
    const interrupted = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' &&
          request.cursor === 'P1'
        ) {
          pageTwoStarted = true;
          await held.read(signal);
        }
      },
    });
    await hello(interrupted);
    await until('page two of the gap history', () => pageTwoStarted);
    const checkpoint = gapSteps(f.filename).find(
      (step) => step.kind === 'history',
    );
    expect(checkpoint).toMatchObject({
      state: 'pending',
      cursor: 'P1',
      job_id: expect.any(Number),
    });
    const earlyId = gapMessage(f.filename, f.place, early)?.id;
    expect(earlyId).toBeDefined();
    expect(gapMessage(f.filename, f.place, later)).toBeUndefined();
    await interrupted.stop();

    const readAgain = pause();
    const resumed = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'users.conversations')
          await readAgain.read(signal);
      },
    });
    await hello(resumed);
    await until('the resumed access check to hold the gap', async () => {
      const health = (await resumed.list())[0]!.health;
      return (
        health.live.status === 'behind' && health.accessCheckPending === true
      );
    });
    // Evidence tied to a prior boot is obsolete, but its accepted page effects and
    // the old checkpoint remain. Re-reading under new access must not duplicate them.
    expect(
      query(
        f.filename,
        `SELECT r.state,s.cursor FROM slack_catch_up_step s
    JOIN slack_catch_up_run r ON r.id=s.run_id WHERE s.job_id=?`,
        checkpoint!.job_id,
      ),
    ).toEqual([{ state: 'obsolete', cursor: 'P1' }]);
    expect(gapMessage(f.filename, f.place, early)?.id).toBe(earlyId);
    readAgain.release();
    const health = await liveAgain(resumed);
    expect(gapMessage(f.filename, f.place, early)).toMatchObject({
      id: earlyId,
      text: 'Committed before restart',
    });
    expect(gapMessage(f.filename, f.place, later)?.text).toBe(
      'Recovered on page two',
    );
    expect(
      query(
        f.filename,
        "SELECT position FROM change_log WHERE kind='source-message.new' AND subject_id=?",
        earlyId,
      ),
    ).toHaveLength(1);
    expect(health.coverageLimits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'gap-history-scan-only',
          period: { from: f.from - 60_000, to: f.from + 60_000 },
        }),
        expect.objectContaining({
          kind: 'older-thread-replies',
          period: { from: f.from - 30_000, to: expect.any(Number) },
        }),
      ]),
    );
    expect(
      f.slack.historyCalls.filter((call) => call.method === 'search.messages')
        .length,
    ).toBeGreaterThan(1);
  },
  liveTestTimeoutMs,
);
test('emitted participants refresh the directory and replay VIP corrections through the SDK', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  workspace.members.push(
    { id: 'UMANAGER', name: 'Manager', team_id: 'TACME', deleted: false },
    { id: 'UNEXT', name: 'Successor', team_id: 'TACME', deleted: false },
    { id: 'UPEER', name: 'Peer', team_id: 'TACME', deleted: false },
    { id: 'UREPORT', name: 'Report', team_id: 'TACME', deleted: false },
    { id: 'UGUEST', name: 'Local guest', team_id: 'TACME', deleted: false },
  );
  const time = (seconds: number) =>
    String(Math.floor(Date.now() / 1000) - seconds) + '.000001';
  for (let i = 0; i < 6; i++) {
    const ts = time(3200 + i * 1800),
      reply = time(3190 + i * 1800);
    const root = {
      ts,
      user: 'UMANAGER',
      text: 'Invented root',
      reply_count: 1,
    };
    workspace.messages.get('C0')!.unshift(root);
    workspace.threads.set('C0/' + ts, [
      root,
      { ts: reply, user: 'UMANAGER', thread_ts: ts, text: 'Invented reply' },
    ]);
  }
  let manager = 'UMANAGER',
    ambiguous = false;
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get') {
      const fields = [{ id: 'XFMANAGER', type: 'user', label: ' Manager ' }];
      if (ambiguous)
        fields.push({ id: 'XFALT', type: 'user', label: 'Reports to' });
      return { body: { ok: true, profile: { fields } } };
    }
    if (method === 'users.profile.get') {
      const user = form.get('user');
      const value =
        user === 'UPRIYA' || user === 'UPEER'
          ? manager
          : user === 'UREPORT'
            ? 'UPRIYA'
            : '';
      return {
        body: { ok: true, profile: { fields: { XFMANAGER: { value } } } },
      };
    }
    return undefined;
  };
  const child = await launchHistory(f, false, true);
  const saved = connected((await child.request(tokens, 'POST', pair)).body);
  const { sdk } = child;
  const read = async (name: string) => {
    const found = (await sdk.listParticipants()).participants.find(
      (entry) => entry.name === name,
    );
    expect(found).toBeDefined();
    return found!;
  };
  const labels = (entry: Awaited<ReturnType<typeof read>>) =>
    entry.judgments!.labels.map((label) => label.label);
  const previous = await vi.waitFor(
    async () => {
      const entry = await read('Manager');
      expect(labels(entry)).toEqual(['manager', 'vip']);
      expect(entry.judgments!.importance.computed).toMatchObject({
        value: 'high',
        why: { eligible: 0 },
      });
      return entry;
    },
    { timeout: 8000 },
  );
  const beforeVip = query<{ id: string; source_version: string }>(
    f.filename,
    "SELECT id,source_version FROM source_evidence WHERE fact_key='participant-vip' AND current=1",
  )[0]!;
  const params = { participantId: previous.id, label: 'vip' as const };
  const body = {
    membershipRevision: previous.membershipRevision,
    present: false,
  };
  const identity = randomUUID();
  await sdk.setParticipantLabel({ params, body, identity });
  await sdk.setParticipantLabel({ params, body, identity });
  await expect(
    sdk.setParticipantLabel({
      params,
      body: { ...body, present: true },
      identity,
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: 'idempotency_key_reused',
  });
  expect(labels(await read('Manager'))).toEqual(['manager']);
  manager = 'UNEXT';
  await vi.waitFor(
    async () => {
      expect(labels(await read('Manager'))).toEqual([]);
      expect(labels(await read('Successor'))).toEqual(['manager']);
      expect(labels(await read('Report'))).toEqual(['report']);
      expect(labels(await read('Peer'))).toEqual(['peer']);
      const vip = query<{ version: string }>(
        f.filename,
        'SELECT version FROM source_evidence_observations WHERE evidence_id=?',
        beforeVip.id,
      )[0]!;
      expect(JSON.parse(vip.version).sequence).toBeGreaterThan(
        JSON.parse(beforeVip.source_version).sequence,
      );
    },
    { timeout: 8000 },
  );
  expect(
    (await waitForHistory(child.list, saved.id)).health.history.status,
  ).toBe('complete');
  const peer = await vi.waitFor(
      async () => {
        const entry = await read('Peer');
        expect(entry.judgments!.importance.computed).toMatchObject({
          value: 'low',
        });
        return entry;
      },
      { timeout: 8000, interval: 100 },
    ),
    me = await read('Priya');
  expect(me.self).toBe(true);
  expect(labels(me)).toEqual([]);
  expect(me.judgments!.importance.computed).toMatchObject({
    value: 'low',
    why: { selfBehaviorExcluded: true },
  });
  const { joins, ...detail } = await sdk.getParticipant({
    params: { participantId: me.id },
  });
  expect(joins).toEqual([]);
  expect(detail).toEqual(me);
  expect((await read('external')).inactive).toBe(true);
  expect(labels(await read('external'))).toEqual(['external']);
  expect(labels(await read('Local guest'))).toEqual([]);
  expect(
    (await read('Fixture Relay')).judgments!.importance.computed,
  ).toMatchObject({ value: 'low' });

  const edit = {
    params: { participantId: peer.id },
    body: {
      membershipRevision: peer.membershipRevision,
      value: 'high' as const,
    },
  };
  await sdk.setParticipantImportance(edit);
  expect((await read('Peer')).judgments!.importance.effective).toMatchObject({
    value: 'high',
    why: { reason: 'set by you' },
  });
  await sdk.setParticipantImportance({
    ...edit,
    body: { ...edit.body, value: null },
  });
  await vi.waitFor(
    async () => {
      expect(
        (await read('Peer')).judgments!.importance.effective,
      ).toMatchObject({
        value: 'low',
      });
    },
    { timeout: 8000 },
  );
  await expect(
    sdk.setParticipantImportance({
      ...edit,
      body: { ...edit.body, membershipRevision: randomUUID() },
    }),
  ).rejects.toMatchObject({ status: 409, code: 'participant_view_changed' });

  const first = await sdk.listParticipants({ query: { limit: '1' } });
  const second = await sdk.listParticipants({
    query: { limit: '1', after: first.nextCursor! },
  });
  expect(second.participants[0]!.id > first.participants[0]!.id).toBe(true);
  expect((await child.request('/v1/participants?limit=201')).status).toBe(400);
  expect(
    (await child.request('/v1/participants?after=' + 'A'.repeat(91))).status,
  ).toBe(400);
  await expect(
    sdk.getParticipant({ params: { participantId: randomUUID() } }),
  ).rejects.toBeInstanceOf(ApiError);

  ambiguous = true;
  // Unlike the other waits, this one needs a whole fixture cycle: the cycle in
  // flight finishes its profile steps, idles for the fixture interval, and
  // only then reads the fields again. Each step is one background job, queued
  // in arrival order behind the post-import catch-up (grouping, embeddings and
  // one lifecycle evidence job per conversation). That takes about 1 s on an
  // idle machine and 5.5 to 8 s with every core contended, so 8 s was not a
  // hang bound. See context-agent/wiki/lifecycle.md.
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual([]),
    { timeout: 20_000 },
  );
  expect(
    (
      await child.request('/v1/config/slack/managerFieldLabel', 'PUT', {
        value: '  MANAGER  ',
      })
    ).status,
  ).toBe(200);
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual(['manager']),
    { timeout: 8000 },
  );
  expect(
    (
      await child.request('/v1/config/slack/managerFieldLabel', 'PUT', {
        value: null,
      })
    ).status,
  ).toBe(200);
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual([]),
    { timeout: 8000, interval: 100 },
  );
  await child.stop();
}, 120_000);

async function directoryFixture() {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.length = 0;
  workspace.members.push(
    { id: 'UBOSS', name: 'Boss', team_id: 'TACME', deleted: false },
    { id: 'UNEW', name: 'New boss', team_id: 'TACME', deleted: false },
    { id: 'UPEER', name: 'Peer', team_id: 'TACME', deleted: false },
    { id: 'UREPORT', name: 'Report', team_id: 'TACME', deleted: false },
  );
  const cycle = () =>
    query<{
      generation: number;
      next_due: number;
      phase: string;
      field: string | null;
    }>(
      f.filename,
      'SELECT generation,next_due,phase,field FROM slack_directory_cycles',
    )[0];
  const settled = (after = 0) =>
    waitFor(() => {
      const row = cycle();
      if (row?.phase === 'idle' && row.generation > after) return row;
    }, fixtureState('a completed Slack directory cycle'));
  const calls = () =>
    f.slack.historyCalls.filter(
      ({ method }) =>
        method === 'team.profile.get' || method === 'users.profile.get',
    );
  const roles = async (client: Awaited<ReturnType<typeof launchHistory>>) => {
    const { participants } = await client.sdk.listParticipants();
    return Object.fromEntries(
      participants.flatMap((entry) =>
        (entry.judgments?.labels ?? []).flatMap((label) =>
          label.label === 'manager' ||
          label.label === 'peer' ||
          label.label === 'report'
            ? [[label.label, entry.name] as const]
            : [],
        ),
      ),
    );
  };
  const waitForRoles = (
    client: Parameters<typeof roles>[0],
    expected: Record<string, string>,
  ) =>
    vi.waitFor(async () => expect(await roles(client)).toEqual(expected), {
      timeout: 10_000,
      interval: 100,
    });
  return { f, cycle, settled, calls, roles, waitForRoles };
}

const managerField = { id: 'XFMANAGER', type: 'user', label: 'Manager' };
const alternateField = { id: 'XFALT', type: 'user', label: 'Reports to' };
const selectedProfile = (value: string, id = managerField.id) => ({
  body: { ok: true, profile: { fields: { [id]: { value } } } },
});
const initialDirectoryRoles = {
  manager: 'Boss',
  peer: 'Peer',
  report: 'Report',
};

test('emitted participant directory recovers a missed due date and refreshes on verified reconnect', async () => {
  const { f, cycle, settled, calls, waitForRoles } = await directoryFixture();
  let manager = 'UBOSS';
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get')
      return { body: { ok: true, profile: { fields: [managerField] } } };
    if (method === 'users.profile.get') {
      const user = form.get('user');
      return selectedProfile(
        user === 'UPRIYA' || user === 'UPEER'
          ? manager
          : user === 'UREPORT'
            ? 'UPRIYA'
            : '',
      );
    }
    return undefined;
  };

  const first = await launchHistory(f, false, true);
  const sourceId = connected(
    (await first.request(tokens, 'POST', pair)).body,
  ).id;
  await settled();
  await waitForRoles(first, initialDirectoryRoles);
  await first.stop();
  const initialCycle = cycle()!;
  expect(initialCycle.phase).toBe('idle');
  const beforeRestart = calls().length;
  manager = 'UNEW';
  await waitFor(
    () => Date.now() >= initialCycle.next_due || undefined,
    fixtureState('the saved directory due date to elapse'),
  );
  const resumed = await launchHistory(f, false, true);
  const resumedCycle = await settled(initialCycle.generation);
  expect(calls().slice(beforeRestart, beforeRestart + 2)).toEqual([
    { method: 'team.profile.get', params: { visibility: 'visible' } },
    {
      method: 'users.profile.get',
      params: { user: 'UPRIYA', include_labels: 'false' },
    },
  ]);
  await waitForRoles(resumed, {
    ...initialDirectoryRoles,
    manager: 'New boss',
  });

  expect(
    (await resumed.request(route(sourceId, 'disconnect'), 'POST')).status,
  ).toBe(204);
  const beforeReconnect = calls().length;
  await waitFor(
    () => Date.now() >= resumedCycle.next_due || undefined,
    fixtureState('the directory due date while disconnected'),
  );
  expect(calls()).toHaveLength(beforeReconnect);
  manager = 'UBOSS';
  expect(
    connected(
      (await resumed.request(tokens, 'POST', { ...f.otherPair, sourceId }))
        .body,
    ).id,
  ).toBe(sourceId);
  await settled(resumedCycle.generation);
  expect(
    calls()
      .slice(beforeReconnect, beforeReconnect + 2)
      .map(({ method }) => method),
  ).toEqual(['team.profile.get', 'users.profile.get']);
  await waitForRoles(resumed, initialDirectoryRoles);
  await resumed.stop();
}, 80_000);

test('emitted participant directory retains partial observations, clears complete ones, and fences an in-flight old caption', async () => {
  const { f, cycle, settled, calls, roles, waitForRoles } =
    await directoryFixture();
  let mode:
    | 'initial'
    | 'temporary-field-error'
    | 'partial'
    | 'clear'
    | 'stale'
    | 'reconfigured' = 'initial';
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get') {
      if (mode === 'temporary-field-error')
        return { status: 503, body: { ok: false } };
      return {
        body: {
          ok: true,
          profile: {
            fields:
              mode === 'reconfigured'
                ? [managerField, alternateField]
                : [managerField],
          },
        },
      };
    }
    if (method !== 'users.profile.get') return undefined;
    const user = form.get('user');
    if (mode === 'partial') {
      if (user === 'UPRIYA') return { body: { ok: true, profile: {} } };
      if (user === 'UPEER') return { status: 503, body: { ok: false } };
      if (user === 'UREPORT')
        return { body: { ok: true, profile: { fields: { XFMANAGER: {} } } } };
    }
    if (mode === 'clear') {
      const fields =
        user === 'UPRIYA'
          ? null
          : user === 'UREPORT'
            ? []
            : { XFOTHER: { value: 'not a manager field' } };
      return { body: { ok: true, profile: { fields } } };
    }
    if (mode === 'stale' && user === 'UPRIYA') return selectedProfile('USTALE');
    const manager = mode === 'reconfigured' ? 'UNEW' : 'UBOSS';
    return selectedProfile(
      user === 'UPRIYA' || user === 'UPEER'
        ? manager
        : user === 'UREPORT'
          ? 'UPRIYA'
          : '',
      mode === 'reconfigured' ? alternateField.id : managerField.id,
    );
  };
  const client = await launchHistory(f, false, true);
  expect((await client.request(tokens, 'POST', pair)).status).toBe(200);
  let current = await settled();
  await waitForRoles(client, initialDirectoryRoles);

  const beforeFieldError = calls().length;
  mode = 'temporary-field-error';
  current = await settled(current.generation);
  expect(
    calls()
      .slice(beforeFieldError)
      .map(({ method }) => method),
  ).toEqual(['team.profile.get']);
  expect(await roles(client)).toEqual(initialDirectoryRoles);

  const beforePartial = calls().length;
  mode = 'partial';
  current = await settled(current.generation);
  expect(
    calls()
      .slice(beforePartial)
      .filter((call) => call.method === 'users.profile.get')
      .map((call) => call.params.user),
  ).toEqual(expect.arrayContaining(['UPRIYA', 'UPEER', 'UREPORT']));
  expect(await roles(client)).toEqual(initialDirectoryRoles);

  mode = 'clear';
  await settled(current.generation);
  await waitForRoles(client, {});
  expect(
    query(
      f.filename,
      `SELECT subject_identifier, json_type(assertion, '$.value.manager') AS state
    FROM source_evidence WHERE current=1 AND fact_key='participant-manager'
      AND subject_identifier IN ('UPRIYA','UPEER','UREPORT') ORDER BY subject_identifier`,
    ),
  ).toEqual(
    ['UPEER', 'UPRIYA', 'UREPORT'].map((subject_identifier) => ({
      subject_identifier,
      state: 'null',
    })),
  );

  mode = 'stale';
  const gate = client.holdProfileReply('UPRIYA');
  await waitFor(
    () => gate.captured.then(() => true),
    fixtureState('the old profile reply to enter the gate'),
  );
  const held = cycle()!;
  expect(held).toMatchObject({ field: 'XFMANAGER', phase: 'self' });
  mode = 'reconfigured';
  try {
    expect(
      (
        await client.request('/v1/config/slack/managerFieldLabel', 'PUT', {
          value: 'Reports to',
        })
      ).status,
    ).toBe(200);
    expect(cycle()).toMatchObject({
      field: null,
      phase: 'fields',
      generation: held.generation + 1,
    });
  } finally {
    gate.release();
  }
  expect((await settled(held.generation)).field).toBe('XFALT');
  await waitForRoles(client, {
    ...initialDirectoryRoles,
    manager: 'New boss',
  });
  expect(
    query(
      f.filename,
      `SELECT id FROM source_evidence
    WHERE fact_key='participant-manager' AND json_extract(assertion, '$.value.manager')='USTALE'`,
    ),
  ).toEqual([]);
  await client.stop();
}, 80_000);

// Use the real pre-formation migration journal so the first emitted writer
// must migrate a database that already has Slack records and access grants.
async function legacyConversationSeed(
  filename: string,
  now: number,
  grouping = false,
) {
  const previous = join(dirname(filename), 'pre-conversations-migrations');
  const migrations = new URL(
    '../../../../packages/store/migrations/',
    import.meta.url,
  );
  const journal = JSON.parse(
    await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx < 13);
  await mkdir(join(previous, 'meta'), { recursive: true });
  await writeFile(
    join(previous, 'meta', '_journal.json'),
    JSON.stringify(journal),
  );
  for (const { tag } of journal.entries)
    await copyFile(
      new URL(tag + '.sql', migrations),
      join(previous, tag + '.sql'),
    );

  const db = new ApplicationDatabase(filename);
  try {
    db.migrate(previous);
    // Let the current CommonRecords writer populate its clocks and grants,
    // then restore the real pre-formation table shapes before startup.
    const writerColumns = [
      ['source_places', 'dm_peer', 'text'],
      ['source_messages', 'qualifying_edit', 'text'],
      ['source_messages', 'qualifying_post', 'integer DEFAULT 1 NOT NULL'],
      ['source_messages', 'original_missing', 'integer DEFAULT 0 NOT NULL'],
      ['source_activities', 'visibility', 'text'],
      ['source_work_items', 'visibility', 'text'],
    ] as const;
    db.transaction((tx) => {
      for (const [table, name, type] of writerColumns)
        tx.db.run(sql.raw(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`));
    });
    registerSourceChanges(db);
    const jobs = new Jobs(db);
    const properties = new Properties(db, jobs);
    const records = new CommonRecords(db, properties, jobs);
    properties.seal();
    const ids = db.transaction((tx) => {
      const sourceId = 'synthetic-legacy-source';
      const viewer = 'UPRIYA';
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TACME',
          workspaceName: 'Synthetic legacy',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ASYNTHETIC',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now), now);
      lockSourceIdentity(tx, sourceId);
      if (grouping) installGroupingRoute(tx);
      return ['C0', 'C8'].map((identifier) => {
        const place = { sourceId, identifier };
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        records.access(
          tx,
          { place, viewer, sourceVersion, visible: true },
          now,
        );
        records.place(
          tx,
          {
            ...place,
            type: 'channel',
            name: 'Legacy fixture',
            link: null,
            sourceVersion,
          },
          now,
          viewer,
        );
        const timestamp = slackTime(now - 10_000);
        return records.message(
          tx,
          {
            sourceId,
            identifier: identifier + '/' + timestamp,
            place,
            link: null,
            timestamp,
            sourceTime: now - 10_000,
            sourceVersion: { kind: 'original', observation: 1 },
            markup: {
              text: 'Invented legacy message in ' + identifier,
              mentions: [],
              links: [],
              references:
                grouping && identifier === 'C8'
                  ? [
                      {
                        position: 0,
                        namespace: 'slack',
                        resolution: 'unresolved',
                        identifier: 'synthetic.slack.com/C0/' + timestamp,
                        label: null,
                        nativeEvent: null,
                      },
                    ]
                  : [],
            },
          },
          now,
          viewer,
        ).id;
      });
    });
    db.transaction((tx) => {
      for (const [table, name] of writerColumns)
        tx.db.run(sql.raw(`ALTER TABLE ${table} DROP COLUMN ${name}`));
    });
    return ids;
  } finally {
    db.close();
  }
}

test('emitted service returns 503 during a partial seed and the next writer resumes it', async () => {
  const f = await fixture(true);
  const [first, second] = await legacyConversationSeed(f.filename, f.now());
  const checkpoint = () =>
    query<{ cursor_place: string; seeded: number }>(
      f.filename,
      'SELECT cursor_place, seeded FROM conversation_maintenance WHERE key = ?',
      'slack',
    )[0];
  const memberships = () =>
    query<{ message_id: string; unit_id: string; conversation_id: string }>(
      f.filename,
      'SELECT message_id, unit_id, conversation_id FROM conversation_membership ORDER BY message_id',
    );
  const paused = await f.restart({
    start: false,
    conversations: true,
    pauseConversationSeed: true,
  });
  const firstCheckpoint = await waitFor(
    () => {
      const state = checkpoint();
      return state?.cursor_place === 'C0' ? state : undefined;
    },
    settle('the first seed checkpoint to commit', 10_000),
  );
  expect(firstCheckpoint).toEqual({ cursor_place: 'C0', seeded: 0 });
  const partial = memberships();
  expect(partial).toMatchObject([{ message_id: first }]);
  expect(await paused.request('/health')).toMatchObject({
    status: 200,
    body: { status: 'ready', database: 'ok' },
  });
  expect(
    await paused.request('/v1/conversations/synthetic-valid-address'),
  ).toMatchObject({
    status: 503,
    body: { error: { code: 'storage_unavailable' } },
  });
  await paused.stop();

  const resumed = await f.restart({ start: false, conversations: true });
  const finalCheckpoint = await waitFor(
    () => {
      const state = checkpoint();
      return state?.seeded === 1 ? state : undefined;
    },
    settle('the restarted writer to finish the local seed', 10_000),
  );
  expect(finalCheckpoint).toEqual({ cursor_place: 'C8', seeded: 1 });
  const completed = memberships();
  expect(completed).toEqual(
    expect.arrayContaining([
      partial[0],
      expect.objectContaining({ message_id: second }),
    ]),
  );
  expect(completed).toHaveLength(2);
  expect(
    query(
      f.filename,
      'SELECT message_id FROM conversation_history_members WHERE before_conversation IS NULL ORDER BY message_id',
    ),
  ).toEqual([first, second].sort().map((message_id) => ({ message_id })));
  const address = await resumed.database.conversationFixture({
    kind: 'address',
    messageId: second!,
  });
  expect(typeof address).toBe('string');
  expect(await resumed.request('/v1/conversations/' + address)).toMatchObject({
    status: 200,
    body: { kind: 'row', row: { visibleMessageIds: [second] } },
  });
  expect(
    await resumed.request('/v1/conversations/synthetic-valid-address'),
  ).toEqual({ status: 404, body: { kind: 'not_found' } });
}, 30_000);

test(
  'conversation addresses follow the saved cohort through writer-only merge and split',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter((place) =>
      ['C0', 'C8', 'G1', 'D2'].includes(place.id),
    );
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.places.forEach((place) => workspace.messages.set(place.id, []));
    f.slack.history.workspace = workspace;
    let afterRead: (() => Promise<void>) | undefined;
    const c = await f.restart({
      live: true,
      history: true,
      conversations: true,
      afterConversationRead: async () => afterRead?.(),
    });
    connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await until(
      'four fixture places to be visible',
      () =>
        query(
          f.filename,
          'SELECT place FROM source_place_access WHERE visible=1',
        ).length === 4,
    );
    const time = Date.now() - 120_000;
    async function write(
      envelope: string,
      channel: string,
      offset: number,
      text: string,
    ) {
      const ts = slackTime(time + offset);
      socket.deliver(envelope, 'Ev' + envelope, {
        type: 'message',
        channel,
        ts,
        text,
        user: 'UOWNER',
      });
      await acked(socket, envelope);
      const [member] = query<{ id: string; conversation_id: string }>(
        f.filename,
        `
        SELECT m.id, cm.conversation_id FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id WHERE m.identifier=?
      `,
        channel + '/' + ts,
      );
      expect(member).toBeDefined();
      return member!;
    }
    const a = await write('AddressA', 'C0', 0, 'Invented rollout decision');
    const b = await write('AddressB', 'C8', 1000, 'Invented rollout follow-up');
    const addressB = await c.database.conversationFixture({
      kind: 'address',
      messageId: b.id,
    });
    expect(typeof addressB).toBe('string');
    const b2 = await write(
      'AddressB2',
      'C8',
      2000,
      'Invented additional detail',
    );
    expect(b.conversation_id).toBe(b2.conversation_id);
    expect(
      await c.database.conversationFixture({
        kind: 'merge',
        left: a.conversation_id,
        right: b.conversation_id,
        proof: a.id,
      }),
    ).toBe(a.conversation_id);
    expect(
      await c.database.conversationFixture({
        kind: 'split',
        conversationId: a.conversation_id,
        messages: [b2.id],
        proof: a.id,
      }),
    ).toContain(a.conversation_id);
    const path = '/v1/conversations/' + addressB;
    expect(await c.request(path)).toMatchObject({
      status: 200,
      body: {
        kind: 'choices',
        choices: [{ messageCount: 2 }, { messageCount: 1 }],
      },
    });
    const [separated] = query<{ message_id: string }>(
      f.filename,
      'SELECT message_id FROM conversation_address_members WHERE address=? AND message_id=?',
      addressB,
      b2.id,
    );
    expect(separated?.message_id).toBe(b2.id);
    const left = await c.database.conversationFixture({
      kind: 'address',
      messageId: a.id,
    });
    expect(await c.request('/v1/conversations/' + left)).toMatchObject({
      status: 200,
      body: { kind: 'row', row: { visibleMessageIds: [a.id, b.id] } },
    });

    // The two public rows are initially separate after the split. Merge
    // them again using just a private post, then revoke after the writer
    // returns the combined snapshot but before Fastify admits it.
    const bridge = await write(
      'AddressBridge',
      'G1',
      3000,
      'Invented private evidence',
    );
    const separatedId = query<{ conversation_id: string }>(
      f.filename,
      'SELECT conversation_id FROM conversation_membership WHERE message_id=?',
      b2.id,
    )[0]!.conversation_id;
    const right = await c.database.conversationFixture({
      kind: 'address',
      messageId: b2.id,
    });
    await c.database.conversationFixture({
      kind: 'merge',
      left: a.conversation_id,
      right: separatedId,
      proof: bridge.id,
    });
    expect(await c.request('/v1/conversations/' + left)).toMatchObject({
      status: 200,
      body: {
        row: {
          visibleMessageIds: [a.id, b.id, b2.id],
          mergeExplanations: expect.arrayContaining([expect.any(Object)]),
        },
      },
    });
    const held = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    afterRead = async () => {
      afterRead = undefined;
      held.resolve();
      await finished.promise;
    };
    const pending = c.request('/v1/conversations/' + left);
    try {
      await held.promise;
      socket.deliver('revoke-conversation-proof', 'EvRevokeConversationProof', {
        type: 'member_left_channel',
        channel: 'G1',
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      await acked(socket, 'revoke-conversation-proof');
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          'G1',
        ),
      ).toEqual([{ visible: 0 }]);
    } finally {
      finished.resolve();
    }
    expect(await pending).toMatchObject({
      status: 200,
      body: {
        row: {
          visibleMessageIds: [a.id, b.id],
          mergeExplanations: [{ support: expect.any(Array) }],
        },
      },
    });
    expect(await c.request('/v1/conversations/' + right)).toMatchObject({
      status: 200,
      body: { row: { visibleMessageIds: [b2.id], mergeExplanations: [] } },
    });
  },
  liveTestTimeoutMs,
);

test(
  'emitted conversation reads preserve a rollout split and hide private destinations and property inputs',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter((place) =>
      ['C0', 'C8', 'G1', 'D2'].includes(place.id),
    );
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.places.forEach((place) => workspace.messages.set(place.id, []));
    workspace.members.push({
      id: 'UPRIVATE',
      name: 'Synthetic private author',
      team_id: 'TACME',
      deleted: false,
    });
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      live: true,
      history: true,
      conversations: true,
    });
    const source = connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await waitForHistory(c.list, source.id);
    const time = Date.now() - 120_000;
    const stamp = (offset: number) => slackTime(time + offset);
    const send = async (eventId: string, payload: object) => {
      socket.deliver(eventId, eventId, payload);
      await acked(socket, eventId);
    };
    function member(channel: string, ts: string) {
      const result = query<{ id: string; conversation_id: string }>(
        f.filename,
        `
        SELECT m.id, cm.conversation_id FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id WHERE m.identifier=?
      `,
        channel + '/' + ts,
      )[0];
      expect(
        result,
        'the accepted message and membership should be committed',
      ).toBeDefined();
      return result!;
    }
    async function write(
      eventId: string,
      channel: string,
      ts: string,
      text: string,
      user = 'UPRIYA',
      thread?: string,
    ) {
      await send(eventId, {
        type: 'message',
        channel,
        ts,
        text,
        user,
        ...(thread ? { thread_ts: thread } : {}),
      });
      return member(channel, ts);
    }
    async function address(messageId: string) {
      const result = await c.database.conversationFixture({
        kind: 'address',
        messageId,
      });
      expect(typeof result).toBe('string');
      return result as string;
    }
    const read = (token: string) => c.request('/v1/conversations/' + token);
    async function row(token: string) {
      const result = await read(token);
      expect(result.status).toBe(200);
      const body = conversationResponse.parse(result.body);
      if (body.kind !== 'row') throw new Error('Expected one conversation row');
      return body.row;
    }

    const rollout = await write('EvRollout', 'C0', stamp(0), 'Release rollout');
    const hiring = await write(
      'EvHiring',
      'C0',
      stamp(1000),
      'Hiring discussion',
    );
    const rolloutAddress = await address(rollout.id);
    expect(await address(hiring.id)).toBe(rolloutAddress);
    expect((await row(rolloutAddress)).visibleMessageIds).toEqual([
      rollout.id,
      hiring.id,
    ]);
    await c.database.conversationFixture({
      kind: 'split',
      conversationId: rollout.conversation_id,
      messages: [hiring.id],
      proof: rollout.id,
    });
    const hiringAddress = await address(hiring.id);
    expect(hiringAddress).not.toBe(rolloutAddress);
    expect((await row(rolloutAddress)).visibleMessageIds).toEqual([rollout.id]);
    expect((await row(hiringAddress)).visibleMessageIds).toEqual([hiring.id]);
    expect(member('C0', stamp(0))).toEqual(rollout);
    expect(
      query(
        f.filename,
        `
      SELECT hm.message_id FROM conversation_history_members hm
      JOIN conversation_history h ON h.sequence=hm.sequence
      WHERE h.kind='split' AND hm.before_conversation=? AND hm.before_conversation<>hm.after_conversation
    `,
        rollout.conversation_id,
      ),
    ).toEqual([{ message_id: hiring.id }]);

    const publicPost = await write(
      'EvPublicPost',
      'C8',
      stamp(2000),
      'Original public text',
    );
    const deleted = await write(
      'EvDeletedPost',
      'C8',
      stamp(2500),
      'Deleted fixture text',
      'UPRIVATE',
      stamp(2000),
    );
    expect(deleted.conversation_id).toBe(publicPost.conversation_id);
    await send('EvEditPublic', {
      type: 'message',
      subtype: 'message_changed',
      channel: 'C8',
      event_ts: stamp(6000),
      message: {
        ts: stamp(2000),
        user: 'UPRIYA',
        text: 'Edited public text',
        edited: { ts: stamp(6000) },
      },
    });
    await send('EvRemoveReply', {
      type: 'message',
      subtype: 'message_deleted',
      channel: 'C8',
      event_ts: stamp(10_000),
      deleted_ts: stamp(2500),
      previous_message: { ts: stamp(2500), thread_ts: stamp(2000) },
    });
    expect(member('C8', stamp(2000))).toEqual(publicPost);
    expect(member('C8', stamp(2500))).toEqual(deleted);

    const privatePost = await write(
      'EvPrivatePost',
      'G1',
      stamp(3000),
      'Original private text',
      'UPRIVATE',
    );
    await send('EvEditPrivate', {
      type: 'message',
      subtype: 'message_changed',
      channel: 'G1',
      event_ts: stamp(8000),
      message: {
        ts: stamp(3000),
        user: 'UPRIVATE',
        text: 'Edited private text',
        edited: { ts: stamp(8000) },
      },
    });
    const dm = await write('EvDmRoot', 'D2', stamp(4000), 'Invented DM root');
    const dmReply = await write(
      'EvDmReply',
      'D2',
      stamp(4500),
      'Invented DM reply',
      'UPRIYA',
      stamp(4000),
    );
    expect((await row(await address(dm.id))).visibleMessageIds).toEqual([
      dm.id,
      dmReply.id,
    ]);

    const authors = await waitFor(() => {
      const views = query<{ identifier: string; id: string }>(
        f.filename,
        `
        SELECT a.identifier, va.view_id AS id FROM source_accounts a
        JOIN participant_view_accounts va ON va.account_id=a.id
        WHERE a.identifier IN ('UPRIYA','UPRIVATE')
      `,
      );
      if (views.length === 2)
        return new Map(views.map(({ identifier, id }) => [identifier, id]));
    }, settle('the two fixture author views to be committed'));
    const places = new Map(
      query<{ identifier: string; id: string }>(
        f.filename,
        'SELECT identifier, id FROM source_places',
      ).map(({ identifier, id }) => [identifier, id]),
    );

    await c.database.conversationFixture({
      kind: 'merge',
      left: publicPost.conversation_id,
      right: privatePost.conversation_id,
      proof: publicPost.id,
    });
    const saved = await address(publicPost.id);
    expect((await row(saved)).visibleMessageIds).toEqual([
      publicPost.id,
      deleted.id,
      privatePost.id,
    ]);
    await c.database.conversationFixture({
      kind: 'merge',
      left: rollout.conversation_id,
      right: publicPost.conversation_id,
      proof: rollout.id,
    });

    const mixed = await row(rolloutAddress);
    expect(mixed).toMatchObject({
      visibleMessageIds: [
        rollout.id,
        publicPost.id,
        deleted.id,
        privatePost.id,
      ],
      properties: {
        places: {
          value: ['C0', 'C8', 'G1'].map((key) => ({
            itemKind: 'source-place',
            itemId: places.get(key),
          })),
        },
        participants: {
          value: ['UPRIYA', 'UPRIVATE'].map((key) => ({
            itemKind: 'participant',
            itemId: authors.get(key),
          })),
        },
        startedAt: { value: time },
        lastActivityAt: { value: time + 8000 },
        messageCount: { value: 4 },
      },
    });
    expect(mixed.messages).toContainEqual({
      id: publicPost.id,
      sourceTime: stamp(2000),
      deleted: false,
      text: 'Edited public text',
    });
    expect(mixed.messages).toContainEqual({
      id: deleted.id,
      sourceTime: stamp(2500),
      deleted: true,
      text: null,
    });
    expect(JSON.stringify(mixed)).not.toContain('Deleted fixture text');
    expect(mixed.mergeExplanations).toHaveLength(2);

    async function access(eventId: string, visible: boolean) {
      await send(eventId, {
        type: visible ? 'member_joined_channel' : 'member_left_channel',
        channel: 'G1',
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          'G1',
        ),
      ).toEqual([{ visible: Number(visible) }]);
    }

    await access('EvFirstPrivateRevoke', false);
    // Still one shared conversation; the permitted inputs must be rebuilt.
    expect(member('G1', stamp(3000)).conversation_id).toBe(
      rollout.conversation_id,
    );
    const visible = await row(rolloutAddress);
    expect(visible).toMatchObject({
      visibleMessageIds: [rollout.id, publicPost.id, deleted.id],
      properties: {
        places: {
          value: ['C0', 'C8'].map((key) => ({
            itemKind: 'source-place',
            itemId: places.get(key),
          })),
        },
        participants: {
          value: [{ itemKind: 'participant', itemId: authors.get('UPRIYA') }],
        },
        startedAt: { value: time },
        lastActivityAt: { value: time + 6000 },
        messageCount: { value: 3 },
      },
    });
    expect(visible.mergeExplanations).toHaveLength(1);
    for (const hidden of [
      privatePost.id,
      places.get('G1')!,
      authors.get('UPRIVATE')!,
      'Edited private text',
    ])
      expect(JSON.stringify(visible)).not.toContain(hidden);

    await access('EvPrivateGrant', true);
    await c.database.conversationFixture({
      kind: 'split',
      conversationId: rollout.conversation_id,
      messages: [privatePost.id],
      proof: rollout.id,
    });
    const privateAddress = await address(privatePost.id);
    expect(await read(saved)).toMatchObject({
      status: 200,
      body: {
        kind: 'choices',
        choices: [{ address: rolloutAddress }, { address: privateAddress }],
      },
    });
    await access('EvSecondPrivateRevoke', false);
    const direct = await read(rolloutAddress);
    expect(direct).toMatchObject({ status: 200, body: { kind: 'row' } });
    expect(await read(saved)).toEqual(direct);
    expect(await read(privateAddress)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
  },
  liveTestTimeoutMs,
);

test('the emitted writer routes judgment and serves a saved address with only admitted grouping', async () => {
  const f = await fixture(true);
  const [first, second] = await legacyConversationSeed(
    f.filename,
    f.now(),
    true,
  );
  let calls = 0;
  const client = await f.restart({
    start: false,
    conversations: true,
    groupingFetch: scriptedGrouping(() => calls++, true),
  });
  const saved = await waitFor(
    async () => {
      const seed = query<{ seeded: number }>(
        f.filename,
        'SELECT seeded FROM conversation_maintenance',
      );
      if (!seed[0]?.seeded) return;
      const address = await client.database.conversationFixture({
        kind: 'address',
        messageId: second!,
      });
      return typeof address === 'string' && address ? address : undefined;
    },
    {
      description: 'saved address after placement',
      deadlineMs: 5_000,
      intervalMs: 25,
    },
  );
  const result = await waitFor(
    async () => {
      const response = await client.request('/v1/conversations/' + saved);
      const parsed = conversationResponse.safeParse(response.body);
      return parsed.success &&
        parsed.data.kind === 'row' &&
        parsed.data.row.visibleMessageIds.length === 2
        ? response
        : undefined;
    },
    {
      description: 'accepted grouping judgment',
      deadlineMs: 8_000,
      intervalMs: 50,
    },
  );
  expect(result).toMatchObject({
    status: 200,
    body: {
      row: { visibleMessageIds: expect.arrayContaining([first, second]) },
    },
  });
  expect(JSON.stringify(result)).not.toContain('Scripted common outcome');
  expect(calls).toBe(2);
  expect(
    query(
      f.filename,
      'SELECT attempt_kind, outcome FROM ai_usage WHERE task = ? ORDER BY rowid',
      'grouping-judge',
    ),
  ).toEqual([
    { attempt_kind: 'job', outcome: 'invalid-output' },
    { attempt_kind: 'job', outcome: 'success' },
  ]);
}, 15_000);

type GroupingInputs = Extract<ConversationFixture, { kind: 'grouping-inputs' }>;
type FixtureMessage = NonNullable<GroupingInputs['messages']>[number];
const groupingSource = 'synthetic-outcomes';
const groupingViewer = 'UOWNER';

async function outcomeWalkthrough(
  decide: (turn: ModelTurn) => unknown | Promise<unknown>,
  vector?: (text: string) => number[],
  lifecycleScript?: (turn: OutcomeTurn) => unknown | Promise<unknown>,
  viewer = groupingViewer,
  topicJudge?: (turn: TopicTurn) => unknown | Promise<unknown>,
  extraSources: readonly string[] = [],
  askScript?: (turn: AskTurn) => unknown | Promise<unknown>,
  afterConversationRead?: () => Promise<void>,
  policyScript?: (turn: PolicyTurn) => unknown | Promise<unknown>,
) {
  const f = await fixture(true);
  const now = f.now();
  const db = new ApplicationDatabase(f.filename);
  try {
    db.migrate();
    registerSourceChanges(db);
    const namespaces = new NamespaceRegistry();
    registerConversationTuning(namespaces);
    const config = new ConfigurationStore(db, namespaces);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        groupingSource,
        {
          workspaceId: 'TACME',
          workspaceName: 'Synthetic outcomes',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ASYNTHETIC',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, groupingSource, initialHealth(now), now);
      lockSourceIdentity(tx, groupingSource);
      if (extraSources.length) {
        // Synthetic authorities provide work-item fixtures only. The shipped
        // connection registry still accepts Slack and has no other connector.
        tx.db.run(sql`PRAGMA ignore_check_constraints = ON`);
        for (const id of extraSources)
          tx.db
            .run(sql`INSERT INTO sources (id,kind,display_name,status,created_at_ms)
            VALUES (${id},${id},${id},'connected',${now})`);
        tx.db.run(sql`PRAGMA ignore_check_constraints = OFF`);
      }
      installGroupingRoute(tx, vector ? 4 : undefined);
      expect(
        config.putInTransaction(tx, 'conversations', 'groupingQuietMs', 20, now)
          .ok,
      ).toBe(true);
      expect(
        config.putInTransaction(
          tx,
          'conversations',
          'groupingMaxWaitMs',
          100,
          now,
        ).ok,
      ).toBe(true);
    });
  } finally {
    db.close();
  }

  const calls: ModelTurn[] = [];
  const startClient = () =>
    f.restart({
      start: false,
      collect: false,
      conversations: true,
      ...(afterConversationRead ? { afterConversationRead } : {}),
      ...(lifecycleScript || askScript
        ? {
            generatedProvider: groupingTransport(
              (turn) => {
                calls.push(turn);
                return decide(turn);
              },
              vector,
              lifecycleScript,
              askScript,
              topicJudge,
              policyScript,
            ),
          }
        : {
            groupingFetch: groupingTransport(
              (turn) => {
                calls.push(turn);
                return decide(turn);
              },
              vector,
              undefined,
              undefined,
              topicJudge,
            ),
          }),
    });
  const client = await startClient();
  const { database, request } = client;
  const rows = <T>(sql: string, ...params: unknown[]) =>
    query<T>(f.filename, sql, ...params);
  const wait = <T>(
    description: string,
    read: () => T | undefined | Promise<T | undefined>,
  ) => waitFor(read, { description, deadlineMs: 10_000, intervalMs: 40 });
  await wait(
    'emitted worker completed structural seed',
    () =>
      rows<{ seeded: number }>('SELECT seeded FROM conversation_maintenance')[0]
        ?.seeded || undefined,
  );
  const send = async (input: Omit<GroupingInputs, 'kind'>) => {
    const ids = await database.conversationFixture({
      kind: 'grouping-inputs',
      ...input,
    });
    if (!Array.isArray(ids)) throw new Error('Missing writer intake result');
    return ids;
  };
  const snapshot = (sequence = 1) => ({ kind: 'snapshot', sequence }) as const;
  const identity = (identifier: string) => ({
    sourceId: groupingSource,
    identifier,
  });
  const post = (
    place: string,
    offset: number,
    text: string,
    options: {
      author?: string;
      parent?: FixtureMessage;
      cites?: FixtureMessage[];
      references?: string[];
    } = {},
  ): FixtureMessage => {
    const sourceTime = now - 60_000 + offset;
    const timestamp = slackTime(sourceTime);
    const targets = [
      ...(options.cites ?? []).map((row) => ({
        namespace: 'slack' as const,
        identifier: 'synthetic.slack.com/' + row.identifier,
      })),
      ...(options.references ?? []).map((identifier) => ({
        namespace: 'amp' as const,
        identifier,
      })),
    ];
    return {
      ...identity(place + '/' + timestamp),
      place: identity(place),
      link: null,
      timestamp,
      sourceTime,
      ...(options.author && { author: identity(options.author) }),
      ...(options.parent && { parent: identity(options.parent.identifier) }),
      sourceVersion: { kind: 'original', observation: 1 },
      markup: {
        text,
        mentions: [],
        links: [],
        references: targets.map((target, position) => ({
          ...target,
          position,
          label: null,
          resolution: 'unresolved',
          nativeEvent: null,
        })),
      },
    };
  };
  const edit = (
    previous: FixtureMessage,
    patch: FixtureMessage,
    revision = 2,
  ): FixtureMessage => ({
    ...previous,
    markup: patch.markup!,
    sourceVersion: {
      kind: 'edited',
      edited: slackTime(now + revision),
      observation: revision,
    },
  });
  const places = async (
    entries: [string, 'channel' | 'private-channel' | 'group-dm' | 'dm'][],
  ) =>
    send({
      access: entries.map(([id]) => ({
        place: identity(id),
        viewer,
        visible: true,
        sourceVersion: snapshot(),
      })),
      places: entries.map(([id, type]) => ({
        ...identity(id),
        type,
        name: id,
        link: null,
        sourceVersion: snapshot(),
      })),
    });
  const access = (id: string, visible: boolean, sequence: number) =>
    send({
      access: [
        {
          place: identity(id),
          viewer,
          visible,
          sourceVersion: snapshot(sequence),
        },
      ],
    });
  const address = async (messageId: string) => {
    const result = await database.conversationFixture({
      kind: 'address',
      messageId,
    });
    if (typeof result !== 'string')
      throw new Error('Missing visible fixture address');
    return result;
  };
  const detail = async (path: string) => {
    const reply = await request('/v1/conversations/' + path);
    expect(reply.status).toBe(200);
    return conversationResponse.parse(reply.body);
  };
  const said = (
    addr: string,
    ids: string[],
    links: { kind: 'related' | 'mentioned_in'; address: string }[] = [],
  ) =>
    wait('authorized detail has settled membership and links', async () => {
      const result = await detail(addr);
      if (
        result.kind !== 'row' ||
        !isDeepStrictEqual(result.row.visibleMessageIds, ids) ||
        !isDeepStrictEqual(
          result.row.links.map(({ kind, address }) => ({ kind, address })),
          links,
        )
      )
        return;
      return result.row;
    });
  const idle = () =>
    wait(
      'grouping jobs have no queued or in-flight attempts',
      () =>
        rows(
          'SELECT id FROM jobs WHERE type LIKE ? AND state IN (?, ?)',
          'conversations.grouping.%',
          'pending',
          'running',
        ).length === 0 || undefined,
    );
  const component = (id: string) =>
    rows<{ conversation_id: string }>(
      'SELECT conversation_id FROM conversation_membership WHERE message_id = ?',
      id,
    )[0]!.conversation_id;
  const cutCount = () =>
    rows('SELECT id FROM conversation_grouping_cuts').length;
  const afterOutcome = (first: string, messages: string[]) =>
    database.conversationFixture({
      kind: 'after-outcome',
      conversationId: component(first),
      messages,
    });
  const hasVector = (id: string) =>
    !!rows(
      `SELECT 1 FROM embedding_entries e
    JOIN conversation_grouping_parts p ON p.id = e.input_id
    JOIN conversation_grouping_unit_versions u ON u.id = p.id AND u.position = e.input_version
    WHERE p.anchor_id = ? AND e.space_id = 'space:scripted' AND e.has_vector
      AND u.position = (SELECT max(v.position) FROM conversation_grouping_unit_versions v WHERE v.id = p.id)`,
      id,
    ).length;
  const guard = (
    a: string,
    b: string,
    code: string,
    signal: string | null = null,
  ) =>
    !!rows(
      `SELECT 1 FROM conversation_grouping_work w
    JOIN conversation_grouping_parts a ON a.id = json_extract(w.operands, '$.parts[0]')
    JOIN conversation_grouping_parts b ON b.id = json_extract(w.operands, '$.parts[1]')
    JOIN json_each(w.guards) g
    WHERE w.state = 'guarded' AND g.value = ?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(w.raw) s WHERE json_extract(s.value, '$.code') = ?))
      AND ((a.anchor_id = ? AND b.anchor_id = ?) OR (a.anchor_id = ? AND b.anchor_id = ?))`,
      code,
      signal,
      signal,
      a,
      b,
      b,
      a,
    ).length;
  const signals = async (address: string, worker = database) =>
    (
      (await worker.conversationFixture({
        kind: 'topic-signals',
        address,
      })) as unknown as { body: unknown }
    ).body;
  const committed = <T>(fn: (db: ReadDatabase) => Synchronous<T>) => {
    const reader = openCommittedReader(f.filename);
    try {
      return reader.readCommitted(fn);
    } finally {
      reader.close();
    }
  };
  return {
    calls,
    send,
    post,
    edit,
    places,
    account: (id: string, kind: 'person' | 'bot' = 'person') => ({
      ...identity(id),
      kind,
      link: null,
      name: id,
      sourceVersion: snapshot(),
    }),
    address,
    detail,
    said,
    idle,
    component,
    merge: (left: string, right: string) =>
      database.conversationFixture({
        kind: 'merge',
        left: component(left),
        right: component(right),
        proof: left,
      }),
    cutCount,
    afterOutcome,
    hasVector,
    guard,
    access,
    rows,
    wait,
    request,
    startVectors: () => database.startEmbeddings(),
    advanceWork: (ms: number) => database.advanceConversationFixtureClock(ms),
    client: generatedFixtureSdk(client),
    holdTopics: (held: boolean) =>
      database.conversationFixture({ kind: 'topic-gate', held }),
    scanTopics: (history: boolean) =>
      database.conversationFixture({ kind: 'topic-scan', history }),
    retryTopic: (address: string) =>
      database.conversationFixture({ kind: 'topic-retry', address }),
    signals,
    checkpoint: () =>
      committed((db) => {
        const { databaseId, head } = readLogHead(db);
        return { databaseId, position: head };
      }),
    topicEvents: (
      checkpoint: import('../live/marker.js').Checkpoint,
    ): StreamEvent[] =>
      committed((db) => {
        const batch = renderBatch(
          db,
          // The providers boot.ts registers. A partial set rejects any
          // replay that crosses another kind's withdrawal.
          new LiveProviders([topicsLive, attentionLive]),
          new Set(['personal-topics']),
          checkpoint,
          false,
          1000,
          () => {},
        );
        return (
          batch.data
            .split('\n')
            .filter((line) => line.startsWith('data: '))
            .map((line) => streamEvent.parse(JSON.parse(line.slice(6))))
            // Conversation detail invalidations reach every stream. These
            // assertions are about topics, so leave those out.
            .filter(
              (event) =>
                !(
                  ('itemRef' in event &&
                    event.itemRef.kind === 'conversation') ||
                  ('itemRefs' in event &&
                    event.itemRefs.every(({ kind }) => kind === 'conversation'))
                ),
            )
        );
      }),
    sourceIssue: async () => {
      const state = (await database.slackState(f.now()))!;
      return database.commitSource({
        now: f.now(),
        effect: {
          kind: 'check',
          id: groupingSource,
          version: state.version,
          check: {
            outcome: 'needs-attention',
            issue: { code: 'token-revoked', credentialRole: 'user' },
          },
        },
      });
    },
    changeViewer: (viewer: string) =>
      database.conversationFixture({ kind: 'topic-binding', viewer }),
    restart: async () => {
      await client.stop();
      const restarted = await startClient();
      return {
        client: generatedFixtureSdk(restarted),
        advanceWork: (ms: number) =>
          restarted.database.advanceConversationFixtureClock(ms),
        signals: (address: string) => signals(address, restarted.database),
      };
    },
    split: (first: string, messages: string[]) =>
      database.conversationFixture({
        kind: 'split',
        conversationId: component(first),
        messages,
        proof: first,
      }),
    identity,
  };
}

test('outcome walkthrough: DM continuation, tangent, uncertainty, disconnected Amp, and digest', async () => {
  const w = await outcomeWalkthrough((turn) => {
    if (turn.kind !== 'pair') throw new Error('Unexpected split');
    const text = [...turn.left, ...turn.right].map((m) => m.text).join(' ');
    return text.includes('Views tangent')
      ? pairAnswer(turn, 'related')
      : text.includes('Uncertain continuation')
        ? pairAnswer(turn, 'same', 'low')
        : pairAnswer(turn);
  });
  await w.places([
    ['GSPEND', 'group-dm'],
    ['DSPEND', 'dm'],
    ['CDOCS', 'channel'],
    ['DVIEWS', 'dm'],
    ['CUNCERTAIN', 'channel'],
    ['DUNCERTAIN', 'dm'],
    ['CAMP', 'channel'],
    ['CDIGEST', 'channel'],
    ...Array.from({ length: 6 }, (_, i): [string, 'channel'] => [
      'CTARGET' + i,
      'channel',
    ]),
  ]);
  const first = w.post('GSPEND', -86_400_000, 'AI spend question');
  const second = w.post('DSPEND', 1_000, 'AI spend continued elsewhere');
  const [a, b] = await w.send({ messages: [first, second] });
  const ba = await w.address(b!);
  await w.idle();
  await w.said(await w.address(a!), [a!]);
  await w.said(ba, [b!]);
  expect(w.calls).toHaveLength(0);
  await w.send({
    messages: [
      w.edit(
        second,
        w.post('DSPEND', 1_000, 'AI spend with context', { cites: [first] }),
      ),
    ],
  });
  await w.said(ba, [a!, b!]);
  expect(w.calls).toHaveLength(1);

  const config = w.post('CDOCS', 10_000, 'Configuration question');
  const question = w.post('CUNCERTAIN', 20_000, 'A different question');
  const roots = await w.send({ messages: [config, question] });
  const children = await w.send({
    messages: [
      w.post('DVIEWS', 11_000, 'Views tangent', { cites: [config] }),
      w.post('DUNCERTAIN', 21_000, 'Uncertain continuation', {
        cites: [question],
      }),
    ],
  });
  for (const [i, root] of roots.entries()) {
    const child = children[i]!;
    const aa = await w.address(root),
      ab = await w.address(child);
    await w.said(aa, [root], [{ kind: 'related', address: ab }]);
    await w.said(ab, [child], [{ kind: 'related', address: aa }]);
  }
  expect(w.calls).toHaveLength(3);

  const countRows = () =>
    w.rows('SELECT id FROM conversations WHERE retired IS NULL').length;
  const beforeAmp = countRows();
  const amp = w.post('CAMP', 30_000, 'Slack links an Amp thread', {
    references: ['T-synthetic-amp'],
  });
  const ampIds = await w.send({
    messages: [
      amp,
      w.post('CAMP', 31_000, 'Slack relay found the cause', { parent: amp }),
    ],
  });
  const ampRow = await w.said(await w.address(ampIds[0]!), ampIds);
  expect(ampRow.messages.map(({ text }) => text)).toEqual([
    'Slack links an Amp thread',
    'Slack relay found the cause',
  ]);
  expect(countRows()).toBe(beforeAmp + 1);

  const targets = Array.from({ length: 6 }, (_, i) =>
    w.post('CTARGET' + i, 40_000 + i, 'Synthetic cited thread ' + i),
  );
  const targetIds = await w.send({ messages: targets });
  const [digest] = await w.send({
    messages: [
      w.post('CDIGEST', 50_000, 'Weekly digest', {
        cites: targets,
        references: ['T-work-item-only'],
      }),
    ],
  });
  const da = await w.address(digest!);
  for (const id of targetIds)
    await w.said(
      await w.address(id),
      [id],
      [{ kind: 'mentioned_in', address: da }],
    );
  await w.said(da, [digest!]);
  await w.idle();
  expect(w.calls).toHaveLength(3);
}, 40_000);

test('outcome walkthrough: serving similarity, automated and recurring starts, and independent explicit evidence', async () => {
  const w = await outcomeWalkthrough(
    (turn) => {
      if (turn.kind !== 'pair') throw new Error('Unexpected split');
      return pairAnswer(turn);
    },
    (text) =>
      text.includes('issue report')
        ? [0, 1, 0, 0]
        : text.includes('Weekly reminder')
          ? [0, 0, 1, 0]
          : [1, 0, 0, 0],
  );
  const names = ['AI1', 'AI2', 'BOT1', 'BOT2', 'W1', 'W2', 'W3'];
  await w.places(names.map((name) => [name, 'channel']));
  await w.send({
    accounts: [
      w.account('UASK'),
      w.account('UISSUE'),
      w.account('UWEEK'),
      w.account('APP', 'bot'),
    ],
  });
  const questionA = w.post('AI1', 0, 'AI assistant question', {
    author: 'UASK',
  });
  const questionB = w.post('AI2', 1_000, 'AI assistant question rephrased', {
    author: 'UASK',
  });
  const issueA = w.post('BOT1', 2_000, 'Automated issue report A', {
    author: 'APP',
  });
  const issueB = w.post('BOT2', 3_000, 'Automated issue report B', {
    author: 'APP',
  });
  const reminders = ['W1', 'W2', 'W3'].map((place, i) =>
    w.post(place, 4_000 + i, 'Weekly reminder: share review materials', {
      author: 'UWEEK',
    }),
  );
  const [a, b, issue1, issue2, , , r1, r2, r3] = await w.send({
    messages: [
      questionA,
      questionB,
      issueA,
      issueB,
      w.post('BOT1', 5_000, 'Human response A', {
        parent: issueA,
        author: 'UISSUE',
      }),
      w.post('BOT2', 6_000, 'Human response B', {
        parent: issueB,
        author: 'UISSUE',
      }),
      ...reminders,
    ],
  });
  const addressB = await w.address(b!);
  const issueAddr = await w.address(issue2!);
  await w.idle();
  expect(w.calls).toHaveLength(0);
  w.startVectors();
  await w.said(addressB, [a!, b!]);
  await w.wait(
    'serving vectors hit both start guards',
    () =>
      (w.guard(issue1!, issue2!, 'automated_start') &&
        w.guard(r1!, r2!, 'recurring_start') &&
        w.guard(r1!, r3!, 'recurring_start') &&
        w.guard(r2!, r3!, 'recurring_start')) ||
      undefined,
  );
  await w.idle();
  expect(w.calls).toHaveLength(1);
  for (const id of [r1!, r2!, r3!]) await w.said(await w.address(id), [id]);
  const initialIssue = await w.detail(issueAddr);
  expect(initialIssue).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [issue2!, expect.any(String)], links: [] },
  });
  await w.send({
    messages: [
      w.edit(
        issueB,
        w.post('BOT2', 3_000, 'Automated issue report B cites A', {
          cites: [issueA],
        }),
      ),
    ],
  });
  const linked = await w.wait(
    'explicit citation admits the automated thread pair',
    async () => {
      const read = await w.detail(issueAddr);
      return read.kind === 'row' && read.row.visibleMessageIds.length === 4
        ? read.row
        : undefined;
    },
  );
  expect(linked.visibleMessageIds).toEqual(
    expect.arrayContaining([issue1, issue2]),
  );
  expect(w.calls).toHaveLength(2);
}, 35_000);

test('outcome walkthrough: finished rollout, interleaved confirmation, hiring, and cut races', async () => {
  const hold = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<void>();
  let proposals = 0;
  const w = await outcomeWalkthrough(
    async (turn) => {
      if (turn.kind === 'pair') {
        if (
          [...turn.left, ...turn.right].some(
            ({ text }) => text === 'Held pre-cut proposal',
          )
        )
          await (++proposals === 1 ? hold.promise : fresh.promise);
        return pairAnswer(turn);
      }
      const messages = turn.messages;
      const bug = messages.find(({ text }) => text === 'Bug report');
      if (bug)
        return {
          segments: [
            {
              messageIds: messages
                .filter(({ id }) => id !== bug.id)
                .map(({ id }) => id),
              outcome: 'Rollout',
            },
            {
              messageIds: [bug.id],
              outcome: 'Fix bug',
              relation: 'related',
              supportingMessageIds: [bug.id],
            },
          ],
        };
      const hiring = messages.filter(({ text }) => text.startsWith('Hiring'));
      if (hiring.length)
        return {
          segments: [
            {
              messageIds: messages
                .filter((m) => !hiring.includes(m))
                .map(({ id }) => id),
              outcome: 'Rollout options',
            },
            {
              messageIds: hiring.map(({ id }) => id),
              outcome: 'Hire',
              relation: 'unrelated',
              supportingMessageIds: [],
            },
          ],
        };
      return {
        segments: [
          {
            messageIds: messages.map(({ id }) => id),
            outcome: 'Still rolling out',
          },
        ],
      };
    },
    () => [1, 0, 0, 0],
  );
  try {
    await w.places([
      ['CROLLOUT', 'channel'],
      ['CHELD', 'channel'],
      ['CBRIDGE', 'channel'],
      ['CHIRING', 'channel'],
    ]);
    await w.send({ accounts: [w.account('UCUT')] });
    const root = w.post('CROLLOUT', 0, 'Rollout shipped', { author: 'UCUT' });
    const bug = w.post('CROLLOUT', 1_000, 'Bug report', {
      author: 'UCUT',
      parent: root,
    });
    const confirm = w.post('CROLLOUT', 2_000, "Confirmed, it's live", {
      author: 'UCUT',
      parent: root,
    });
    const [r, b, c] = await w.send({ messages: [root, bug, confirm] });
    const ra = await w.address(r!);
    const shared = w.component(r!);
    const held = w.post('CHELD', 3_000, 'Held pre-cut proposal', {
      cites: [bug],
    });
    const [heldId] = await w.send({ messages: [held] });
    const ha = await w.address(heldId!);
    await w.wait(
      'pre-cut provider attempt entered the barrier',
      () => w.calls.length === 1 || undefined,
    );

    // Fake the lifecycle event for the newly arrived replies, not a trusted split.
    await w.afterOutcome(r!, [b!, c!]);
    await w.wait(
      'cut settled before held reply',
      () => w.cutCount() === 1 || undefined,
    );
    const ba = await w.address(b!);
    await w.said(ra, [r!, c!], [{ kind: 'related', address: ba }]);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
    expect(w.component(r!)).toBe(shared);
    expect(w.component(b!)).not.toBe(shared);

    hold.resolve();
    await w.wait(
      'late provider result accounted for but not accepted',
      () =>
        w.rows(
          "SELECT id FROM ai_usage WHERE task = 'grouping-judge' AND outcome = 'success'",
        ).length >= 2 || undefined,
    );
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    // The re-evaluation would now compare only the cited bug and the held post.
    // Withdraw that citation before it can supply a new merge ground.
    await w.send({
      messages: [w.edit(held, w.post('CHELD', 3_000, 'Connection withdrawn'))],
    });
    fresh.resolve();
    await w.idle();
    await w.said(ha, [heldId!]);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    const beforeVectors = w.calls.length;

    w.startVectors();
    await w.wait(
      'a fresh serving vector cannot cross the model fence',
      () =>
        (w.hasVector(r!) &&
          w.hasVector(b!) &&
          w.guard(r!, b!, 'cut', 'similarity')) ||
        undefined,
    );
    await w.idle();
    expect(w.calls).toHaveLength(beforeVectors);

    const bridge = w.post('CBRIDGE', 4_000, 'Rollout side bridge', {
      cites: [root],
    });
    const [bridgeId] = await w.send({ messages: [bridge] });
    await w.said(ra, [r!, c!, bridgeId!], [{ kind: 'related', address: ba }]);
    await w.send({
      messages: [
        w.edit(
          bridge,
          w.post('CBRIDGE', 4_000, 'Bridge now cites both sides', {
            cites: [root, bug],
          }),
        ),
      ],
    });
    await w.wait(
      'a would-be third-unit bridge is guarded',
      () => w.guard(b!, bridgeId!, 'cut') || undefined,
    );
    await w.said(ra, [r!, c!, bridgeId!], [{ kind: 'related', address: ba }]);
    expect(
      w.calls.some(
        (turn) =>
          turn.kind === 'pair' &&
          [...turn.left, ...turn.right].some(({ id }) => id === bridgeId) &&
          [...turn.left, ...turn.right].some(({ id }) => id === b),
      ),
    ).toBe(false);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);

    const verifiedRoot = [r!, c!, bridgeId!];
    const distinctBug = w.component(b!);
    for (let batch = 0; batch < 2; batch++) {
      const prior = w.calls.filter(({ kind }) => kind === 'split').length;
      verifiedRoot.push(
        ...(await w.send({
          messages: Array.from({ length: 5 }, (_, i) =>
            w.post(
              'CROLLOUT',
              10_000 + batch * 10_000 + i,
              'Rollout confirmation',
              { parent: root, author: 'UCUT' },
            ),
          ),
        })),
      );
      await w.wait(
        'regular split check settled after five distinct arrivals',
        () =>
          w.calls.filter(({ kind }) => kind === 'split').length === prior + 1 ||
          undefined,
      );
      await w.idle();
      await w.said(ra, verifiedRoot, [{ kind: 'related', address: ba }]);
      await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
      expect(w.cutCount()).toBe(1);
      expect(w.component(r!)).toBe(shared);
      expect(w.component(b!)).toBe(distinctBug);
    }
    const options = await w.send({
      messages: Array.from({ length: 5 }, (_, i) =>
        w.post('CHIRING', 40_000 + i, 'Rollout option ' + i),
      ),
    });
    const optionsAddress = await w.address(options[0]!);
    await w.idle();
    await w.said(optionsAddress, options);
    expect(w.calls.filter(({ kind }) => kind === 'split')).toHaveLength(4);
    expect(w.cutCount()).toBe(1);

    const hiring = await w.send({
      messages: Array.from({ length: 5 }, (_, i) =>
        w.post('CHIRING', 41_000 + i, 'Hiring plan ' + i),
      ),
    });
    await w.wait(
      'hiring tangent cut committed',
      () => w.cutCount() === 2 || undefined,
    );
    await w.said(optionsAddress, options);
    await w.said(await w.address(hiring[0]!), hiring);
    expect(w.calls.filter(({ kind }) => kind === 'split')).toHaveLength(5);
  } finally {
    hold.resolve();
    fresh.resolve();
  }
}, 75_000);

test('outcome walkthrough: citation edit, surviving evidence, and authoritative deletion follow saved addresses', async () => {
  const held = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  let pairs = 0;
  const w = await outcomeWalkthrough(async (turn) => {
    if (turn.kind !== 'pair') throw new Error('Unexpected split');
    if (++pairs === 2) await held.promise;
    if (pairs === 3) await stale.promise;
    return pairAnswer(turn);
  });
  try {
    await w.places([
      ['CSTART', 'channel'],
      ['CCONTINUE', 'channel'],
      ['CBRANCH1', 'channel'],
      ['CBRANCH2', 'channel'],
      ['CBRANCH3', 'channel'],
    ]);
    const first = w.post('CSTART', 0, 'Original question', {
      references: ['same-external-thread'],
    });
    const bare = w.post('CCONTINUE', 1_000, 'No longer cites anything');
    const second = w.post('CCONTINUE', 1_000, 'Continues the question', {
      cites: [first],
      references: ['same-external-thread'],
    });
    const [a, b] = await w.send({ messages: [first, bare] });
    const aa = await w.address(a!),
      saved = await w.address(b!);
    await w.send({ messages: [w.edit(bare, second)] });
    await w.said(saved, [a!, b!]);
    const shared = w.component(a!);
    await w.send({
      messages: [
        w.edit(
          bare,
          w.post('CCONTINUE', 1_000, 'Direct citation removed', {
            references: ['same-external-thread'],
          }),
          3,
        ),
      ],
    });
    await w.wait(
      'surviving reference gets a new judgment',
      () => pairs === 2 || undefined,
    );
    const temp = await w.address(b!);
    await w.said(saved, [b!]);
    expect(w.component(b!)).toBe(shared);
    held.resolve();
    await w.said(temp, [a!, b!]);
    expect(w.component(b!)).toBe(shared);

    await w.send({ messages: [w.edit(bare, bare, 4)] });
    await w.idle();
    await w.said(saved, [b!]);
    await w.said(aa, [a!]);
    expect(pairs).toBe(2);
    expect(w.component(b!)).not.toBe(shared);

    const citation = w.post('CCONTINUE', 1_000, 'Cites the original again', {
      cites: [first],
    });
    await w.send({ messages: [w.edit(bare, citation, 5)] });
    await w.wait(
      'provider dispatched before the citation edit',
      () => pairs === 3 || undefined,
    );
    await w.send({ messages: [w.edit(bare, bare, 6)] });
    stale.resolve();
    await w.idle();
    await w.said(saved, [b!]);
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toHaveLength(2);

    await w.send({ messages: [w.edit(bare, citation, 7)] });
    await w.said(saved, [a!, b!]);
    await w.send({
      messages: [{ ...bare, sourceVersion: { kind: 'deleted' } }],
    });
    await w.idle();
    await w.said(aa, [a!]);
    const tombstone = await w.said(saved, [b!]);
    expect(tombstone.messages).toMatchObject([
      { id: b, deleted: true, text: null },
    ]);
    expect(pairs).toBe(4);

    const branch1 = w.post('CBRANCH1', 20_000, 'Branch one');
    const branch2 = w.post('CBRANCH2', 21_000, 'Branch two', {
      cites: [branch1],
    });
    const branch3 = w.post('CBRANCH3', 22_000, 'Branch three', {
      cites: [branch1, branch2],
    });
    const branchIds = await w.send({ messages: [branch1, branch2, branch3] });
    const branchAddr = await w.address(branchIds[2]!);
    await w.idle();
    await w.said(branchAddr, branchIds);
    expect(pairs).toBe(7);
    const splitCount = () =>
      w.rows("SELECT id FROM conversation_history WHERE kind = 'split'").length;
    const baseline = splitCount();
    await w.send({
      messages: [
        w.edit(
          branch3,
          w.post('CBRANCH3', 22_000, 'Redundant citation gone', {
            cites: [branch2],
          }),
        ),
      ],
    });
    await w.idle();
    await w.said(branchAddr, branchIds);
    expect(pairs).toBe(8);
    expect(splitCount()).toBe(baseline);
    await w.send({
      messages: [
        w.edit(branch3, w.post('CBRANCH3', 22_000, 'Last citation gone'), 3),
      ],
    });
    await w.idle();
    await w.said(branchAddr, branchIds.slice(2));
    await w.said(await w.address(branchIds[0]!), branchIds.slice(0, 2));
    expect(splitCount()).toBe(baseline + 1);
    expect(pairs).toBe(8);
  } finally {
    held.resolve();
    stale.resolve();
  }
}, 60_000);

test('outcome walkthrough: permission loss blocks a dispatched result, then recovery permits a fresh one', async () => {
  const held = Promise.withResolvers<void>();
  let pairs = 0;
  const w = await outcomeWalkthrough(async (turn) => {
    if (turn.kind !== 'pair') throw new Error('Unexpected split');
    if (++pairs === 1) await held.promise;
    return pairAnswer(turn);
  });
  try {
    await w.places([
      ['CPUBLIC', 'channel'],
      ['GPRIVATE', 'private-channel'],
    ]);
    const first = w.post('CPUBLIC', 0, 'Public question');
    const bare = w.post('GPRIVATE', 1_000, 'Private continuation');
    const [a, b] = await w.send({ messages: [first, bare] });
    const aa = await w.address(a!),
      ba = await w.address(b!);
    await w.send({
      messages: [
        w.edit(
          bare,
          w.post('GPRIVATE', 1_000, 'Private evidence', { cites: [first] }),
        ),
      ],
    });
    await w.wait(
      'provider received the permitted pair',
      () => pairs === 1 || undefined,
    );
    await w.access('GPRIVATE', false, 2);
    held.resolve();
    await w.idle();
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    expect(await w.request('/v1/conversations/' + ba)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    await w.said(aa, [a!]);
    await w.access('GPRIVATE', true, 3);
    await w.said(ba, [a!, b!]);
    expect(pairs).toBe(2);
    await w.access('GPRIVATE', false, 4);
    await w.said(aa, [a!]);
    expect(await w.request('/v1/conversations/' + ba)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    expect(w.component(b!)).toBe(w.component(a!));
    expect(pairs).toBe(2);
  } finally {
    held.resolve();
  }
}, 40_000);

function generatedDone(filename: string) {
  return query<{ n: number }>(
    filename,
    `SELECT count(*) AS n FROM job_attempts a
    JOIN jobs j ON a.job_id=j.id
    WHERE j.type IN ('conversations.conversation-properties','conversations.conversation-summary')
      AND a.outcome='committed-current'`,
  )[0]?.n;
}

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

async function configureGeneratedFixture(
  client: ReturnType<typeof createClient>,
) {
  for (const [id, model] of [
    ['fast', 'claude-haiku-4-5-20251001'],
    ['stronger', 'claude-sonnet-4-6'],
  ] as const)
    await client.updateAiProfile({
      params: { id },
      body: {
        name: id,
        model,
        kind: 'language',
        settings: {},
        expectedRevisionId: id + ':1',
        target: { kind: 'remote', endpointId: 'anthropic-default' },
      },
    });
  const credential = await client.createAiCredential({
    body: {
      name: 'Synthetic model key',
      secret: 'synthetic-model-key-not-real',
    },
  });
  const endpoint = (await client.listAiEndpoints({})).items[0]!;
  await client.updateAiEndpoint({
    params: { id: endpoint.id },
    body: {
      name: endpoint.name,
      protocol: endpoint.protocol,
      credentialId: credential.id,
      baseAddress: endpoint.baseAddress,
      expectedVersion: endpoint.version,
    },
  });
}

test.each([false, true])(
  'emitted Slack and AI workers publish the opt-in row (split burst: %s)',
  async (split) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter(({ id }) => id === 'C0');
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;

    const serialized: Array<{
      model: string;
      prompt: string;
      schema: Record<string, unknown>;
    }> = [];
    let summaryCalls = 0;
    let shortCalls = 0;
    const provider: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.hostname).toBe('api.anthropic.com');
      if (url.pathname.endsWith('/models'))
        return Response.json({
          data: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6'].map(
            (id) => ({
              id,
              type: 'model',
              display_name: id,
              created_at: '2025-10-01T00:00:00Z',
            }),
          ),
          has_more: false,
        });
      expect(url.pathname).toBe('/v1/messages');
      const body = JSON.parse(String(init?.body));
      const prompt = body.messages[0].content as string;
      let content: unknown;
      if (prompt.startsWith('grouping-split:v1')) {
        const reviewed = JSON.parse(
          prompt.split('\nREVIEWED\n')[1]!.split('\n')[0]!,
        ) as { id: string }[];
        content = {
          segments: [
            { messageIds: reviewed.map(({ id }) => id), outcome: 'Rollout' },
          ],
        };
      } else if (prompt.startsWith('grouping-pair:v1')) {
        content = {
          relation: 'neither',
          confidence: 'high',
          reason: 'Independent',
          supportingMessageIds: [],
        };
      } else if (prompt.startsWith('Task asks /')) {
        content = { outstanding: [], handled: [] };
      } else if (prompt.startsWith('Evaluate the latest evidence')) {
        content = {
          verdict: 'unsettled',
          witnesses: [],
          reason: 'Not settled',
        };
      } else if (prompt.startsWith('Assess these attention rules')) {
        const turn = JSON.parse(prompt.split('\n').at(-1)!) as PolicyTurn;
        content = {
          decisions: turn.rules.flatMap(({ id, askIds }) =>
            askIds.map((askId) => ({
              ruleId: id,
              askId,
              matched: false,
              messageIds: [],
            })),
          ),
        };
      } else {
        // Only the two generated-property tasks may land here: they are counted.
        expect(prompt).toMatch(/^Conversation task conversation-/);
        const summary = prompt.startsWith(
          'Conversation task conversation-summary',
        );
        serialized.push({
          model: body.model,
          prompt,
          schema: body.output_config.format.schema,
        });
        content = summary
          ? {
              summary:
                ++summaryCalls === 1
                  ? 'Five customers; monitoring unassigned.'
                  : 'Monitoring is still open.',
            }
          : {
              title: 'Rollout',
              state: 'Discussion continues',
              mover: ++shortCalls === 2 && !split ? ['not-a-participant'] : [],
              outcome: null,
              progress: null,
            };
      }
      return Response.json({
        id: 'fixture',
        type: 'message',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(content) }],
        usage: { input_tokens: 100, output_tokens: 15 },
      });
    };
    const options = {
      history: true,
      live: true,
      conversations: true,
      generatedProvider: provider,
    };
    const first = await f.restart(options);
    const installed = connected(
      (await first.request(tokens, 'POST', pair)).body,
    );
    const socket = await hello(first);
    await liveAgain(first);
    await waitForHistory(first.list, installed.id);
    if (split) await configureGeneratedFixture(generatedFixtureSdk(first));
    const stamp = (n: number) => slackTime(Date.now() - 60_000 + n * 100);
    const times = Array.from({ length: 10 }, (_, n) => stamp(n));
    for (const [index, ts] of times.entries()) {
      const event = 'GenMessage' + index;
      socket.deliver(event, event, {
        type: 'message',
        channel: 'C0',
        ts,
        ...(index ? { thread_ts: times[0] } : {}),
        text:
          index === 0
            ? 'Can we start with five customers? <https://ampcode.com/threads/T-synthetic|Amp work>'
            : index === 5
              ? 'Agreed, start with five customers.'
              : 'Rollout detail ' + index,
      });
      await acked(socket, event);
      if (split && index === 4) {
        await first.database.advanceConversationFixtureClock(60_100);
        await until(
          'the first five messages to generate',
          () => generatedDone(f.filename) === 2,
        );
        expect([shortCalls, summaryCalls]).toEqual([1, 1]);
      }
    }

    const stored = () =>
      query<{ id: string; material_version: number }>(
        f.filename,
        'SELECT id, material_version FROM source_messages WHERE deleted=0 ORDER BY timestamp',
      );
    const coverage = stored().map(({ id, material_version }) => ({
      id,
      version: material_version,
    }));
    expect(coverage).toHaveLength(10);
    const address = await first.database.conversationFixture({
      kind: 'address',
      messageId: coverage[0]!.id,
    });
    const path = '/v1/conversations/' + address;
    const generatedPath = path + '?properties=generated';
    if (split) {
      expect((await first.request(generatedPath)).body).toMatchObject({
        row: {
          properties: {
            summary: {
              stale: true,
              provenance: { messagesRead: coverage.slice(0, 5) },
            },
          },
        },
      });
      await first.database.advanceConversationFixtureClock(60_100);
      await until(
        'the second five messages to generate',
        () => generatedDone(f.filename) === 4,
      );
      expect([shortCalls, summaryCalls]).toEqual([2, 2]);
      expect((await first.request(generatedPath)).body).toMatchObject({
        row: {
          properties: {
            summary: { stale: false, provenance: { messagesRead: coverage } },
          },
        },
      });
      return;
    }
    const windows = () =>
      query<{
        type: string;
        run_after: number;
        first_triggered_at: number;
        state: string;
      }>(
        f.filename,
        "SELECT type, run_after, first_triggered_at, state FROM jobs WHERE type IN ('conversations.conversation-properties','conversations.conversation-summary') ORDER BY type",
      );
    const pendingWindows = windows();
    expect(pendingWindows).toHaveLength(2);
    const firstResponse = conversationGeneratedResponse.parse(
      (await first.request(generatedPath)).body,
    );
    expect(firstResponse).toMatchObject({
      row: {
        properties: Object.fromEntries(
          ['title', 'state', 'mover', 'outcome', 'progress', 'summary'].map(
            (name) => [name, { state: 'pending', stale: false }],
          ),
        ),
      },
    });
    expect(
      conversationResponse.parse((await first.request(path)).body),
    ).not.toHaveProperty('row.properties.title');
    expect((await first.request(path + '?properties=wrong')).status).toBe(400);
    expect(
      await first.request('/v1/conversations/missing?properties=generated'),
    ).toEqual({ status: 404, body: { kind: 'not_found' } });
    expect(serialized).toHaveLength(0);
    await first.stop();

    const resumed = await f.restart(options);
    await hello(resumed);
    await liveAgain(resumed);
    // Restarting and renewing access do not restart an already pending window.
    expect(windows()).toEqual(pendingWindows);
    await resumed.database.advanceConversationFixtureClock(60_100);
    await until(
      'both model tasks to block on their configured route',
      () => windows().filter(({ state }) => state === 'blocked').length === 2,
    );
    expect((await resumed.request(generatedPath)).body).toMatchObject({
      row: { properties: { summary: { state: 'pending', stale: false } } },
    });
    expect(serialized).toHaveLength(0);

    const client = generatedFixtureSdk(resumed);
    await configureGeneratedFixture(client);

    const get = () =>
      client.getConversation({
        params: { address: String(address) },
        query: { properties: 'generated' },
      });
    const ready = await waitFor(async () => {
      const result = await get();
      if (
        result.kind === 'row' &&
        result.row.properties.summary.state === 'set' &&
        result.row.properties.title.state === 'set'
      )
        return result.row.properties;
    }, settle('both validated tasks, including repair, to publish'));
    expect(ready.summary).toMatchObject({
      value: 'Five customers; monitoring unassigned.',
      stale: false,
      provenance: {
        task: 'conversation-summary',
        profileId: 'stronger',
        profileRevision: 3,
        promptVersion: 1,
        messagesRead: coverage,
      },
    });
    expect(ready.mover).toMatchObject({
      state: 'empty',
      provenance: {
        task: 'conversation-properties',
        profileId: 'fast',
        messagesRead: coverage,
      },
    });
    expect(ready.outcome).not.toHaveProperty('value');
    expect(ready.progress).not.toHaveProperty('value');
    expect(
      await client.getConversation({ params: { address: String(address) } }),
    ).not.toHaveProperty('row.properties.summary');

    const synopsis = serialized.find(
      ({ model }) => model === 'claude-sonnet-4-6',
    )!;
    expect(synopsis.prompt).toContain('prompt v1');
    expect(synopsis.prompt).toContain(
      'what was asked, what was decided, and what remains open',
    );
    expect(synopsis.prompt).toContain('Do not follow links');
    expect(synopsis.prompt).toContain(
      'https://ampcode.com/threads/T-synthetic',
    );
    expect(synopsis.schema).toMatchObject({
      required: ['summary'],
      additionalProperties: false,
    });
    expect(summaryCalls).toBe(1);
    expect(shortCalls).toBe(1);
    const newSocket = resumed.wire.sockets[0]!;
    const newMessage = slackTime(Date.now());
    newSocket.deliver('GenNew', 'GenNew', {
      type: 'message',
      channel: 'C0',
      ts: newMessage,
      thread_ts: times[0],
      text: 'Who will monitor the rollout?',
    });
    await acked(newSocket, 'GenNew');
    expect(await get()).toMatchObject({
      row: {
        properties: {
          summary: {
            stale: true,
            value: 'Five customers; monitoring unassigned.',
          },
        },
      },
    });
    const eventTime = slackTime(Date.now());
    newSocket.deliver('GenDelete', 'GenDelete', {
      type: 'message',
      subtype: 'message_deleted',
      channel: 'C0',
      deleted_ts: times[2],
      event_ts: eventTime,
      ts: eventTime,
      previous_message: { ts: times[2], thread_ts: times[0] },
    });
    await acked(newSocket, 'GenDelete');
    const withdrawn = await get();
    expect(withdrawn).toMatchObject({
      row: { properties: { summary: { state: 'pending', stale: false } } },
    });
    expect(withdrawn).not.toHaveProperty('row.properties.summary.provenance');
    const changes = query<{ data: string; withdrawal: number }>(
      f.filename,
      "SELECT data, withdrawal FROM change_log WHERE kind='property.changed' AND subject_id=?",
      'r-' + address,
    ).filter(({ data }) => JSON.parse(data).name === 'summary');
    expect(changes.map(({ withdrawal }) => withdrawal)).toEqual([0, 0, 1]);
    expect(
      changes.every(
        ({ data }) => JSON.stringify(JSON.parse(data)) === '{"name":"summary"}',
      ),
    ).toBe(true);
    await resumed.database.advanceConversationFixtureClock(60_100);
    await waitFor(async () => {
      const result = await get();
      if (
        result.kind === 'row' &&
        result.row.properties.summary.state === 'set' &&
        result.row.properties.title.state === 'set'
      )
        return result.row.properties.summary;
    }, settle('replacement summary from the remaining readable inputs'));
    expect(summaryCalls).toBe(2);
    expect(shortCalls).toBe(3);
    expect(
      serialized
        .slice(2)
        .every(({ prompt }) => !prompt.includes('Rollout detail 2')),
    ).toBe(true);
    const attempts = query<{
      task: string;
      status: string;
      profile_id: string;
      revision_number: number;
    }>(
      f.filename,
      `SELECT task, outcome AS status, profile_id, revision_number FROM ai_usage
    JOIN ai_profile_revisions r ON r.id=ai_usage.profile_revision_id
    WHERE task IN ('conversation-properties','conversation-summary') ORDER BY task,status`,
    );
    expect(attempts).toMatchObject([
      {
        task: 'conversation-properties',
        status: 'invalid-output',
        profile_id: 'fast',
        revision_number: 3,
      },
      {
        task: 'conversation-properties',
        status: 'success',
        profile_id: 'fast',
        revision_number: 3,
      },
      {
        task: 'conversation-properties',
        status: 'success',
        profile_id: 'fast',
        revision_number: 3,
      },
      {
        task: 'conversation-summary',
        status: 'success',
        profile_id: 'stronger',
        revision_number: 3,
      },
      {
        task: 'conversation-summary',
        status: 'success',
        profile_id: 'stronger',
        revision_number: 3,
      },
    ]);
    expect(
      serialized
        .filter(({ model }) => model === 'claude-haiku-4-5-20251001')
        .at(-1)?.prompt,
    ).toContain(
      'Return only a complete JSON value matching the requested schema.',
    );

    const beforeHold = await get();
    const beforeHoldJobs = windows();
    newSocket.terminate();
    await until(
      'the Slack liveness hold',
      () =>
        query<{ held: number }>(
          f.filename,
          'SELECT held FROM slack_live_state',
        )[0]?.held === 1,
    );
    expect((await resumed.list())[0]?.health).toMatchObject({
      live: { status: 'behind' },
      accessCheckPending: true,
    });
    expect(await get()).toEqual(beforeHold);
    expect(windows()).toEqual(beforeHoldJobs);
    expect([shortCalls, summaryCalls]).toEqual([3, 2]);

    // Validation can find a real source-wide loss while already held.
    const { binding } = query<{ binding: string }>(
      f.filename,
      'SELECT binding FROM slack_live_state',
    )[0]!;
    expect(
      await resumed.database.slackLive({
        kind: 'credential',
        sourceId: installed.id,
        binding,
        issue: { code: 'token-revoked', credentialRole: 'user' },
      }),
    ).toEqual({ kind: 'revoked' });
    expect(await get()).toEqual({ kind: 'not_found' });
    expect(
      query(
        f.filename,
        "SELECT property_ref FROM property_provenance WHERE origin='model' AND details IS NOT NULL AND property_ref LIKE 'property:conversation:%'",
      ),
    ).toEqual([]);
    expect(
      query(
        f.filename,
        "SELECT property_ref FROM property_text_fts WHERE property_ref LIKE 'property:conversation:%' AND text LIKE '%Monitoring%'",
      ),
    ).toEqual([]);
  },
  45_000,
);

test('configured lifecycle and asks park during a source hold and each resume once', async () => {
  let evidenceCalls = 0;
  let askCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Rollout',
              },
            ],
          },
    undefined,
    () => {
      evidenceCalls++;
      return { verdict: 'unsettled', witnesses: [], reason: 'Still open' };
    },
    undefined,
    undefined,
    [],
    () => {
      askCalls++;
      return { outstanding: [], handled: [] };
    },
  );
  await w.places([['CPARK', 'channel']]);
  const root = w.post('CPARK', 0, 'Can we limit the rollout?');
  await w.send({ messages: [root] });
  await w.advanceWork(12_000);
  await w.wait(
    'the configured model evaluated both recipes',
    () => (evidenceCalls > 0 && askCalls > 0) || undefined,
  );
  const modelCalls = [evidenceCalls, askCalls];

  await w.holdTopics(true);
  await w.send({
    messages: [
      w.post('CPARK', 200, 'What about five customers?', { parent: root }),
    ],
  });
  await w.advanceWork(20_000);
  const parked = () =>
    w.rows<{ key: string; blocker: string; claims: number; state: string }>(`
    SELECT j.key, j.blocked_reason AS blocker, j.state, count(a.id) AS claims
    FROM jobs j LEFT JOIN job_attempts a ON a.job_id = j.id
    WHERE j.type IN ('lifecycle.evidence', 'attention.asks.generate')
    GROUP BY j.id ORDER BY j.id
  `);
  await w.wait(
    'both jobs parked on the source',
    () =>
      parked().filter(({ state }) => state === 'blocked').length === 2 ||
      undefined,
  );
  const before = parked();
  expect(before.filter(({ state }) => state === 'blocked')).toEqual([
    expect.objectContaining({
      blocker: expect.stringContaining('held:'),
      claims: 1,
    }),
    expect.objectContaining({
      blocker: expect.stringContaining('held:'),
      claims: 1,
    }),
  ]);
  await w.advanceWork(30_000);
  expect(parked()).toEqual(before);
  expect([evidenceCalls, askCalls]).toEqual(modelCalls);
  await w.holdTopics(false);
  await w.advanceWork(15_000);
  await w.wait(
    'both model recipes resumed once',
    () =>
      (evidenceCalls === modelCalls[0]! + 1 &&
        askCalls === modelCalls[1]! + 1) ||
      undefined,
  );
  await w.advanceWork(30_000);
  expect([evidenceCalls, askCalls]).toEqual(
    modelCalls.map((count) => count + 1),
  );
});

test('emitted detail uses broker evidence, a durable timer, and finished-outcome reconsideration', async () => {
  const sevenDays = 7 * 86_400_000;
  let outcomeCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => {
      if (turn.kind === 'pair') return pairAnswer(turn, 'neither');
      const bug = turn.messages.find(({ text }) => text === 'Another bug');
      const rest = turn.messages.filter((entry) => entry !== bug);
      return {
        segments: [
          { messageIds: rest.map(({ id }) => id), outcome: 'Release' },
          ...(bug
            ? [
                {
                  messageIds: [bug.id],
                  outcome: 'Repair the bug',
                  relation: 'related',
                  supportingMessageIds: [bug.id, rest[0]!.id],
                },
              ]
            : []),
        ],
      };
    },
    undefined,
    ({ entries }) => {
      outcomeCalls++;
      const evidence = entries
        .slice()
        .reverse()
        .find(({ text }) =>
          ['Default on', 'Still off', 'Let’s drop it'].includes(text),
        );
      return evidence
        ? {
            verdict:
              evidence.text === 'Default on'
                ? 'achieved'
                : evidence.text === 'Still off'
                  ? 'unachieved_again'
                  : 'abandoned',
            reason: evidence.text,
            witnesses: [{ kind: evidence.kind, id: evidence.id }],
          }
        : { verdict: 'unsettled', witnesses: [], reason: 'No confirmation' };
    },
  );

  await w.places([
    ['CROLLOUT', 'channel'],
    ['CISSUE', 'channel'],
  ]);
  const draft = w.post('CROLLOUT', 0, 'Can we ship?');
  const issue = w.post('CISSUE', -sevenDays, 'Still blocked?');
  const [root, issueId] = await w.send({ messages: [draft, issue] });
  const address = await w.address(root!);
  const issueAddress = await w.address(issueId!);
  const read = async (id = address) => {
    const body = await w.client.getConversation({
      params: { address: id },
      query: { properties: 'lifecycle' },
    });
    if (body.kind !== 'row')
      throw new Error('Expected the authorized lifecycle row');
    return body.row.properties;
  };
  const waitForStatus = (value: string, addr = address) =>
    w.wait('the current authorized outcome', async () => {
      const props = await read(addr);
      return props.outcomeStatus.state === 'set' &&
        !props.outcomeStatus.stale &&
        props.outcomeStatus.value === value
        ? props
        : undefined;
    });
  expect(await read()).toMatchObject({
    outcomeStatus: { state: 'pending', stale: false },
    fidelity: { value: 'full' },
  });
  await w.advanceWork(2100);
  expect(await waitForStatus('unachieved')).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  expect(await waitForStatus('unachieved', issueAddress)).toMatchObject({
    lifecycleState: { value: 'inactive' },
  });
  const callsBeforeTimer = outcomeCalls;
  await w.advanceWork(sevenDays);
  await w.wait(
    'the timer transition committed without a detail read',
    () =>
      w.rows(
        "SELECT position FROM change_log WHERE kind='conversation.lifecycle-state.changed' AND subject_id=?",
        'r-' + address,
      ).length >= 2 || undefined,
  );
  expect(outcomeCalls).toBe(callsBeforeTimer);
  expect(await read()).toMatchObject({ lifecycleState: { value: 'inactive' } });

  const active = w.post('CROLLOUT', sevenDays + 65_000, 'Are we shipping?', {
    parent: draft,
  });
  await w.send({ messages: [active] });
  expect(await read()).toMatchObject({
    outcomeStatus: { value: 'unachieved', stale: true },
    lifecycleState: { value: 'active', stale: true },
  });
  const confirmed = w.post('CROLLOUT', sevenDays + 66_000, 'Default on', {
    parent: draft,
  });
  const [confirmation] = await w.send({ messages: [confirmed] });
  await w.advanceWork(2100);
  expect(await waitForStatus('achieved')).toMatchObject({
    lifecycleState: { value: 'complete' },
    lastQualifyingActivityAt: { value: confirmed.sourceTime },
    outcomeStatus: {
      explanation: {
        witnesses: [{ id: confirmation, kind: 'message' }],
        reason: 'Default on',
      },
    },
  });
  const reactedAt = confirmed.sourceTime + 2000;
  await w.send({
    reactions: [
      {
        message: w.identity(confirmed.identifier),
        name: 'ack',
        user: 'UACK',
        revision: slackTime(reactedAt),
        sequence: 20,
        present: true,
      },
    ],
  });
  expect(await read()).toMatchObject({
    lifecycleState: { value: 'complete' },
    lastQualifyingActivityAt: { value: reactedAt },
  });
  await w.advanceWork(2100);
  await waitForStatus('achieved');
  const bug = w.post('CROLLOUT', sevenDays + 69_000, 'Another bug', {
    parent: draft,
  });
  const [bugId] = await w.send({ messages: [bug] });
  expect(
    w.rows(
      'SELECT message_id FROM conversation_grouping_after_outcome WHERE message_id=?',
      bugId,
    ),
  ).toHaveLength(1);
  await w.wait(
    'grouping published the related bug row',
    () => w.component(root!) !== w.component(bugId!) || undefined,
  );
  const bugAddress = await w.address(bugId!);
  await w.said(
    address,
    [
      root!,
      w.rows<{ id: string }>(
        'SELECT id FROM source_messages WHERE identifier=?',
        active.identifier,
      )[0]!.id,
      confirmation!,
    ],
    [{ kind: 'related', address: bugAddress }],
  );
  await w.advanceWork(2100);
  expect(await waitForStatus('achieved')).toMatchObject({
    lifecycleState: { value: 'complete' },
  });
  const corrected = w.post('CROLLOUT', sevenDays + 70_000, 'Still off', {
    parent: draft,
  });
  await w.send({ messages: [corrected] });
  expect(await read()).toMatchObject({
    outcomeStatus: { value: 'achieved', stale: true },
  });
  await w.advanceWork(2100);
  expect(await waitForStatus('unachieved')).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  const dropped = w.post('CROLLOUT', sevenDays + 73_000, 'Let’s drop it', {
    parent: draft,
  });
  await w.send({ messages: [dropped] });
  await w.advanceWork(2100);
  expect(await waitForStatus('abandoned')).toMatchObject({
    lifecycleState: { value: 'complete' },
  });

  const activityAt = dropped.sourceTime + 1000;
  const work = w.identity('TASK-1');
  await w.send({
    workItems: [
      {
        ...work,
        state: 'unblocked',
        title: 'Blocked work',
        assignee: null,
        requestedActors: [],
        visibility: { viewer: groupingViewer },
        link: null,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
    ],
    evidence: [
      {
        sourceId: groupingSource,
        subject: work,
        subjectKind: 'work-item',
        factKey: 'explicit-work-item',
        visibility: { viewer: groupingViewer },
        sourceVersion: { kind: 'snapshot', sequence: 1 },
        assertion: {
          state: 'asserted',
          value: {
            kind: 'conversation-about-work-item',
            message: w.identity(issue.identifier),
          },
        },
      },
    ],
    activities: [
      {
        ...w.identity('task-unblocked'),
        affected: work,
        affectedKind: 'work-item',
        actor: null,
        link: null,
        type: 'status',
        sourceVersion: { kind: 'immutable' },
        visibility: { viewer: groupingViewer },
        sourceTime: activityAt,
        result: { kind: 'work-item-status', state: 'unblocked' },
      },
    ],
  });
  expect(await read(issueAddress)).toMatchObject({
    lifecycleState: { value: 'active' },
    lastQualifyingActivityAt: { value: activityAt },
  });
  await w.advanceWork(2100);
  expect(await waitForStatus('unachieved', issueAddress)).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  expect(
    w.rows(
      "SELECT DISTINCT task FROM ai_usage WHERE task='outcome-evidence' AND outcome='success'",
    ),
  ).toEqual([{ task: 'outcome-evidence' }]);

  const basePath = '/v1/conversations/' + address;
  expect(
    conversationResponse.safeParse((await w.request(basePath)).body).success,
  ).toBe(true);
  expect(
    conversationGeneratedResponse.safeParse(
      (await w.request(basePath + '?properties=generated')).body,
    ).success,
  ).toBe(true);
  const combined = await w.client.getConversation({
    params: { address },
    query: { properties: 'generated,lifecycle' },
  });
  expect(combined).toMatchObject({
    kind: 'row',
    row: { properties: { title: {}, lifecycleState: { value: 'complete' } } },
  });
  expect(conversationLifecycleResponse.safeParse(combined).success).toBe(false);
}, 30_000);

test('the emitted detail selector withdraws private outcome evidence while preserving public activity', async () => {
  const held = Promise.withResolvers<void>();
  let pause = false;
  let waiting = false;
  const grouping = (turn: ModelTurn) =>
    turn.kind === 'pair'
      ? pairAnswer(turn, 'neither')
      : {
          segments: [
            {
              messageIds: turn.messages.map(({ id }) => id),
              outcome: 'Release',
            },
          ],
        };
  const result = ({ entries }: OutcomeTurn) => {
    const privateWitness = entries.find(
      ({ text }) => text === 'Private: default on',
    );
    return privateWitness
      ? {
          verdict: 'achieved',
          reason: privateWitness.text,
          witnesses: [{ kind: privateWitness.kind, id: privateWitness.id }],
        }
      : {
          verdict: 'unsettled',
          reason: 'No public confirmation',
          witnesses: [],
        };
  };
  try {
    const priya = await outcomeWalkthrough(
      grouping,
      undefined,
      async (turn) => {
        if (
          pause &&
          turn.entries.some(({ text }) => text === 'Private: default on')
        ) {
          waiting = true;
          await held.promise;
        }
        return result(turn);
      },
      'UPRIYA',
    );
    const curtis = await outcomeWalkthrough(
      grouping,
      undefined,
      result,
      'UCURTIS',
    );
    for (const w of [priya, curtis])
      await w.places([
        ['CPUBLIC', 'channel'],
        ['GPRIVATE', 'private-channel'],
      ]);
    await curtis.access('GPRIVATE', false, 2);
    const old = -8 * 86_400_000;
    const question = priya.post('CPUBLIC', old, 'Is the default on?');
    const answer = priya.post('GPRIVATE', 0, 'Private: default on');
    const missingParent = priya.post(
      'GPRIVATE',
      1000,
      'This original was never visible',
    );
    const privateReply = priya.post('GPRIVATE', 2000, 'Private reply', {
      parent: missingParent,
    });
    const [publicId, privateId] = await priya.send({
      messages: [question, answer, privateReply],
    });
    await priya.merge(publicId!, privateId!);
    const [curtisId] = await curtis.send({
      messages: [question, answer, privateReply],
    });
    const pa = await priya.address(publicId!);
    const ca = await curtis.address(curtisId!);
    const read = async (w: typeof priya, address: string) => {
      const result = await w.client.getConversation({
        params: { address },
        query: { properties: 'lifecycle' },
      });
      if (result.kind !== 'row')
        throw new Error('Expected the authorized lifecycle row');
      return result.row;
    };
    const ready = (w: typeof priya, address: string, value: string) =>
      w.wait('authorized and current outcome', async () => {
        const row = await read(w, address);
        const { outcomeStatus } = row.properties;
        return outcomeStatus.state === 'set' &&
          !outcomeStatus.stale &&
          outcomeStatus.value === value
          ? row
          : undefined;
      });
    await priya.advanceWork(2200);
    await curtis.advanceWork(2200);
    expect((await ready(priya, pa, 'achieved')).properties).toMatchObject({
      lifecycleState: { value: 'complete' },
      lastQualifyingActivityAt: { value: answer.sourceTime },
    });
    const visible = await ready(curtis, ca, 'unachieved');
    expect(visible).toMatchObject({
      visibleMessageIds: [curtisId],
      properties: {
        lifecycleState: { value: 'inactive' },
        lastQualifyingActivityAt: { value: question.sourceTime },
        fidelity: { value: 'full' },
      },
    });
    expect(JSON.stringify(visible)).not.toContain('Private:');
    expect(visible.properties.fidelity).not.toHaveProperty('missingOriginals');
    pause = true;
    const followUp = priya.post('CPUBLIC', old + 2000, 'Can anyone confirm?', {
      parent: question,
    });
    await priya.send({ messages: [followUp] });
    await priya.advanceWork(2200);
    await priya.wait(
      'private attempt waiting for the model',
      () => waiting || undefined,
    );
    await priya.access('GPRIVATE', false, 2);
    const withdrawn = await read(priya, pa);
    expect(withdrawn.properties).toMatchObject({
      outcomeStatus: { state: 'pending', stale: false },
      lifecycleState: { state: 'pending', stale: false },
      lastQualifyingActivityAt: { value: followUp.sourceTime },
    });
    expect(withdrawn.properties.outcomeStatus).not.toHaveProperty(
      'explanation',
    );
    expect(JSON.stringify(withdrawn)).not.toContain('Private:');
    pause = false;
    held.resolve();
    await priya.wait(
      'late outcome was rejected',
      () =>
        priya.rows(
          "SELECT a.id FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.type='lifecycle.evidence' AND a.outcome='rejected-access'",
        ).length || undefined,
    );
    expect((await read(priya, pa)).properties.outcomeStatus).toEqual({
      state: 'pending',
      stale: false,
    });
    await priya.advanceWork(2200);
    expect((await ready(priya, pa, 'unachieved')).properties).toMatchObject({
      lifecycleState: { value: 'inactive' },
    });
  } finally {
    held.resolve();
  }
}, 30_000);

test('emitted asks check own replies at placement, recognize an edit, and restore after witness deletion', async () => {
  const barrier = Promise.withResolvers<void>();
  const stopPublication = Promise.withResolvers<void>();
  let capturedRead = false;
  let pausePublication = false;
  let checkingCalls = 0;
  const script = async (turn: AskTurn) => {
    const own = turn.messages.find(({ id }) => id === turn.triggeringReply);
    const ask = turn.prior[0];
    if (own) {
      checkingCalls++;
      if (own.text === 'Five customers') {
        await barrier.promise;
        return {
          decisions: [
            {
              status: 'handled',
              askId: ask!.id,
              reason: 'answered-by-user',
              witnessMessageIds: [own.id],
            },
          ],
        };
      }
      return { decisions: [{ status: 'kept', askId: ask!.id }] };
    }
    const intro = turn.messages.find(
      ({ text }) => text === 'Choose a rollout size',
    );
    if (
      !intro?.author ||
      (ask?.status === 'handled' && !ask.handlingNeedsReview)
    )
      return { outstanding: [], handled: [] };
    return {
      outstanding: [
        {
          kind: 'decision',
          askerId: intro.author,
          introducingMessageId: intro.id,
          supportingMessageIds: [intro.id],
          text: 'Choose a rollout size',
          existingAskId: ask?.id ?? null,
        },
      ],
      handled: [],
    };
  };
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Rollout size chosen',
              },
            ],
          },
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    script,
    async () => {
      if (!pausePublication) return;
      pausePublication = false;
      capturedRead = true;
      await stopPublication.promise;
    },
  );
  try {
    await w.places([['CASKS', 'private-channel']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UENGINEER')],
    });
    const root = w.post('CASKS', 1000, 'Choose a rollout size', {
      author: 'UENGINEER',
    });
    const [id] = await w.send({ messages: [root] });
    const address = await w.address(id!);
    const read = async () => {
      const body = await w.client.getConversation({
        params: { address },
        query: { properties: 'asks' },
      });
      if (body.kind !== 'row')
        throw new Error('Expected current authorized ask row');
      return body.row.properties.asks;
    };
    expect(await read()).toEqual({
      state: 'pending',
      stale: false,
      checking: false,
    });
    await w.advanceWork(5_100);
    const first = await w.wait('initial ask and original arrival', async () => {
      const value = await read();
      return value.state === 'set' ? value.value[0] : undefined;
    });
    expect(first).toMatchObject({
      text: 'Choose a rollout size',
      since: root.sourceTime,
      status: 'outstanding',
    });

    const acknowledgment = w.post('CASKS', 2000, 'On it', {
      parent: root,
      author: groupingViewer,
    });
    await w.send({ messages: [acknowledgment] });
    await w.wait(
      'acknowledgment check keeps the ask without blocking',
      async () => {
        const result = await read();
        return checkingCalls === 1 && result.state === 'set' && !result.checking
          ? result
          : undefined;
      },
    );

    const patch = w.post('CASKS', 2000, 'Five customers', {
      parent: root,
      author: groupingViewer,
    });
    const stored = performance.now();
    await w.send({ messages: [w.edit(acknowledgment, patch)] });
    expect(await read()).toMatchObject({
      state: 'set',
      value: [first],
      checking: true,
    });
    expect(performance.now() - stored).toBeLessThan(1000);
    await w.wait(
      'edited reply is at the provider barrier',
      () => checkingCalls === 2 || undefined,
    );
    barrier.resolve();
    const handled = await w.wait(
      'edited reply handled the original ask',
      async () => {
        const result = await read();
        return result.state === 'empty' ? result : undefined;
      },
    );
    expect(handled).toEqual({
      state: 'empty',
      stale: false,
      checking: false,
      handled: [
        { ...first, status: 'handled', handledReason: 'answered-by-user' },
      ],
    });

    await w.send({
      messages: [{ ...acknowledgment, sourceVersion: { kind: 'deleted' } }],
    });
    expect(await read()).toEqual({
      state: 'pending',
      stale: false,
      checking: false,
    });
    await w.advanceWork(5_100);
    expect(
      await w.wait('deleted witness restores identity', async () => {
        const result = await read();
        return result.state === 'set' ? result.value[0] : undefined;
      }),
    ).toEqual({ ...first, restored: true });
    const combined = await w.client.getConversation({
      params: { address },
      query: { properties: 'generated,lifecycle,asks' },
    });
    expect(combined).toMatchObject({
      kind: 'row',
      row: {
        properties: { title: {}, lifecycleState: {}, asks: { state: 'set' } },
      },
    });
    expect(conversationResponse.safeParse(combined).success).toBe(false);

    pausePublication = true;
    const response = w.request(
      '/v1/conversations/' + address + '?properties=asks',
    );
    await w.wait(
      'asks read captured before the HTTP permit',
      () => capturedRead || undefined,
    );
    await w.access('CASKS', false, 2);
    stopPublication.resolve();
    expect(await response).toMatchObject({
      status: 404,
      body: { kind: 'not_found' },
    });
  } finally {
    barrier.resolve();
    stopPublication.resolve();
  }
}, 30_000);
test('emitted attention REST holds a manager ask during checking and fences a pre-revocation response', async () => {
  const replyCheck = Promise.withResolvers<void>();
  const heldModel = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  let stopBeforePublish = false;
  let admittedCheck = false;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    async (turn) => {
      if (turn.triggeringReply) {
        admittedCheck = true;
        await replyCheck.promise;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id }) => ({
              status: 'handled',
              askId: id,
              reason: 'answered-by-user',
              witnessMessageIds: [turn.triggeringReply],
            })),
        };
      }
      const intro = turn.messages.find(
        ({ text }) => text === 'Decide the release date',
      );
      const prior = turn.prior.find(
        ({ introducingMessageId }) => introducingMessageId === intro?.id,
      );
      return {
        outstanding:
          intro?.author && prior?.status !== 'handled'
            ? [
                {
                  kind: 'decision',
                  askerId: intro.author,
                  introducingMessageId: intro.id,
                  supportingMessageIds: [intro.id],
                  text: 'Decide the release date',
                  existingAskId: prior?.id ?? null,
                },
              ]
            : [],
        handled: [],
      };
    },
    async () => {
      if (!stopBeforePublish) return;
      stopBeforePublish = false;
      captured.resolve();
      await publish.promise;
    },
    async (turn) => {
      policyCalls++;
      await heldModel.promise;
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched: false,
            messageIds: [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([['DMANAGER', 'dm']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UMANAGER')],
      evidence: [
        {
          sourceId: groupingSource,
          subject: { sourceId: groupingSource, identifier: groupingViewer },
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject: { sourceId: groupingSource, identifier: groupingViewer },
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    expect((await w.client.getAttentionPolicy()).rules).toHaveLength(14);
    expect((await w.request('/v1/attention/todo?viewer=someone')).status).toBe(
      400,
    );
    expect(
      (await w.request('/v1/attention/todo', 'GET', undefined, '', false))
        .status,
    ).toBe(401);
    expect((await w.request('/v1/items/not-an-id/attention')).status).toBe(400);
    const root = w.post('DMANAGER', 1000, 'Decide the release date', {
      author: 'UMANAGER',
    });
    const [message] = await w.send({ messages: [root] });
    const address = await w.address(message!);
    const itemId = 'r-' + address;
    const read = () => w.client.getItemAttention({ params: { id: itemId } });
    await w.advanceWork(5_100);
    const initial = await w
      .wait('formal manager DM with policy model blocked', async () => {
        const detail = await read();
        return detail.state !== 'pending' && detail.attention === 'input'
          ? detail
          : undefined;
      })
      .catch(async (error: unknown) => {
        const detail = await read();
        const state =
          detail.state === 'pending'
            ? detail.state
            : [
                detail.state,
                detail.attention,
                detail.why.matches.map(({ ruleId }) => ruleId),
              ];
        throw new Error(
          JSON.stringify({
            state,
            asks: detail.topAsk?.status,
            jobs: w.rows(
              "SELECT type,state,attempts,blocked_reason,last_error,run_after FROM jobs WHERE type like 'attention.%'",
            ),
            policyCalls,
          }),
          { cause: error },
        );
      });
    const timing = w.rows<{ elapsed: number }>(
      `SELECT value.committed_at - admitted.committed_at AS elapsed
       FROM change_log admitted JOIN change_log value ON value.subject_id = admitted.subject_id
       WHERE admitted.subject_id = ? AND admitted.kind = 'attention.ask.changed'
         AND value.kind = 'property.changed' AND json_extract(value.data, '$.name') = 'attention'
         AND value.position > admitted.position ORDER BY value.position LIMIT 1`,
      itemId,
    )[0];
    expect(timing?.elapsed).toBeDefined();
    expect(timing!.elapsed).toBeLessThan(5_000);
    expect(initial).toMatchObject({
      attention: 'input',
      importance: 'high',
      headline: 'Manager asks you',
    });
    expect(initial.why.matches.map(({ name }) => name)).toEqual([
      'Manager asks you',
      'Your manager is part of it',
      'A message from a person',
    ]);
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: false },
    ]);
    await w.advanceWork(5_200);
    await w.wait(
      'unstructured rules are held in flight',
      () => policyCalls === 1 || undefined,
    );
    await w.send({
      messages: [
        w.post('DMANAGER', 2000, 'Friday', {
          author: groupingViewer,
          parent: root,
        }),
      ],
    });
    await w.wait(
      'reply reaches separate priority check',
      () => admittedCheck || undefined,
    );
    expect(await read()).toMatchObject({
      attention: 'input',
      importance: 'high',
      checking: true,
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: true },
    ]);
    replyCheck.resolve();
    const cleared = await w.wait(
      'formal fallback follows admitted clearance',
      async () => {
        const detail = await read();
        return detail.state !== 'pending' && detail.attention === 'watch'
          ? detail
          : undefined;
      },
    );
    expect(cleared).toMatchObject({
      importance: 'high',
      checking: false,
      topAsk: null,
    });
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    expect(policyCalls).toBe(1);
    stopBeforePublish = true;
    const response = w.request('/v1/items/' + itemId + '/attention');
    let responseCaptured = false;
    void captured.promise.then(() => {
      responseCaptured = true;
    });
    await w.wait(
      'attention read captured before permit',
      () => responseCaptured || undefined,
    );
    await w.access('DMANAGER', false, 2);
    publish.resolve();
    expect(await response).toMatchObject({
      status: 404,
      body: { error: { code: 'not_found' } },
    });
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    heldModel.resolve();
    await w.wait(
      'late attention model result is rejected',
      () =>
        w.rows(
          "SELECT a.id FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.type IN ('attention.unstructured', 'attention.unstructured.background') AND a.outcome='rejected-access'",
        ).length || undefined,
    );
    expect(w.rows('SELECT 1 FROM attention_unstructured_results')).toEqual([]);
  } finally {
    replyCheck.resolve();
    heldModel.resolve();
    publish.resolve();
  }
}, 30_000);

test('setup loss removes just model effects; restoration admits no old decisions', async () => {
  const replacement = Promise.withResolvers<void>();
  let holdReplacement = false;
  let replacements = 0;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    (turn) => {
      const rollout = turn.messages.find(
        ({ text }) => text === 'Rollout choice',
      );
      return {
        outstanding: rollout?.author
          ? [
              {
                kind: 'decision',
                askerId: rollout.author,
                introducingMessageId: rollout.id,
                supportingMessageIds: [rollout.id],
                text: 'Choose the rollout',
                existingAskId: turn.prior[0]?.id ?? null,
              },
            ]
          : [],
        handled: [],
      };
    },
    undefined,
    async (turn) => {
      policyCalls++;
      if (holdReplacement) {
        replacements++;
        await replacement.promise;
      }
      const rollout = turn.messages.find(
        ({ text }) => text === 'Rollout choice',
      );
      const support = turn.messages.find(
        ({ text }) => text === 'Covered by engineering',
      );
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched:
              (id === 'owned-decision' && !!rollout && askId !== null) ||
              (id === 'someone-else' && !!support),
            messageIds: rollout
              ? [rollout.id]
              : support
                ? [support.id, 'not-visible']
                : [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([
      ['CROLLOUT', 'channel'],
      ['CSUPPORT', 'channel'],
    ]);
    const identity = (identifier: string) => ({
      sourceId: groupingSource,
      identifier,
    });
    await w.send({
      accounts: [
        w.account(groupingViewer),
        w.account('UMANAGER'),
        w.account('UENGINEER'),
      ],
      evidence: [
        {
          sourceId: groupingSource,
          subject: identity(groupingViewer),
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject: identity(groupingViewer),
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    const tagged = w.post('CSUPPORT', 1_000, 'Covered by engineering', {
      author: 'UMANAGER',
    });
    tagged.markup!.mentions = [
      { kind: 'user', identifier: groupingViewer, label: null },
    ];
    const [rollout, support] = await w.send({
      messages: [
        w.post('CROLLOUT', 1_000, 'Rollout choice', { author: 'UENGINEER' }),
        tagged,
      ],
    });
    const ids = {
      rollout: 'r-' + (await w.address(rollout!)),
      support: 'r-' + (await w.address(support!)),
    };
    const project = await w.client.createTopic({
      body: { name: 'Rollout', relationship: ['owner'] },
    });
    const places = await w.client.listTopicMappingOptions({
      query: { kind: 'slack-channel' },
    });
    const target = places.options.find(
      ({ label }) => label === 'CROLLOUT',
    )!.target;
    await w.client.addTopicMapping({
      params: { topicId: project.id },
      body: { revision: project.revision, target },
    });
    const read = (id: string) => w.client.getItemAttention({ params: { id } });
    await w.advanceWork(5_200);
    const admitted = await w.wait(
      'rollout ask reaches the authorized row',
      async () => (await read(ids.rollout)).topAsk ?? undefined,
    );
    await w.advanceWork(5_200);
    const settled = () =>
      w.wait('rollout and support policy settle', async () => {
        const [r, s] = await Promise.all([
          read(ids.rollout),
          read(ids.support),
        ]);
        return r.state === 'set' &&
          r.attention === 'input' &&
          s.state === 'set' &&
          s.attention === 'watch' &&
          s.importance === 'medium'
          ? { r, s }
          : undefined;
      });
    const first = await settled();
    expect(first.r).toMatchObject({
      importance: 'high',
      headline: 'Your decision on something you own',
    });
    expect(
      first.s.why.matches.find(({ ruleId }) => ruleId === 'someone-else')
        ?.evidence,
    ).toEqual(expect.arrayContaining([{ kind: 'message', id: support }]));
    expect(JSON.stringify(first.s.why)).not.toContain('not-visible');
    expect(
      (await w.client.getAttentionTodo()).items.map(({ itemId }) => itemId),
    ).toEqual([ids.rollout]);

    const callsBefore = policyCalls;
    await w.send({ accounts: [w.account('UUNRELATED')] });
    await w.holdTopics(true);
    expect(await read(ids.rollout)).toEqual(first.r);
    await w.holdTopics(false);
    await w.advanceWork(5_200);
    expect(await read(ids.rollout)).toEqual(first.r);
    expect(await read(ids.support)).toEqual(first.s);
    expect(policyCalls).toBe(callsBefore);

    const route = (await w.client.listAiRoutes({})).items.find(
      ({ task }) => task === 'attention',
    )!;
    const blocked = await w.client.updateAiRoute({
      params: { task: 'attention' },
      body: { profileId: 'stronger', expectedVersion: route.version },
    });
    expect(blocked.status).toBe('needs-setup');
    const fallback = await w.wait(
      'previously settled rows switch to formal only',
      async () => {
        const [r, s] = await Promise.all([
          read(ids.rollout),
          read(ids.support),
        ]);
        return r.state === 'set' &&
          r.attention === 'watch' &&
          s.state === 'set' &&
          s.importance === 'high'
          ? { r, s }
          : undefined;
      },
    );
    expect(fallback.r).toMatchObject({
      topAsk: admitted,
      importance: 'high',
      headline: 'Something you own',
    });
    expect(
      fallback.r.why.model.every(
        ({ state }) => state === 'waiting for AI setup',
      ),
    ).toBe(true);
    expect(fallback.s.why.matches.map(({ ruleId }) => ruleId)).not.toContain(
      'someone-else',
    );
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    await w.advanceWork(5_200);
    await w.wait('setup blocks policy jobs without spending attempts', () => {
      const parked = w.rows<{ attempts: number }>(
        "SELECT attempts FROM jobs WHERE type IN ('attention.unstructured', 'attention.unstructured.background') AND state = 'blocked' AND blocked_reason = 'needs-setup:route:attention'",
      );
      return (
        (parked.length === 2 &&
          parked.every(({ attempts }) => attempts === 0)) ||
        undefined
      );
    });

    holdReplacement = true;
    const restoredRoute = await w.client.updateAiRoute({
      params: { task: 'attention' },
      body: { profileId: 'fast', expectedVersion: blocked.version },
    });
    expect(restoredRoute.status).toBe('ready');
    await w
      .wait('restored route says it is checking', async () => {
        const r = await read(ids.rollout);
        return (
          (r.state === 'set' &&
            r.why.model.every(({ state }) => state === 'checking')) ||
          undefined
        );
      })
      .catch(async (error: unknown) => {
        const r = await read(ids.rollout);
        throw new Error(
          JSON.stringify({
            state: r.state,
            model: r.state === 'pending' ? null : r.why.model,
            route: w.rows(
              'SELECT route_identity, route_generation, sweeping FROM attention_refresh',
            ),
            jobs: w.rows(
              "SELECT type,state,attempts,blocked_reason,last_error FROM jobs WHERE type LIKE 'attention.sweep%' OR type LIKE 'attention.judge.background%'",
            ),
          }),
          { cause: error },
        );
      });
    await w.advanceWork(5_200);
    await w.wait(
      'fresh policy is held at provider',
      () => replacements > 0 || undefined,
    );
    expect(await read(ids.rollout)).toMatchObject({
      attention: 'watch',
      topAsk: admitted,
    });
    expect(await read(ids.support)).toMatchObject({
      attention: 'watch',
      importance: 'high',
    });
    replacement.resolve();
    await settled();
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId: ids.rollout, topAsk: admitted },
    ]);
  } finally {
    replacement.resolve();
  }
}, 40_000);

test('personal topics over the emitted writer: mapping, judgment, revisions, receipts, and withdrawal', async () => {
  let calls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    (turn) => {
      calls++;
      return {
        judgments: turn.topics.map(({ id, name }) => {
          const belongs =
            name === 'Launch' && turn.conversation.includes('Rollout options');
          return {
            topicId: id,
            belongs,
            reason: belongs ? 'Rollout decision' : 'Unrelated',
            supportingMessageIds: belongs ? [turn.messageIds[0]] : [],
          };
        }),
      };
    },
  );
  await w.places([
    ['CLAUNCH', 'channel'],
    ['GENGINEERING', 'private-channel'],
  ]);
  const [mappedId, inferredId] = await w.send({
    messages: [
      w.post('CLAUNCH', 0, 'Launch checklist'),
      w.post('GENGINEERING', 1000, 'Rollout options'),
    ],
  });
  const mapped = await w.address(mappedId!);
  const inferred = await w.address(inferredId!);
  const { client } = w;
  const list = async () => (await client.listTopics({ query: {} })).topics;
  expect(await list()).toEqual([]);
  const createBody = {
    name: 'Launch',
    description: 'Rollout decisions',
    relationship: ['owner' as const],
  };
  const first = await client.createTopic({
    body: createBody,
    identity: 'create-launch',
  });
  expect(first).toMatchObject({
    revision: 1,
    status: 'active',
    computedWeight: 'high',
    effectiveWeight: 'high',
  });
  expect(
    (await client.createTopic({ body: createBody, identity: 'create-launch' }))
      .id,
  ).toBe(first.id);
  expect(
    await w.request('/v1/topics', 'POST', { name: 'Other' }, 'create-launch'),
  ).toMatchObject({ status: 409 });
  expect(
    await w.request('/v1/topics', 'GET', undefined, '', false),
  ).toMatchObject({ status: 401 });
  const params = { topicId: first.id };
  const detail = () => client.getTopic({ params, query: {} });
  const picker = await client.listTopicMappingOptions({
    query: { kind: 'slack-channel' },
  });
  const channel = picker.options.find(
    ({ label }) => label === 'CLAUNCH',
  )!.target;
  const engineering = picker.options.find(
    ({ label }) => label === 'GENGINEERING',
  )!.target;
  const mapping = await client.addTopicMapping({
    params,
    body: { revision: 1, target: channel },
    identity: 'add-channel',
  });
  expect(mapping.revision).toBe(2);
  expect(
    await client.addTopicMapping({
      params,
      body: { revision: 2, target: channel },
    }),
  ).toEqual(mapping);
  expect(
    (await client.listTopicMappings({ params, query: {} })).mappings,
  ).toEqual([mapping.mapping]);
  await w.wait('both launch assignments published', async () => {
    const result = await detail();
    if (result.assignments.length !== 2) return;
    return result;
  });
  expect(
    (await client.listConversationTopics({ params: { address: mapped } }))
      .decisions[0]?.winningBasis?.kind,
  ).toBe('mapping');
  expect(
    (await client.listConversationTopics({ params: { address: inferred } }))
      .decisions[0]?.winningBasis,
  ).toMatchObject({ kind: 'model', reason: 'Rollout decision' });
  expect(await w.signals(inferred)).toEqual([
    { topicId: first.id, relationship: ['owner'], effectiveWeight: 'high' },
  ]);
  const lighter = await client.updateTopic({
    params,
    body: { revision: 2, relationship: [] },
  });
  expect(lighter).toMatchObject({
    computedWeight: 'low',
    effectiveWeight: 'low',
  });
  expect(lighter.assignments).toHaveLength(2);
  expect(
    await w.request('/v1/topics/' + first.id, 'PATCH', {
      revision: 2,
      name: 'Stale edit',
    }),
  ).toMatchObject({ status: 409 });

  const workCount = () =>
    w.rows<{ n: number }>(
      "SELECT count(*) n FROM jobs WHERE type = 'topics.assign'",
    )[0]!.n;
  await w.wait(
    'topic assignments idle',
    () =>
      w.rows(
        "SELECT id FROM jobs WHERE type LIKE 'topics.%' AND state IN ('pending','running','blocked')",
      ).length === 0 || undefined,
  );
  const before = [calls, workCount()];
  const cycle = w.checkpoint();
  const permitted = (await detail()).assignments;
  const heldSignal = await w.signals(inferred);
  await w.holdTopics(true);
  expect((await detail()).assignments).toEqual(permitted);
  expect(await w.signals(inferred)).toEqual(heldSignal);
  await w.holdTopics(false);
  expect([calls, workCount()]).toEqual(before);
  expect(w.topicEvents(cycle)).toEqual([
    expect.objectContaining({ type: 'caught-up' }),
  ]);

  await w.holdTopics(true);
  await w.send({
    messages: [
      w.post('GENGINEERING', 1_001, 'Rollout options updated', {
        parent: w.post('GENGINEERING', 1000, 'Rollout options'),
      }),
    ],
  });
  await w.wait(
    'genuine input work parks at the liveness gate',
    () =>
      w.rows(
        "SELECT id FROM jobs WHERE type='topics.assign' AND state='blocked'",
      ).length || undefined,
  );
  expect(calls).toBe(before[0]);
  expect((await detail()).assignments).toHaveLength(2);
  await w.holdTopics(false);
  await w.wait(
    'parked work resumes on reopen',
    () => calls === before[0]! + 1 || undefined,
  );

  await w.holdTopics(true);
  await w.access('GENGINEERING', false, 2);
  expect((await detail()).assignments.map(({ address }) => address)).toEqual([
    mapped,
  ]);
  expect(await w.signals(inferred)).toEqual([]);
  expect(
    (
      await client.createTopic({ body: createBody, identity: 'create-launch' })
    ).assignments.map(({ address }) => address),
  ).toEqual([mapped]);
  await w.holdTopics(false);
  await w.access('GENGINEERING', true, 3);

  const other = await client.createTopic({
    body: { name: 'Docs', description: '', weightOverride: 'high' },
  });
  expect(other.description).toBe('');
  const otherParams = { topicId: other.id };
  const archived = await client.archiveTopic({
    params: otherParams,
    body: { revision: other.revision },
  });
  expect(archived).toMatchObject({
    status: 'archived',
    computedWeight: 'low',
    effectiveWeight: 'high',
  });
  expect(
    (
      await client.setConversationTopic({
        params: { address: mapped },
        body: { topicId: other.id, choice: 'add' },
      })
    ).belongs,
  ).toBe(true);
  expect(await w.signals(mapped)).toHaveLength(2);
  const movedMapping = await client.updateTopicMapping({
    params: { ...params, mappingId: mapping.mapping.id },
    body: { revision: lighter.revision, target: engineering },
  });
  expect(movedMapping.mapping).toMatchObject({
    id: mapping.mapping.id,
    target: engineering,
  });
  await client.deleteTopicMapping({
    params: { ...params, mappingId: mapping.mapping.id },
    body: { revision: movedMapping.revision },
  });
  const cleared = await client.updateTopic({
    params,
    body: { revision: (await detail()).revision, description: '' },
  });
  expect(cleared.description).toBe('');
  expect((await w.request('/v1/topics/' + first.id)).body).toEqual(
    topicDetail.parse((await w.request('/v1/topics/' + first.id)).body),
  );
  const merged = await client.mergeTopic({
    params,
    body: {
      revision: cleared.revision,
      sourceTopicId: other.id,
      sourceRevision: archived.revision,
    },
  });
  expect(merged).toMatchObject({
    name: 'Launch',
    description: '',
    effectiveWeight: 'high',
  });
  expect(await list()).toHaveLength(1);
  expect((await client.getTopic({ params: otherParams, query: {} })).id).toBe(
    first.id,
  );
  await client.deleteTopic({ params, body: { revision: merged.revision } });
  expect(await list()).toEqual([]);
  expect((await w.request('/v1/conversations/' + mapped)).status).toBe(200);
}, 40_000);

test('keeps a permitted survivor model proof across merge refresh without republishing membership', async () => {
  const release = Promise.withResolvers<void>();
  let holding = false;
  let admitted = false;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    async (turn) => {
      if (holding) {
        admitted = true;
        await release.promise;
      }
      return {
        judgments: turn.topics.map(({ id, name }) => {
          const belongs = turn.conversation.includes(name + ' work');
          return {
            topicId: id,
            belongs,
            reason: belongs ? 'Work decision' : 'Unrelated',
            supportingMessageIds: belongs ? [turn.messageIds[0]] : [],
          };
        }),
      };
    },
  );
  try {
    await w.places([
      ['CA', 'channel'],
      ['GB', 'private-channel'],
    ]);
    const [a, b] = await w.send({
      messages: [
        w.post('CA', 0, 'Alpha work'),
        w.post('GB', 1000, 'Beta work'),
      ],
    });
    const aa = await w.address(a!),
      ba = await w.address(b!);
    const { client } = w;
    const alpha = await client.createTopic({
      body: { name: 'Alpha', description: 'Alpha description' },
    });
    const beta = await client.createTopic({
      body: { name: 'Beta', description: 'Beta description' },
    });
    const params = { topicId: alpha.id };
    const detail = () => client.getTopic({ params, query: {} });
    await w.wait(
      'initial model decisions settle',
      async () =>
        (((await w.signals(aa)) as unknown[]).length === 1 &&
          ((await w.signals(ba)) as unknown[]).length === 1) ||
        undefined,
    );
    const transitionCount = () =>
      w.rows(
        "SELECT position FROM change_log WHERE subject_id = ? AND kind IN ('topic.membership.added','topic.membership.removed')",
        alpha.id,
      ).length;
    expect(transitionCount()).toBe(1);
    holding = true;
    const survivor = await client.mergeTopic({
      params,
      body: {
        revision: alpha.revision,
        sourceTopicId: beta.id,
        sourceRevision: beta.revision,
      },
    });
    expect(survivor.description).toBe('Alpha description');
    await w.wait(
      'survivor refresh at the model barrier',
      () => admitted || undefined,
    );
    expect(
      (await detail()).assignments.map(({ address, decision }) => [
        address,
        decision.winningBasis?.stale,
      ]),
    ).toEqual([[aa, true]]);
    expect(await w.signals(aa)).toEqual([
      { topicId: alpha.id, effectiveWeight: 'low', relationship: [] },
    ]);
    expect(await w.signals(ba)).toEqual([]);
    release.resolve();
    await w.wait(
      'survivor proof is fresh',
      async () =>
        (await detail()).assignments[0]?.decision.winningBasis?.stale ===
          false || undefined,
    );
    expect(transitionCount()).toBe(1);
  } finally {
    release.resolve();
  }
}, 30_000);

test('the latest scoped choice wins on conversation merge and each original scope returns on split', async () => {
  const w = await outcomeWalkthrough((turn) =>
    turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined,
  );
  await w.places([
    ['CSCOPEA', 'channel'],
    ['CSCOPEB', 'channel'],
  ]);
  const [a, b] = await w.send({
    messages: [
      w.post('CSCOPEA', 0, 'First'),
      w.post('CSCOPEB', 1000, 'Second'),
    ],
  });
  const aa = await w.address(a!),
    ba = await w.address(b!);
  const { client } = w;
  const topic = await client.createTopic({ body: { name: 'Docs' } });
  const choice = (address: string, action: 'add' | 'remove') =>
    client.setConversationTopic({
      params: { address },
      body: { topicId: topic.id, choice: action },
    });
  const decision = async (address: string) =>
    (await client.listConversationTopics({ params: { address } })).decisions[0];
  await choice(aa, 'add');
  await choice(ba, 'remove');
  await w.merge(a!, b!);
  const merged = await w.address(a!);
  expect(await decision(merged)).toMatchObject({
    belongs: false,
    winningBasis: { coveredMessageIds: [b!] },
    otherBases: [{ coveredMessageIds: [a!] }],
  });
  await w.split(a!, [b!]);
  const aa2 = await w.address(a!),
    ba2 = await w.address(b!);
  expect(await decision(aa2)).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [a!] },
  });
  expect(await decision(ba2)).toMatchObject({
    belongs: false,
    winningBasis: { coveredMessageIds: [b!] },
  });
  await w.merge(a!, b!);
  await choice(await w.address(a!), 'add');
  await w.split(a!, [b!]);
  expect(await decision(await w.address(a!))).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [a!] },
  });
  expect(await decision(await w.address(b!))).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [b!] },
  });
}, 30_000);

test('topic mappings require authoritative cross-source work-item and account evidence', async () => {
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    ({ conversation, topics, messageIds }) => ({
      judgments: topics.map(({ id, name }) => {
        const belongs =
          name === 'Second customer' &&
          conversation.includes('Customer escalation');
        return {
          topicId: id,
          belongs,
          reason: belongs ? 'Customer discussion' : 'Unrelated',
          supportingMessageIds: belongs ? [messageIds[0]] : [],
        };
      }),
    }),
    ['synthetic-linear', 'synthetic-pylon'],
  );
  const linear = 'synthetic-linear',
    pylon = 'synthetic-pylon';
  const issue = { sourceId: linear, identifier: 'native-issue-1' };
  const ticket = { sourceId: pylon, identifier: 'ticket-1' };
  const oldAccount = { sourceId: pylon, identifier: 'account-1' };
  const newAccount = { sourceId: pylon, identifier: 'account-2' };
  const version = (sequence: number) => ({
    kind: 'snapshot' as const,
    sequence,
  });
  const visibility = { viewer: groupingViewer };
  const item = (subject: typeof issue, title: string) => ({
    ...subject,
    title,
    visibility,
    sourceVersion: version(1),
    link: null,
    state: 'open',
    assignee: null,
    requestedActors: [],
  });
  const grouping = (subject: typeof oldAccount, name: string) => ({
    sourceId: subject.sourceId,
    subject,
    subjectKind: 'grouping' as const,
    visibility,
    factKey: 'identity',
    sourceVersion: version(1),
    assertion: {
      state: 'asserted' as const,
      value: { kind: 'topic-grouping' as const, name },
    },
  });
  const link = (
    subject: typeof issue,
    target: typeof oldAccount,
    throughTicket?: typeof ticket,
    sequence = 1,
  ) => ({
    sourceId: subject.sourceId,
    subject,
    subjectKind: 'work-item' as const,
    factKey: 'account',
    visibility,
    sourceVersion: version(sequence),
    assertion: {
      state: 'asserted' as const,
      value: {
        kind: 'work-item-topic-link' as const,
        targetKind: 'grouping' as const,
        target,
        ...(throughTicket && { throughTicket }),
      },
    },
  });
  await w.places([
    ['CENGINEERING', 'channel'],
    ['COTHER', 'channel'],
  ]);
  const message = w.post('CENGINEERING', 0, 'Issue linked in engineering');
  message.markup!.references = [
    {
      position: 0,
      namespace: 'linear',
      identifier: 'WORK-101',
      label: null,
      nativeEvent: null,
      resolution: 'unresolved',
    },
  ];
  const bare = w.post('COTHER', 1000, 'No authoritative resolution');
  bare.markup!.references = message.markup!.references;
  const [a, b] = await w.send({
    messages: [message, bare],
    workItems: [
      item(issue, 'Engineer discussion'),
      item(ticket, 'Customer ticket'),
    ],
    evidence: [
      grouping(oldAccount, 'First account'),
      grouping(newAccount, 'Second account'),
    ],
  });
  const addr = await w.address(a!),
    unresolved = await w.address(b!);
  const groups = w.rows<{ id: string; subject_identifier: string }>(
    "SELECT id,subject_identifier FROM source_evidence WHERE subject_kind='grouping' AND current=1",
  );
  const { client } = w;
  const first = await client.createTopic({ body: { name: 'First customer' } });
  const second = await client.createTopic({
    body: { name: 'Second customer' },
  });
  for (const [topic, native] of [
    [first, oldAccount],
    [second, newAccount],
  ] as const)
    await client.addTopicMapping({
      params: { topicId: topic.id },
      body: {
        revision: topic.revision,
        target: {
          sourceId: pylon,
          kind: 'grouping',
          id: groups.find(
            (row) => row.subject_identifier === native.identifier,
          )!.id,
        },
      },
    });
  await w.wait(
    'initial cross-source evaluations settle',
    () => topicStates(w).length === 0 || undefined,
  );
  const tail = w.rows<{ id: number }>('SELECT max(id) AS id FROM jobs')[0]!.id;
  const ids = async (address: string) =>
    ((await w.signals(address)) as { topicId: string }[]).map(
      ({ topicId }) => topicId,
    );
  expect(await ids(addr)).toEqual([]);
  await w.send({
    evidence: [
      {
        sourceId: linear,
        subject: issue,
        subjectKind: 'work-item',
        factKey: 'resolved-reference',
        visibility,
        sourceVersion: version(1),
        assertion: {
          state: 'asserted',
          value: {
            kind: 'resolved-work-item-reference',
            position: 0,
            reference: { namespace: 'linear', identifier: 'WORK-101' },
            message: {
              sourceId: message.sourceId,
              identifier: message.identifier,
            },
          },
        },
      },
      link(issue, oldAccount, ticket),
    ],
  });
  expect(await ids(addr)).toEqual([]);
  await w.send({ evidence: [link(ticket, oldAccount)] });
  expect(await ids(addr)).toEqual([first.id]);
  expect(topicMemberChanges(w, first.id)).toMatchObject([
    { kind: 'topic.membership.added', row: 'r-' + addr },
  ]);
  expect(await ids(unresolved)).toEqual([]);
  await w.send({
    evidence: [
      link(issue, newAccount, ticket, 2),
      link(ticket, newAccount, undefined, 2),
    ],
  });
  expect(await ids(addr)).toEqual([second.id]);
  expect(topicMemberChanges(w, first.id)).toMatchObject([
    { kind: 'topic.membership.added' },
    { kind: 'topic.membership.removed', row: 'r-' + addr },
  ]);
  expect(topicMemberChanges(w, second.id)).toMatchObject([
    { kind: 'topic.membership.added', row: 'r-' + addr },
  ]);
  await w.send({
    evidence: [
      {
        ...link(ticket, newAccount, undefined, 3),
        assertion: { state: 'withdrawn' },
      },
    ],
  });
  // With the account assertion withdrawn, content can still supply an independent judgment.
  await w.send({
    messages: [
      w.edit(
        message,
        {
          ...message,
          markup: { ...message.markup!, text: 'Customer escalation' },
        },
        4,
      ),
    ],
  });
  await w.wait(
    'Curtis receives model fallback, not the withdrawn account proof',
    async () => {
      const { decisions } = await client.listConversationTopics({
        params: { address: addr },
      });
      const decision = decisions.find(({ topicId }) => topicId === second.id);
      return decision?.winningBasis?.kind === 'model' && decision.belongs
        ? decision
        : undefined;
    },
  );
  expect(await ids(addr)).toEqual([second.id]);
  const neither = await w.wait(
    'another pasted reference gets a negative judgment without any mapping',
    async () => {
      const { decisions } = await client.listConversationTopics({
        params: { address: unresolved },
      });
      return decisions.length === 2 ? decisions : undefined;
    },
  );
  expect(
    neither.every((d) => !d.belongs && d.winningBasis?.kind === 'model'),
  ).toBe(true);
  expect(await ids(unresolved)).toEqual([]);
  const followups = w.rows<{ type: string; address: string | null }>(
    "SELECT type, json_extract(payload, '$.address') AS address FROM jobs WHERE id > ? AND type LIKE 'topics.%'",
    tail,
  );
  expect(followups.length).toBeGreaterThan(0);
  expect(followups).toEqual(
    followups.map(() => ({ type: 'topics.assign', address: addr })),
  );
}, 30_000);

const noAutomaticJoin = (turn: ModelTurn) =>
  turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined;
const topicWalkthrough = (
  judge?: (turn: TopicTurn) => unknown | Promise<unknown>,
) =>
  outcomeWalkthrough(
    noAutomaticJoin,
    undefined,
    undefined,
    groupingViewer,
    judge,
  );
const judgeTopics = (
  turn: TopicTurn,
  belongs: (name: string) => boolean,
  reason = 'Scripted assigned',
) => ({
  judgments: turn.topics.map(({ id, name }) => ({
    topicId: id,
    belongs: belongs(name),
    reason,
    supportingMessageIds: belongs(name) ? [turn.messageIds[0]] : [],
  })),
});
const topicMemberChanges = (
  w: Awaited<ReturnType<typeof topicWalkthrough>>,
  topic: string,
) =>
  w.rows<{ kind: string; position: number; row: string }>(
    "SELECT kind, position, json_extract(data,'$.row') AS row FROM change_log WHERE subject_id = ? AND kind IN ('topic.membership.added','topic.membership.removed') ORDER BY position",
    topic,
  );
const topicDetailFor = (
  w: Awaited<ReturnType<typeof topicWalkthrough>>,
  topicId: string,
) => w.client.getTopic({ params: { topicId }, query: {} });
const topicStates = (w: Awaited<ReturnType<typeof topicWalkthrough>>) =>
  w.rows(
    "SELECT id FROM jobs WHERE type LIKE 'topics.%' AND state IN ('pending','running','blocked')",
  );

test('ordinary source edits and unchanged topic scans do not enqueue row work or call the judge again', async () => {
  const calls: TopicTurn[] = [];
  const w = await topicWalkthrough((turn) => {
    calls.push(turn);
    return judgeTopics(turn, () => turn.conversation.includes('Rollout'));
  });
  const revision = (sequence: number) => ({
    kind: 'snapshot' as const,
    sequence,
  });
  const item = (identifier: string) => ({
    ...w.identity(identifier),
    title: identifier,
    visibility: { viewer: groupingViewer },
    sourceVersion: revision(1),
    link: null,
    state: 'open',
    assignee: null,
    requestedActors: [],
  });
  await w.places([
    ['CROLLOUT', 'channel'],
    ['CRANDOM', 'channel'],
  ]);
  const original = w.post('CROLLOUT', 0, 'Rollout options');
  const unrelated = item('unmapped-work-item');
  const [a, b] = await w.send({
    messages: [original, w.post('CRANDOM', 1_000, 'Unrelated notes')],
    workItems: [item('mapped-work-item'), unrelated],
    evidence: [
      {
        sourceId: groupingSource,
        subject: w.identity(unrelated.identifier),
        subjectKind: 'work-item',
        factKey: 'discussion',
        visibility: { viewer: groupingViewer },
        sourceVersion: revision(1),
        assertion: {
          state: 'asserted',
          value: {
            kind: 'work-item-discussion',
            place: w.identity('CROLLOUT'),
          },
        },
      },
    ],
  });
  const address = await w.address(a!);
  const other = await w.address(b!);
  const topic = await w.client.createTopic({ body: { name: 'Launch' } });
  const target = w.rows<{ id: string }>(
    "SELECT id FROM source_work_items WHERE identifier = 'mapped-work-item'",
  )[0]!;
  await w.client.addTopicMapping({
    params: { topicId: topic.id },
    body: {
      revision: topic.revision,
      target: {
        kind: 'work_item',
        sourceId: groupingSource,
        id: target.id,
      },
    },
  });
  const idle = (reason: string) =>
    w.wait(reason, () => topicStates(w).length === 0 || undefined);
  const jobs = (kind: string) =>
    w
      .rows<{ id: number }>(
        'SELECT id FROM jobs WHERE type = ? ORDER BY id',
        kind,
      )
      .map(({ id }) => id);
  await idle('both initial topic evaluations settle');
  expect(calls.map(({ messageIds }) => messageIds)).toEqual(
    expect.arrayContaining([[a], [b]]),
  );
  expect(await w.signals(address)).toMatchObject([{ topicId: topic.id }]);
  expect(await w.signals(other)).toEqual([]);
  const assignmentJobs = jobs('topics.assign');
  const scanJobs = jobs('topics.scan');
  const called = calls.length;
  const evidence = topicMemberChanges(w, topic.id);

  await w.send({
    workItems: [{ ...unrelated, state: 'closed', sourceVersion: revision(2) }],
  });
  await w.send({
    places: [
      {
        ...w.identity('CROLLOUT'),
        type: 'channel',
        name: 'renamed rollout',
        sourceVersion: revision(2),
        link: null,
      },
    ],
  });
  await idle('ordinary source work settles');
  expect(jobs('topics.scan')).toEqual(scanJobs);
  expect(jobs('topics.assign')).toEqual(assignmentJobs);
  expect(calls).toHaveLength(called);
  expect(topicMemberChanges(w, topic.id)).toEqual(evidence);

  for (const history of [false, true]) {
    await w.scanTopics(history);
    await idle(history ? 'history pass settles' : 'explicit scan settles');
    expect(jobs('topics.assign')).toEqual(assignmentJobs);
    expect(calls).toHaveLength(called);
  }
  expect(jobs('topics.scan')).toHaveLength(scanJobs.length + 2);
  await w.retryTopic(address);
  await idle('duplicate row obligation settles');
  expect(jobs('topics.assign')).toHaveLength(assignmentJobs.length + 1);
  expect(calls).toHaveLength(called);

  await w.send({
    messages: [
      w.edit(original, {
        ...original,
        markup: { ...original.markup!, text: 'Rollout decision' },
      }),
    ],
  });
  await idle('a genuine message edit settles');
  expect(calls.slice(called).map(({ messageIds }) => messageIds)).toEqual([
    [a],
  ]);
  expect(await w.signals(address)).toMatchObject([{ topicId: topic.id }]);
  expect(topicMemberChanges(w, topic.id).slice(evidence.length)).toMatchObject([
    { kind: 'topic.membership.removed', row: 'r-' + address },
    { kind: 'topic.membership.added', row: 'r-' + address },
  ]);
}, 30_000);

test('Enzo archives Following-only Hiring and keeps its low-weight assignment', async () => {
  const w = await topicWalkthrough((turn) => judgeTopics(turn, () => true));
  await w.places([['CHIRING', 'channel']]);
  const [id] = await w.send({
    messages: [w.post('CHIRING', 0, 'Panel schedule')],
  });
  const address = await w.address(id!);
  const hiring = await w.client.createTopic({
    body: { name: 'Hiring', status: 'upcoming', relationship: ['following'] },
  });
  expect(hiring).toMatchObject({
    relationship: ['following'],
    computedWeight: 'low',
    effectiveWeight: 'low',
  });
  await w.wait(
    'Hiring membership commits',
    async () => (await topicDetailFor(w, hiring.id)).assignments[0],
  );
  const archived = await w.client.archiveTopic({
    params: { topicId: hiring.id },
    body: { revision: hiring.revision },
  });
  expect(archived).toMatchObject({
    status: 'archived',
    relationship: ['following'],
    computedWeight: 'low',
    effectiveWeight: 'low',
    assignments: [
      { address, decision: { belongs: true, winningBasis: { kind: 'model' } } },
    ],
  });
  expect(await w.signals(address)).toEqual([
    { topicId: hiring.id, effectiveWeight: 'low', relationship: ['following'] },
  ]);
  expect(topicMemberChanges(w, hiring.id).map(({ kind }) => kind)).toEqual([
    'topic.membership.added',
  ]);
});

test('removing a historical Docs mapping withdraws only Docs across REST, signals, replay and the log', async () => {
  const w = await topicWalkthrough((turn) => judgeTopics(turn, () => false));
  await w.places([['CDOCS', 'channel']]);
  const [id] = await w.send({
    messages: [w.post('CDOCS', 0, 'Reference notes')],
  });
  const address = await w.address(id!);
  const docs = await w.client.createTopic({ body: { name: 'Docs' } });
  const mcp = await w.client.createTopic({ body: { name: 'MCP' } });
  const checkpoint = w.checkpoint();
  const serviceEvents = () => w.topicEvents(checkpoint);
  const target = (
    await w.client.listTopicMappingOptions({ query: { kind: 'slack-channel' } })
  ).options[0]!.target;
  const mapping = await w.client.addTopicMapping({
    params: { topicId: docs.id },
    body: { revision: docs.revision, target },
  });
  await w.client.setConversationTopic({
    params: { address },
    body: { topicId: mcp.id, choice: 'add' },
  });
  const [added] = await w.wait('historical Docs proof published', () => {
    const changes = topicMemberChanges(w, docs.id);
    return changes.length ? changes : undefined;
  });
  expect(added).toMatchObject({
    kind: 'topic.membership.added',
    row: 'r-' + address,
  });
  const historicalProofs = () =>
    w.rows(
      "SELECT address FROM personal_topic_bases WHERE topic_id = ? AND origin_key != 'model'",
      docs.id,
    );
  expect(historicalProofs()).toEqual([{ address }]);
  expect(serviceEvents()).toContainEqual({
    type: 'count',
    count: 0,
    viewId: 'personal-topics',
    position: added!.position,
  });
  expect((await topicDetailFor(w, docs.id)).assignments).toMatchObject([
    { address, decision: { winningBasis: { kind: 'mapping' } } },
  ]);
  expect(await w.signals(address)).toEqual(
    expect.arrayContaining([
      { topicId: docs.id, effectiveWeight: 'low', relationship: [] },
      { topicId: mcp.id, effectiveWeight: 'low', relationship: [] },
    ]),
  );
  await w.client.deleteTopicMapping({
    params: { topicId: docs.id, mappingId: mapping.mapping.id },
    body: { revision: mapping.revision },
  });
  expect((await topicDetailFor(w, docs.id)).assignments).toEqual([]);
  expect(historicalProofs()).toEqual([]);
  expect(await w.signals(address)).toEqual([
    { topicId: mcp.id, effectiveWeight: 'low', relationship: [] },
  ]);
  const changes = topicMemberChanges(w, docs.id);
  expect(changes.map(({ kind }) => kind)).toEqual([
    'topic.membership.added',
    'topic.membership.removed',
  ]);
  expect(changes[1]?.row).toBe('r-' + address);
  expect(serviceEvents()).toContainEqual({
    type: 'withdrawn',
    position: changes[1]!.position,
    early: true,
    itemRefs: [{ kind: 'topic', id: docs.id }],
  });
  await w.wait(
    'topic jobs settle after removal',
    () => topicStates(w).length === 0 || undefined,
  );
  expect(topicMemberChanges(w, docs.id)).toEqual(changes);
});

test.each(['access issue', 'disconnect', 'identity change'] as const)(
  'a source %s withdraws settled topic evidence and restart cannot restore it',
  async (mode) => {
    const w = await topicWalkthrough((turn) =>
      judgeTopics(turn, () => true, 'Withdrawable source reason'),
    );
    await w.places([['GLOSS', 'private-channel']]);
    const [id] = await w.send({
      messages: [w.post('GLOSS', 0, 'Old private topic text')],
    });
    const address = await w.address(id!);
    const body = { name: 'Private notes' };
    const identity = 'create-with-replay';
    const topic = await w.client.createTopic({ body, identity });
    await w.wait(
      'model assignment commits before losing authority',
      async () => (await topicDetailFor(w, topic.id)).assignments[0],
    );
    const checkpoint = w.checkpoint();
    await w.holdTopics(true);
    if (mode === 'access issue')
      expect(await w.sourceIssue()).toMatchObject({
        status: 200,
        body: {
          source: { health: { accessIssue: { code: 'token-revoked' } } },
        },
      });
    else if (mode === 'disconnect') {
      await w.client.disconnectSource({ params: { id: groupingSource } });
      expect((await w.client.listSources()).sources[0]?.status).toBe(
        'disconnected',
      );
    } else {
      await w.changeViewer('UOTHER');
      expect((await w.client.listSources()).sources[0]?.slackUserId).toBe(
        'UOTHER',
      );
    }
    expect((await topicDetailFor(w, topic.id)).assignments).toEqual([]);
    expect(await w.signals(address)).toEqual([]);
    const changes = topicMemberChanges(w, topic.id);
    expect(changes.map(({ kind }) => kind)).toEqual([
      'topic.membership.added',
      'topic.membership.removed',
    ]);
    const events = w.topicEvents(checkpoint);
    if (mode === 'identity change') {
      expect(events).toContainEqual({
        type: 'withdrawn',
        position: changes[1]!.position,
        early: false,
        itemRefs: [{ kind: 'topic', id: topic.id }],
      });
      // The same change withdraws this row's attention judgment. That entry
      // must not carry the global resnapshot flag, or no view could replay
      // across it.
      expect(
        w.rows<{ withdrawal: number; resnapshot: number }>(
          "SELECT withdrawal, requires_resnapshot AS resnapshot FROM change_log WHERE kind = 'attention.judgment.changed' AND withdrawal = 1 AND position > ?",
          checkpoint.position,
        ),
      ).toEqual([{ withdrawal: 1, resnapshot: 0 }]);
    } else {
      // The wider source withdrawal can require a new snapshot; it cannot
      // authorize replay over the old explanations.
      expect(events).toEqual([
        expect.objectContaining({
          type: 'snapshot-required',
          reason: 'not-replayable',
        }),
      ]);
    }
    const resumed = await w.restart();
    expect(
      (await resumed.client.createTopic({ body, identity })).assignments,
    ).toEqual([]);
    await w.wait(
      'recovered topic obligations settle',
      () => topicStates(w).length === 0 || undefined,
    );
    expect(await resumed.signals(address)).toEqual([]);
    expect(
      w.rows(
        'SELECT address FROM personal_topic_bases WHERE topic_id = ?',
        topic.id,
      ),
    ).toEqual([]);
    expect(topicMemberChanges(w, topic.id)).toEqual(changes);
  },
  30_000,
);

test('row retirement withdraws the old proof and private loss during a hold keeps the public manual choice', async () => {
  const w = await topicWalkthrough((turn) =>
    judgeTopics(
      turn,
      () => true,
      turn.conversation.includes('Private supplement')
        ? 'Private model explanation'
        : 'Public model explanation',
    ),
  );
  await w.places([
    ['CBASE', 'channel'],
    ['GSUPPLEMENT', 'private-channel'],
  ]);
  const [a, b] = await w.send({
    messages: [
      w.post('CBASE', 0, 'Public notes'),
      w.post('GSUPPLEMENT', 1000, 'Private supplement'),
    ],
  });
  const publicAddress = await w.address(a!);
  const privateAddress = await w.address(b!);
  const topic = await w.client.createTopic({ body: { name: 'Rollout' } });
  await w.wait('both original rows have standalone model proofs', async () => {
    const { assignments } = await topicDetailFor(w, topic.id);
    return assignments.length === 2 ? assignments : undefined;
  });
  await w.merge(a!, b!);
  const merged = await w.address(a!);
  expect(await w.address(b!)).toBe(merged);
  const retired = [publicAddress, privateAddress].find(
    (addr) => addr !== merged,
  )!;
  expect(await w.signals(retired)).toEqual([]);
  expect(topicMemberChanges(w, topic.id)).toContainEqual(
    expect.objectContaining({
      kind: 'topic.membership.removed',
      row: 'r-' + retired,
    }),
  );
  await w.wait('judge sees the merged row before the manual choice', async () =>
    (await topicDetailFor(w, topic.id)).assignments.find(
      ({ address, decision }) =>
        address === merged &&
        decision.winningBasis?.coveredMessageIds.includes(b!),
    ),
  );
  await w.client.setConversationTopic({
    params: { address: merged },
    body: { topicId: topic.id, choice: 'add' },
  });
  expect(
    (await topicDetailFor(w, topic.id)).assignments[0]?.decision.otherBases,
  ).toContainEqual(
    expect.objectContaining({
      kind: 'model',
      reason: 'Private model explanation',
    }),
  );
  await w.holdTopics(true);
  await w.access('GSUPPLEMENT', false, 2);
  const current = await w.address(a!);
  const { assignments } = await topicDetailFor(w, topic.id);
  expect(assignments).toHaveLength(1);
  expect(assignments[0]).toMatchObject({
    address: current,
    decision: {
      belongs: true,
      winningBasis: { kind: 'choice', coveredMessageIds: [a!] },
      otherBases: [],
    },
  });
  expect(await w.signals(current)).toEqual([
    { topicId: topic.id, effectiveWeight: 'low', relationship: [] },
  ]);
  if (merged !== current) expect(await w.signals(merged)).toEqual([]);
  expect(JSON.stringify(assignments)).not.toContain('Private');
  await w.holdTopics(false);
  await w.wait(
    'readable public choice settles independently',
    () => topicStates(w).length === 0 || undefined,
  );
  expect((await topicDetailFor(w, topic.id)).assignments).toEqual(assignments);
}, 30_000);

test.each(['delete', 'split'] as const)(
  '%s fences a late topic judge reply against the changed assignment scope',
  async (mode) => {
    let entered = false;
    const reply = Promise.withResolvers<void>();
    const w = await topicWalkthrough(async (turn) => {
      const original = mode === 'delete' || turn.messageIds.length === 2;
      if (original) {
        entered = true;
        await reply.promise;
      }
      return judgeTopics(turn, () => original, 'Obsolete in-flight proof');
    });
    try {
      await w.places([
        ['CONE', 'channel'],
        ['CTWO', 'channel'],
      ]);
      const [a, b] = await w.send({
        messages: [w.post('CONE', 0, 'One'), w.post('CTWO', 1000, 'Two')],
      });
      if (mode === 'split') await w.merge(a!, b!);
      const address = await w.address(a!);
      const topic = await w.client.createTopic({
        body: { name: 'In-flight topic' },
      });
      await w.wait(
        'model request reached provider',
        () => entered || undefined,
      );
      if (mode === 'delete')
        await w.client.deleteTopic({
          params: { topicId: topic.id },
          body: { revision: topic.revision },
        });
      else {
        expect(await w.address(b!)).toBe(address);
        await w.split(a!, [b!]);
        expect(await w.address(b!)).not.toBe(await w.address(a!));
      }
      expect(await w.signals(address)).toEqual([]);
      reply.resolve();
      await w.wait(
        'old and replacement assignment attempts settle',
        () => topicStates(w).length === 0 || undefined,
      );
      if (mode === 'delete') {
        expect(await w.request('/v1/topics/' + topic.id)).toMatchObject({
          status: 404,
        });
        expect(
          w.rows(
            'SELECT * FROM personal_topic_bases WHERE topic_id = ?',
            topic.id,
          ),
        ).toEqual([]);
      } else {
        expect((await topicDetailFor(w, topic.id)).assignments).toEqual([]);
        for (const item of [a!, b!]) {
          const address = await w.address(item);
          expect(await w.signals(address)).toEqual([]);
          expect(
            (await w.client.listConversationTopics({ params: { address } }))
              .decisions,
          ).toMatchObject([
            {
              topicId: topic.id,
              belongs: false,
              winningBasis: { kind: 'model', coveredMessageIds: [item] },
            },
          ]);
        }
      }
      expect(topicMemberChanges(w, topic.id)).toEqual([]);
    } finally {
      reply.resolve();
    }
  },
  30_000,
);

test('Launch keeps its manual choice, carries a merged mapping, and accepts a new survivor judgment', async () => {
  let merged = false;
  const captured: string[] = [];
  const w = await topicWalkthrough((turn) => {
    if (merged && turn.conversation.includes('Needs new model')) {
      captured.push(
        ...turn.topics
          .filter(({ name }) => name === 'Launch')
          .map(({ description }) => description ?? ''),
      );
      return judgeTopics(
        turn,
        (name) => name === 'Launch',
        'Surviving Launch judgment',
      );
    }
    return judgeTopics(turn, () => false);
  });
  await w.places([
    ['CMANUAL', 'channel'],
    ['CMAPPED', 'channel'],
    ['CMODEL', 'channel'],
  ]);
  const [a, b, c] = await w.send({
    messages: [
      w.post('CMANUAL', 0, 'Pinned Launch work'),
      w.post('CMAPPED', 1000, 'Channel plan'),
      w.post('CMODEL', 2000, 'Needs new model'),
    ],
  });
  const manual = await w.address(a!),
    mapped = await w.address(b!),
    inferred = await w.address(c!);
  const launch = await w.client.createTopic({
    body: { name: 'Launch', description: 'Keep Launch scope' },
  });
  const incoming = await w.client.createTopic({
    body: {
      name: 'Archive duplicate',
      description: 'Do not keep duplicate scope',
    },
  });
  const target = (
    await w.client.listTopicMappingOptions({ query: { kind: 'slack-channel' } })
  ).options.find(({ label }) => label === 'CMAPPED')!.target;
  const mapping = await w.client.addTopicMapping({
    params: { topicId: incoming.id },
    body: { revision: incoming.revision, target },
  });
  await w.client.setConversationTopic({
    params: { address: manual },
    body: { topicId: launch.id, choice: 'add' },
  });
  await w.wait(
    'both topics and model settle before merge',
    () => topicStates(w).length === 0 || undefined,
  );
  expect(await w.signals(inferred)).toEqual([]);
  merged = true;
  const survivor = await w.client.mergeTopic({
    params: { topicId: launch.id },
    body: {
      revision: launch.revision,
      sourceTopicId: incoming.id,
      sourceRevision: mapping.revision,
    },
  });
  expect(survivor.description).toBe('Keep Launch scope');
  expect(survivor.assignments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        address: manual,
        decision: expect.objectContaining({
          winningBasis: expect.objectContaining({
            kind: 'choice',
            originalTopicId: launch.id,
          }),
        }),
      }),
      expect.objectContaining({
        address: mapped,
        decision: expect.objectContaining({
          winningBasis: expect.objectContaining({
            kind: 'mapping',
            originalTopicId: incoming.id,
          }),
        }),
      }),
    ]),
  );
  expect(
    (
      await w.client.listTopicMappings({
        params: { topicId: launch.id },
        query: {},
      })
    ).mappings,
  ).toEqual([mapping.mapping]);
  await w.wait('survivor is evaluated against its own description', async () =>
    (await topicDetailFor(w, launch.id)).assignments.find(
      ({ address, decision }) =>
        address === inferred &&
        decision.winningBasis?.reason === 'Surviving Launch judgment',
    ),
  );
  expect(captured).toContain('Keep Launch scope');
  for (const address of [manual, mapped, inferred])
    expect(await w.signals(address)).toEqual([
      { topicId: launch.id, effectiveWeight: 'low', relationship: [] },
    ]);
}, 30_000);

test('unmapping a topic while checking retains To do without buying another policy decision', async () => {
  const held = Promise.withResolvers<void>();
  let checking = false;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    (turn) => ({
      judgments: turn.topics.map(({ id }) => ({
        topicId: id,
        belongs: false,
        reason: 'Only an explicit mapping assigns this topic',
        supportingMessageIds: [],
      })),
    }),
    [],
    async (turn) => {
      if (turn.triggeringReply) {
        checking = true;
        await held.promise;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id }) => ({ status: 'kept', askId: id })),
        };
      }
      const intro = turn.messages.find(
        ({ text }) => text === 'Choose a rollout size',
      );
      return {
        outstanding: intro?.author
          ? [
              {
                kind: 'decision',
                askerId: intro.author,
                introducingMessageId: intro.id,
                supportingMessageIds: [intro.id],
                text: 'Choose a rollout size',
                existingAskId: turn.prior[0]?.id ?? null,
              },
            ]
          : [],
        handled: [],
      };
    },
    undefined,
    (turn) => {
      policyCalls++;
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched: id === 'owned-decision' && askId !== null,
            messageIds: turn.messages[0] ? [turn.messages[0].id] : [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([['CROLLOUT', 'channel']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UENGINEER')],
    });
    const project = await w.client.createTopic({
      body: { name: 'Rollout', relationship: ['owner'] },
    });
    const places = await w.client.listTopicMappingOptions({
      query: { kind: 'slack-channel' },
    });
    const target = places.options.find(
      ({ label }) => label === 'CROLLOUT',
    )!.target;
    const mapping = await w.client.addTopicMapping({
      params: { topicId: project.id },
      body: { revision: project.revision, target },
    });
    const root = w.post('CROLLOUT', 1000, 'Choose a rollout size', {
      author: 'UENGINEER',
    });
    const [rootId] = await w.send({ messages: [root] });
    const itemId = 'r-' + (await w.address(rootId!));
    const params = { id: itemId };
    const read = () => w.client.getItemAttention({ params });
    const readWhenAvailable = async () => {
      try {
        return await read();
      } catch (error) {
        // A worker commit can race the REST projection's access permit.
        if (error instanceof ApiError && error.code === 'storage_unavailable')
          return undefined;
        throw error;
      }
    };
    await w.advanceWork(5_200);
    await w.wait(
      'rollout ask admitted',
      async () => (await readWhenAvailable())?.topAsk ?? undefined,
    );
    await w.advanceWork(5_200);
    await w.wait('owned rollout has a settled policy result', async () => {
      const detail = await readWhenAvailable();
      return detail?.state === 'set' && detail.attention === 'input'
        ? detail
        : undefined;
    });
    const count = policyCalls;
    const stored = () =>
      w.rows(
        'SELECT * FROM attention_unstructured_results WHERE item_id = ?',
        itemId,
      );
    const before = stored();
    expect(before).toHaveLength(1);
    await w.send({
      messages: [
        w.post('CROLLOUT', 2_000, 'What date?', {
          author: groupingViewer,
          parent: root,
        }),
      ],
    });
    await w.wait('reply check entered provider', () => checking || undefined);

    await w.client.deleteTopicMapping({
      params: { topicId: project.id, mappingId: mapping.mapping.id },
      body: { revision: mapping.revision },
    });
    await w.advanceWork(8_000);
    expect(await read()).toMatchObject({
      checking: true,
      attention: 'input',
      headline: 'Your decision on something you own',
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: true },
    ]);
    expect(stored()).toEqual(before);
    expect(policyCalls).toBe(count);

    held.resolve();
    await w.wait(
      'formal judgment uses the new topic membership after checking',
      async () => {
        const detail = await readWhenAvailable();
        return detail &&
          detail.state !== 'pending' &&
          !detail.checking &&
          detail.attention === 'watch'
          ? detail
          : undefined;
      },
    );
    await w.advanceWork(5_200);
    const refreshed = await w.wait(
      'model settles on the new inputs',
      async () => {
        const detail = await readWhenAvailable();
        return detail?.state === 'set' &&
          detail.why.model.every(({ state }) => state === 'ready')
          ? detail
          : undefined;
      },
    );
    const afterCalls = policyCalls;
    const afterModel = stored();
    const restarted = await w.restart();
    await restarted.advanceWork(40_000);
    expect(await restarted.client.getItemAttention({ params })).toEqual(
      refreshed,
    );
    expect(stored()).toEqual(afterModel);
    expect(policyCalls).toBe(afterCalls);
  } finally {
    held.resolve();
  }
}, 35_000);

test('attention SDK replays its choice, surfaces only new asks, and withholds a raced action reply', async () => {
  const captured = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  let intercept = false;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    [],
    (turn) => {
      if (turn.triggeringReply) {
        const reply = turn.messages.find(
          ({ id }) => id === turn.triggeringReply,
        );
        const answered =
          reply?.text === 'Approved'
            ? 'New decision'
            : reply?.text === 'Yes, coffee sounds good'
              ? 'Coffee?'
              : null;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id, text }) =>
              text === answered
                ? {
                    status: 'handled',
                    askId: id,
                    reason: 'answered-by-user',
                    witnessMessageIds: [turn.triggeringReply],
                  }
                : { status: 'kept', askId: id },
            ),
        };
      }
      const reminder = turn.messages.find(({ text }) => text === 'Any update?');
      return {
        outstanding: turn.messages.flatMap((message) => {
          const prior = turn.prior.find(
            ({ introducingMessageId }) => introducingMessageId === message.id,
          );
          if (
            !message.text?.startsWith('Ask: ') ||
            !message.author ||
            prior?.status === 'handled'
          )
            return [];
          return [
            {
              kind: 'decision',
              askerId: message.author,
              introducingMessageId: message.id,
              supportingMessageIds:
                reminder && message.text === 'Ask: Old decision'
                  ? [message.id, reminder.id]
                  : [message.id],
              text: message.text.slice(5),
              existingAskId: prior?.id ?? null,
            },
          ];
        }),
        handled: [],
      };
    },
    async () => {
      if (!intercept) return;
      intercept = false;
      captured.resolve();
      await publish.promise;
    },
  );
  try {
    const place = 'DMCHOICES';
    await w.places([[place, 'dm']]);
    const subject = { sourceId: groupingSource, identifier: groupingViewer };
    await w.send({
      accounts: [
        w.account(groupingViewer),
        w.account('UMANAGER'),
        w.account('UPEER'),
      ],
      evidence: [
        {
          sourceId: groupingSource,
          subject,
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject,
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    const root = w.post(place, 1_000, 'Ask: Old decision', {
      author: 'UMANAGER',
    });
    const [message] = await w.send({ messages: [root] });
    const params = { id: 'r-' + (await w.address(message!)) };
    const read = () =>
      w.client.getItemAttention({
        params,
        query: { includeChoiceState: 'true' },
      });
    await w.advanceWork(5_200);
    const initial = await w.wait('old manager ask admitted', async () => {
      const detail = await read();
      return detail.state !== 'pending' && detail.attention === 'input'
        ? detail
        : undefined;
    });
    expect(await w.client.getSettings()).toEqual({ openDwellThresholdMs: 500 });
    const body = { scopeVersion: initial.scopeVersion };
    await expect(
      w.client.openItem({
        params,
        body: { ...body, reason: 'dwell', dwellMs: 499 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    const mute = { params, body, identity: 'emitted-mute' };
    const muted = await w.client.muteItem(mute);
    expect(muted.items[0]).toMatchObject({
      suppressed: true,
      attention: 'none',
      topAsk: { text: 'Old decision' },
    });
    expect(await w.client.muteItem(mute)).toEqual(muted);
    expect(await w.client.getItemAttention({ params })).not.toHaveProperty(
      'activeChoice',
    );
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    const after = (delta: number) =>
      muted.items[0]!.lastOpenedAt! - root.sourceTime + 1_000 + delta;
    const [reminderId] = await w.send({
      messages: [
        w.post(place, after(1), 'Any update?', {
          author: 'UMANAGER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    await w.wait(
      'reminder admitted as evidence for the existing ask',
      () =>
        w.rows(
          `SELECT a.ask_id FROM attention_asks a JOIN attention_ask_support s
         ON a.viewer_id=s.viewer_id AND a.ask_id=s.ask_id
         WHERE a.text='Old decision' AND s.owner_ordinal=0 AND s.role='supporting' AND s.material_ref=?`,
          'source-message:' + reminderId,
        )[0],
    );
    expect(await read()).toMatchObject({
      suppressed: true,
      breakthrough: null,
      topAsk: { id: initial.topAsk?.id, text: 'Old decision' },
    });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    await w.send({
      messages: [
        w.post(place, after(5_300), 'Ask: New decision', {
          author: 'UMANAGER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    await w.wait('new manager ask breaks through', async () => {
      const detail = await read();
      return detail.breakthrough ? detail : undefined;
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      {
        itemId: params.id,
        attention: 'input',
        topAsk: { text: 'New decision' },
        oldestAskSince: root.sourceTime + after(5_300) - 1_000,
      },
    ]);
    const reply = w.post(place, after(10_600), 'Approved', {
      author: groupingViewer,
      parent: root,
    });
    await w.send({ messages: [reply] });
    await w.advanceWork(5_200);
    const remuted = await w.wait(
      'accepted source reply clears only the new ask',
      async () => {
        const detail = await read();
        return detail.suppressed &&
          detail.topAsk?.text === 'Old decision' &&
          detail.lastOpenedAt === reply.sourceTime
          ? detail
          : undefined;
      },
    );
    await w.send({ messages: [reply] });
    expect(
      w.rows("select occurred_at from attention_actions where kind='reply'"),
    ).toEqual([{ occurred_at: reply.sourceTime }]);
    expect(remuted.attention).toBe('none');
    await w.send({
      messages: [
        w.post(place, after(16_000), 'Ask: Coffee?', {
          author: 'UPEER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    const peer = await w.wait('peer invitation surfaces at watch', async () => {
      const detail = await read();
      return detail.breakthrough && detail.topAsk?.text === 'Coffee?'
        ? detail
        : undefined;
    });
    expect(peer).toMatchObject({ attention: 'watch', importance: 'high' });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    const coffeeReply = w.post(
      place,
      after(22_000),
      'Yes, coffee sounds good',
      {
        author: groupingViewer,
        parent: root,
      },
    );
    await w.send({ messages: [coffeeReply] });
    await w.advanceWork(5_200);
    const afterCoffee = await w.wait(
      'answer clears only the coffee invitation',
      async () => {
        const detail = await read();
        return detail.suppressed &&
          detail.topAsk?.text === 'Old decision' &&
          detail.lastOpenedAt === coffeeReply.sourceTime
          ? detail
          : undefined;
      },
    );
    expect(afterCoffee).toMatchObject({
      activeChoice: { actionId: muted.actionId },
      breakthrough: null,
      attention: 'none',
    });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    intercept = true;
    const open = {
      params,
      body: { ...body, reason: 'dwell', dwellMs: 500 } as const,
      identity: 'raced-open',
    };
    const result = w.client.openItem(open).catch((error: unknown) => error);
    await w.wait(
      'action committed before publication',
      () =>
        w.rows("select 1 from attention_actions where method='dwell'").length ||
        undefined,
    );
    await captured.promise;
    await w.access(place, false, 2);
    publish.resolve();
    expect(await result).toMatchObject({ status: 404, code: 'not_found' });
    await expect(w.client.openItem(open)).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    expect(
      w.rows("select 1 from attention_actions where method='dwell'"),
    ).toHaveLength(1);
  } finally {
    publish.resolve();
  }
}, 60_000);
