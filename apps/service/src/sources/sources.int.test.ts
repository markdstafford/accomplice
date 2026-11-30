import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Sqlite from 'better-sqlite3';
import {
  ApplicationDatabase,
  MemorySecretStore,
  type SecretStore,
} from '@accomplice/store';
import {
  lockSourceIdentity,
  type OriginalsRequest,
  type OriginalsResult,
} from '@accomplice/sources';
import {
  createSlackReadTransport,
  requiredUserScopes,
  type SlackReadTransport,
  type SlackReadRequest,
} from '@accomplice/source-slack';
import { source, slackSubmitResult, type Source } from '@accomplice/contract';
import { afterEach, expect, test, vi } from 'vitest';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic protocol fixture; not a runtime edge.
import {
  fakeSlack,
  pair,
} from '../../../../packages/source-slack/test/fake-slack/index.js';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic fixture.
import { syntheticHistory } from '../../../../packages/source-slack/test/fixtures/history.js';

const dist = (filename: string) =>
  new URL('../../dist/' + filename, import.meta.url).href;
const { buildApp } = (await import(
  /* @vite-ignore */ dist('app.js')
)) as typeof import('../app.js');
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ dist('database-client.js')
)) as typeof import('../database-client.js');
const { ManagedSecrets } = (await import(
  /* @vite-ignore */ dist('managed-secrets.js')
)) as typeof import('../managed-secrets.js');
const { SourceCoordinator } = (await import(
  /* @vite-ignore */ dist('sources/coordinator.js')
)) as typeof import('./coordinator.js');
const { readSettings } = (await import(
  /* @vite-ignore */ dist('settings.js')
)) as typeof import('../settings.js');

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
  const barePost = Worker.prototype.postMessage;
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
    this: Worker,
    request,
    transfer,
  ) {
    checkSafe(JSON.stringify(request));
    return barePost.call(this, request, transfer);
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
    afterRead,
  }: {
    start?: boolean;
    collect?: boolean;
    history?: boolean;
    afterRead?: (...args: Parameters<SlackReadTransport>) => Promise<void>;
  } = {}) {
    const read = createSlackReadTransport(
      (slot) => slots.get(slot),
      slack.send,
    );

    const database = new DatabaseWorker(
      {
        filename,
        composition: 'development',
        ...(history ? { slackHistoryTestSpeed: 1000 } : {}),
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
    const sources = new SourceCoordinator(
      database,
      secrets,
      slack.validate,
      now,
      (event) => events.push(JSON.stringify(event)),
    );
    const app = buildApp({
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
    if (start) sources.start();
    let closed = false;
    const stop = async () => {
      if (closed) return;
      closed = true;
      sources.beginDrain();
      secrets.beginDrain();
      await app.close();
      await sources.close();
      await secrets.close();
      await database.close();
    };
    cleanups.push(stop);
    const request = async (
      url: string,
      method: 'POST' | 'GET' | 'PUT' = 'GET',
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
  await vi.waitFor(() =>
    expect(
      f.events.some(
        (event) =>
          event.includes('"trigger":"retry"') &&
          event.includes('"outcome":"needs-attention"'),
      ),
    ).toBe(true),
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
  await vi.waitFor(() =>
    expect(
      f.events.some(
        (event) =>
          event.includes('"trigger":"retry"') &&
          event.includes('"outcome":"verified"'),
      ),
    ).toBe(true),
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
  await vi.waitFor(() =>
    expect(
      f.events.some(
        (event) =>
          event.includes('"trigger":"startup"') &&
          event.includes('"outcome":"check-deferred"'),
      ),
    ).toBe(true),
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
  await vi.waitFor(() =>
    expect(
      f.events.some(
        (event) =>
          event.includes('"trigger":"retry"') &&
          event.includes('"outcome":"verified"'),
      ),
    ).toBe(true),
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
  const db = new Sqlite(f.filename);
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
  const store = new Sqlite(f.filename);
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

const historySettleTimeoutMs = 45_000;
const historyTestTimeoutMs = historySettleTimeoutMs + 20_000;

async function waitForHistory(list: () => Promise<Source[]>, sourceId: string) {
  // Known gaps can coexist with Loading until the remaining windows settle.
  return vi.waitFor(
    async () => {
      const row = (await list()).find(({ id }) => id === sourceId);
      expect(['complete', 'limited']).toContain(row?.health.history.status);
      return row!;
    },
    {
      timeout: historySettleTimeoutMs,
      message: 'Waiting for terminal Slack history',
    },
  );
}

type ProcessResult = { status: number; body?: unknown };
async function launchHistory(
  f: Awaited<ReturnType<typeof fixture>>,
  hold = false,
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
  type Event =
    | { kind: 'ready' }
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
      case 'held':
        signalHeld(message.request);
        break;
      case 'result':
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        break;
      case 'slack': {
        void (async () => {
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
  });
  await Promise.race([
    ready,
    exited.then(() => {
      throw new Error('History fixture exited before startup');
    }),
  ]);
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
    method: 'GET' | 'POST' = 'GET',
    payload?: object,
  ) =>
    exchange({
      op: 'request',
      url,
      method,
      payload,
      identity: randomUUID(),
    }) as Promise<ProcessResult>;
  return {
    held,
    stop,
    request,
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
  f.slack.history.override = (method) => {
    if (method === 'conversations.history' && !throttled) {
      throttled = true;
      return {
        status: 429,
        retryAfter: '1',
        body: { ok: false, error: 'ratelimited' },
      };
    }
  };
  const client = await launchHistory(f, true);
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  expect(saved.health.history).toMatchObject({
    status: 'loading',
    completed: 0,
    unit: 'places',
  });
  await vi.waitFor(
    async () => {
      const row = (await client.list())[0]!;
      expect(row.health.history).toMatchObject({
        status: 'loading',
        total: 12,
        completed: 0,
      });
      expect(row.health.rateLimitDelay?.retryAt).toBeGreaterThan(Date.now());
    },
    { timeout: 10_000, interval: 10 },
  );
  const request = await client.held;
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
  const finished = await waitForHistory(restarted.list, saved.id);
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
      'SELECT count(*) AS count FROM source_evidence WHERE current=1',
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
  const baselineFinished = await waitForHistory(fresh.list, baselineSource.id);
  expect(baselineFinished.health.history.status).toBe('complete');
  expect(normalizedRows(baseline.filename)).toEqual(afterCrashRows);
  expect(recordChanges(baseline.filename)).toEqual(afterCrashChanges);
}, 120_000);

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
  connected((await client.request(tokens, 'POST', pair)).body);
  await vi.waitFor(
    async () =>
      expect((await client.list())[0]?.health.history.status).toBe('limited'),
    { timeout: 8000, interval: 30 },
  );
  const state = (await client.list())[0]!.health.history;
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
}, 12000);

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
  let release: () => void = () => {};
  let first = true;
  let entered = false;
  const client = await f.restart({
    history: true,
    async afterRead(request) {
      if (!first || request.method !== 'conversations.history') return;
      first = false;
      await new Promise<void>((resolve) => {
        release = resolve;
        entered = true;
      });
    },
  });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  await vi.waitFor(() => expect(entered).toBe(true), {
    timeout: 2500,
    interval: 10,
  });
  await client.request(route(saved.id, 'disconnect'), 'POST');
  release();
  await vi.waitFor(
    () => {
      const states = query(
        f.filename,
        `SELECT j.state FROM jobs j JOIN slack_history_page p ON p.job_id=j.id WHERE p.phase='history'`,
      );
      expect(states).toEqual([{ state: 'blocked' }]);
    },
    { timeout: 2500, interval: 10 },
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
  await vi.waitFor(
    async () =>
      expect((await client.list())[0]?.health.history.status).toBe('complete'),
    { timeout: 5000, interval: 40 },
  );
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM slack_history_run'),
  ).toEqual([{ count: 1 }]);
  expect(
    f.slack.historyCalls.filter(
      ({ method }) => method === 'users.conversations',
    ),
  ).toHaveLength(1);
}, 8500);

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
    { timeout: 2500, interval: 10 },
  );
  f.slack.history.override = () => undefined;
  expect(
    await client.request(route(saved.id, 'recheck'), 'POST'),
  ).toMatchObject({ status: 200 });
  await vi.waitFor(
    async () =>
      expect((await client.list())[0]?.health).toMatchObject({
        accessIssue: null,
        live: { status: 'not-started' },
        history: { status: 'complete' },
      }),
    { timeout: 5000, interval: 40 },
  );
}, 8500);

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
  await vi.waitFor(
    async () =>
      expect((await client.list())[0]?.health.history.status).toBe('complete'),
    { timeout: 4000, interval: 25 },
  );
  const saved = (await client.list())[0]!;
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
}, 6500);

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
    await vi.waitFor(
      async () =>
        expect((await client.list())[0]?.health.history.status).toBe(
          'complete',
        ),
      { timeout: 5000, interval: 30 },
    );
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
  6500,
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
    let release: () => void = () => {};
    const client = await f.restart({
      history: true,
      async afterRead(request) {
        if (request.method !== 'conversations.history') return;
        newest ??= request.oldest;
        if (request.oldest === newest || nextWindowStarted) return;
        await new Promise<void>((resolve) => {
          release = resolve;
          nextWindowStarted = true;
        });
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
      await vi.waitFor(() => expect(nextWindowStarted).toBe(true), {
        timeout: 10_000,
        interval: 10,
      });
      expect((await client.list())[0]?.health.history).toMatchObject({
        status: 'loading',
        total: 2,
        oldestCoveredAt: Math.round(Number(newest) * 1000),
      });
    } finally {
      release();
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
