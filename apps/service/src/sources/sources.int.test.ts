import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Sqlite from 'better-sqlite3';
import {
  ApplicationDatabase,
  MemorySecretStore,
  type SecretStore,
} from '@accomplice/store';
import { lockSourceIdentity } from '@accomplice/sources';
import { requiredUserScopes } from '@accomplice/source-slack';
import { source, slackSubmitResult, type Source } from '@accomplice/contract';
import { afterEach, expect, test, vi } from 'vitest';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic protocol fixture; not a runtime edge.
import {
  fakeSlack,
  pair,
} from '../../../../packages/source-slack/test/fake-slack/index.js';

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

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'accomplice-slack-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const filename = join(root, 'db.sqlite');
  let time = 1_000_000;
  const now = () => time;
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

  async function restart({ start = true, collect = true } = {}) {
    const database = new DatabaseWorker(
      { filename, composition: 'development' },
      () => {
        throw new Error('Worker exited');
      },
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
    return { database, sources, secrets, stop, request, list };
  }

  const inspect = async () => {
    for (const filename of await readdir(root))
      checkSafe((await readFile(join(root, filename))).toString());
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
});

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
