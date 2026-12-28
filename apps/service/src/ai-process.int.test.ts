import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, onTestFailed, test, vi } from 'vitest';
import {
  claudeModel,
  connectionById,
  postMessage,
  recheck,
  seedSource as seedDatabase,
  setUpSummary,
  signIn,
} from './claude-service.test-support.js';
import { configureAi, connectProvider } from './ai-setup.test-support.js';
import type { ConversationFixture } from './database-protocol.js';
import { waitFor } from './wait-for.test-support.js';
import { createClient } from '@accomplice/sdk';
import {
  aiCheckSteps,
  aiTasks,
  type OnboardingStep,
} from '@accomplice/contract';
import { ApplicationDatabase } from '@accomplice/store';
import { tasks, defaultLocal, identityKey, recipes } from '@accomplice/ai';

const providerKey = 'accomplice-test-key-68ba2ed9';
const rotatedKey = 'accomplice-rotated-key-1c980532';
const rejectedKey = 'initial-rejected-953f8';
const trackedKeys = [providerKey, rotatedKey, rejectedKey];
const diagnosticSentinel = /invented-[\w-]+-secret|arbitraryProviderField/;
let directory: string;
const children: ChildProcess[] = [];
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'accomplice-ai-'));
});
afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    }),
  );
  rmSync(directory, { recursive: true, force: true });
});
async function launch(
  fixture?: 'seed-ai' | 'seed-ai-steps' | 'resume-ai',
  guardPublisher = false,
  transfer = false,
  count?: number,
  claude: boolean | 'installed' = false,
) {
  const child = fork(
    new URL('./ai-process.test-support.mjs', import.meta.url),
    {
      cwd: directory,
      execPath: process.execPath,
      execArgv:
        guardPublisher || transfer
          ? [
              '--import',
              new URL(
                transfer
                  ? './publisher-barrier.test-support.mjs'
                  : './publisher-network-guard.test-support.mjs',
                import.meta.url,
              ).href,
            ]
          : [],
      env: { ...process.env, FORCE_COLOR: undefined },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  children.push(child);
  let stdout = '',
    stderr = '';
  child.stdout!.on('data', (chunk) => (stdout += String(chunk)));
  child.stderr!.on('data', (chunk) => (stderr += String(chunk)));
  const bearer = randomBytes(32).toString('base64url');
  // Replies carry the request's id, so a late or concurrent reply can't
  // settle another request.
  const pending = new Map<number, (reply: Error | object) => void>();
  let sequence = 0;
  // The SDK reports every fetch failure as a causeless TransportError. Keep
  // the reasons, and print them with the child's stderr if the test fails.
  const failures: string[] = [];
  onTestFailed(() => {
    const safeStderr = diagnosticSentinel.test(stderr) ? '[redacted]' : stderr;
    if (failures.length || safeStderr)
      console.error(
        ['AI test service diagnostics:', ...failures, safeStderr]
          .filter(Boolean)
          .join('\n'),
      );
  });
  child.on('message', ({ id, ...reply }: { id: number }) =>
    pending.get(id)?.(reply),
  );
  child.once('close', (code, signal) => {
    const exited = new Error(
      `AI test service exited (code ${code}, signal ${signal}) before replying`,
    );
    for (const settle of pending.values()) settle(exited);
  });
  function send<T>(message: object): Promise<T> {
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      const fail = (error: Error) => {
        failures.push(error.message);
        settle(error);
      };
      const timer = setTimeout(
        () => fail(new Error('AI test service did not reply within 15 s')),
        15_000,
      );
      const settle = (reply: Error | object) => {
        clearTimeout(timer);
        pending.delete(id);
        if (reply instanceof Error) reject(reply);
        else if ('failed' in reply)
          fail(
            new Error(
              `AI test service failed: ${(reply as { error?: string }).error}`,
            ),
          );
        else resolve(reply as T);
      };
      pending.set(id, (reply) =>
        reply instanceof Error ? fail(reply) : settle(reply),
      );
      if (child.exitCode !== null || child.signalCode !== null)
        fail(new Error('AI test service already exited'));
      else
        child.send({ id, ...message }, (error) => {
          if (error) fail(error);
        });
    });
  }
  expect(
    await send({
      directory,
      bearer,
      fixture,
      trackedKeys,
      transfer,
      count,
      claude,
    }),
  ).toEqual({
    ready: true,
  });
  const client = createClient({
    baseUrl: 'http://127.0.0.1:42042',
    secret: bearer,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const { status, body } = await send<{ status: number; body: string }>({
        url: url.pathname + url.search,
        method: init!.method,
        headers: init!.headers,
        payload: init!.body,
      });
      return new Response(body, {
        status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return {
    client,
    raw: (request: object) =>
      send<{ status: number; body: string }>({
        url: '/v1/ai/embeddings/status',
        method: 'GET',
        ...request,
        headers: {
          authorization: 'Bearer ' + bearer,
          ...(request as { headers?: object }).headers,
        },
      }),
    conversation: async <T>(command: ConversationFixture) =>
      (await send<{ result: T }>({ op: 'conversation', command })).result,
    conversationRead: async (address: string) =>
      (await send<{ result: unknown }>({ op: 'conversation-read', address }))
        .result,
    crash: async () => {
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    },
    state: (command: object = {}) =>
      send<{
        calls: {
          host: string;
          path: string;
          model: string | null;
          outputLimit: number | null;
          probe?: boolean;
          time?: number;
        }[];
        claudeCalls: { recipe: string; limit: number; login: string }[];
        prepares: number;
        holding: ('preparing' | 'permitted' | 'answer')[];
        safe: boolean;
        diagnosticSafe: boolean;
        diagnosticAttempts: number;
        secretReads: number;
        presenceChecks: number;
      }>({ op: 'state', ...command }),
    async stop() {
      const closed = once(child, 'close');
      child.send({ op: 'stop' });
      expect(await closed).toEqual([0, null]);
      expect(diagnosticSentinel.test(stdout + stderr)).toBe(false);
      expect(stdout).toBe('');
      expect(stderr).toBe('');
    },
  };
}
function db<T>(read: (db: Sqlite.Database) => T, readonly = true): T {
  const db = new Sqlite(join(directory, 'db.sqlite'), { readonly });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
test('emitted embedding status uses common guards without contacting the publisher', async () => {
  const server = await launch(undefined, true);
  const status = await server.client.getAiEmbeddingsStatus({});
  expect(status).toMatchObject({
    download: {
      state: 'not-started',
      bytesReceived: 0,
      totalBytes: null,
      reason: null,
    },
    serving: null,
    pendingReason: 'no-serving-space',
    rebuild: {
      spaceId: 'space:normalized-v2:local',
      profileId: 'local',
      model: defaultLocal.model,
      phase: 'enumerating',
      throughPosition: null,
    },
  });
  expect(JSON.stringify(status)).not.toContain(directory);
  expect((await server.raw({ headers: { authorization: '' } })).status).toBe(
    401,
  );
  expect(
    (
      await server.raw({
        headers: { origin: 'https://example.test' },
      })
    ).status,
  ).toBe(403);
  const progress = await server.client.getAiEmbeddingsStatus({
    query: { detail: 'progress' },
  });
  expect(progress.download).toHaveProperty('bytesPerSecond', null);
  const legacy = await server.client.getAiEmbeddingsStatus({});
  expect(legacy.download).not.toHaveProperty('bytesPerSecond');
  expect(
    (await server.raw({ url: '/v1/ai/embeddings/status?detail=unknown' }))
      .status,
  ).toBe(400);
  expect(
    (
      await server.raw({
        url: '/v1/ai/embeddings/status?detail=progress&detail=progress',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await server.raw({
        url: '/v1/ai/embeddings/status?detail=progress',
        headers: { authorization: '' },
      })
    ).status,
  ).toBe(401);
  await server.stop();
  expect(existsSync(join(directory, 'models'))).toBe(false);
}, 30_000);

test('the emitted worker preserves authenticated core reads while writing a held model transfer', async () => {
  const server = await launch(undefined, false, true);
  await vi.waitFor(
    async () => {
      const snapshot = await server.client.getAiEmbeddingsStatus({
        query: { detail: 'progress' },
      });
      expect(snapshot.download).toMatchObject({
        state: 'downloading',
        bytesReceived: 3,
        reason: null,
      });
      expect(snapshot.serving).toBeNull();
      expect(snapshot.pendingReason).toBe('no-serving-space');
    },
    { timeout: 3000 },
  );
  expect(await server.client.health()).toMatchObject({
    status: 'ready',
    database: 'ok',
  });
  expect(
    (await server.raw({ url: '/health', headers: { authorization: '' } }))
      .status,
  ).toBe(401);
  const readiness = await server.client.listAiReadiness({});
  expect(readiness.items.find((item) => item.check === 'search')?.status).toBe(
    'pending-download',
  );
  expect(readiness.items.some((item) => item.check !== 'search')).toBe(true);
  await server.stop();
}, 30_000);

const job = () =>
  db((sql) =>
    sql
      .prepare(
        "SELECT id,state,attempts,last_trigger_seq, blocked_reason FROM jobs WHERE type='fixture.grouping-judge' ORDER BY id DESC LIMIT 1",
      )
      .get(),
  );
type Client = Awaited<ReturnType<typeof launch>>['client'];
const history = (client: Client, id: string) =>
  client.listAiProfileRevisions({ params: { id }, query: {} });
/** The connection that `connect` made for its address and key. */
const anthropic = async (client: Client) =>
  (await client.listAiConnections({})).items.find(
    ({ endpointId }) => endpointId !== null,
  )!;
async function saveModel(
  client: Client,
  connectionId: string,
  model: string,
  settings: { maxOutputTokens?: number } = {},
) {
  return client.createAiProfile({
    body: {
      name: model,
      model,
      kind: 'language',
      settings,
      target: { kind: 'remote', connectionId },
    },
  });
}
/** Haiku for every check but the summary, and AI turned on. */
async function chooseModels(client: Client, enabled = true) {
  const { id } = await anthropic(client);
  const fast = await saveModel(client, id, 'claude-haiku-4-5-20251001');
  const stronger = await saveModel(client, id, 'claude-sonnet-4-6');
  await configureAi(client, {
    mainProfileId: fast.id,
    enabled,
    checks: [{ check: 'details', step: 'properties', profileId: stronger.id }],
  });
  return { fast, stronger };
}
const groupingPair = async (client: Client) =>
  (await client.getAiConfiguration({})).checks.find(
    ({ check, step }) => check === 'grouping' && step === 'pair',
  )!;
async function connect(client: Client, secret: string) {
  const cred = await client.createAiCredential({
    body: { name: 'Test key', secret },
  });
  await client.createAiEndpoint({
    body: {
      name: 'Anthropic',
      protocol: 'anthropic-messages',
      credentialId: cred.id,
      baseAddress: 'https://api.anthropic.com',
    },
  });
  return cred;
}
const usage = (client: Client) =>
  client.getAiUsage({
    query: {
      from: '2026-01-01T00:00:00Z',
      to: '2099-01-01T00:00:00Z',
      groupBy: 'task',
    },
  });
function assertNoKeys() {
  for (const extra of ['', '-wal', '-shm']) {
    const path = join(directory, 'db.sqlite' + extra);
    if (existsSync(path))
      for (const key of trackedKeys)
        expect(readFileSync(path).includes(key)).toBe(false);
  }
}
test('emitted service parks a fixture without an attempt, rotates and resumes, and accounts for a repaired result without leaking bytes', async () => {
  const server = await launch('seed-ai'),
    { client } = server;
  expect(aiTasks).toEqual(tasks);
  const empty = await client.getAiConfiguration({});
  expect(empty).toMatchObject({ enabled: false, mainProfileId: null });
  expect(empty.checks.map(({ check, step }) => ({ check, step }))).toEqual(
    aiCheckSteps,
  );
  for (const check of empty.checks)
    expect(check).toMatchObject({
      status: 'needs-setup',
      followsMain: true,
      profileId: null,
    });
  // Nothing is chosen for the owner, and Search keeps its own model.
  expect((await client.listAiProfiles({})).items).toEqual([]);
  expect((await client.listAiEmbeddingSpaces({})).items).toEqual([
    {
      id: 'space:default',
      definingRevisionId: 'local:1',
      createdAtMs: 0,
      status: 'discarded',
    },
    {
      id: 'space:default-f16',
      definingRevisionId: 'local:2',
      createdAtMs: 0,
      status: 'discarded',
    },
    {
      id: 'space:normalized-v2:local',
      definingRevisionId: 'local:normalized-v2:local:2',
      createdAtMs: expect.any(Number),
      status: 'building',
    },
  ]);
  await vi.waitFor(
    () =>
      expect(job()).toMatchObject({
        state: 'blocked',
        attempts: 0,
        blocked_reason: 'needs-setup:check:grouping-pair',
      }),
    { timeout: 5000, interval: 100 },
  );
  expect(
    db((sql) => sql.prepare('SELECT * FROM ai_job_resolutions').all()),
  ).toEqual([]);
  const cred = await connect(client, rejectedKey);
  const { fast } = await chooseModels(client, false);
  expect((await client.listAiCredentials({})).items[0]).toMatchObject({
    check: { status: 'invalid' },
  });
  await expect(configureAi(client, { enabled: true })).rejects.toMatchObject({
    code: 'invalid_config',
  });
  expect(job()).toMatchObject({ state: 'blocked', attempts: 0 });
  const rotation = {
    params: { id: cred.id },
    identity: 'one-key-rotation',
    body: { name: cred.name, expectedVersion: 1, secret: providerKey },
  };
  await server.state({ mode: 'echo-once', failStage: true });
  await expect(client.updateAiCredential(rotation)).rejects.toMatchObject({
    code: 'storage_unavailable',
  });
  expect((await client.listAiCredentials({})).items[0]).toMatchObject({
    version: 1,
    keyPresent: true,
  });
  await server.state({ failStage: false });
  const result = await client.updateAiCredential(rotation);
  expect(result).toMatchObject({
    version: 2,
    keyPresent: true,
    check: { status: 'valid' },
  });
  expect(await client.updateAiCredential(rotation)).toEqual(result);
  const { endpointId } = await anthropic(client);
  const testInput = {
    params: { id: endpointId! },
    identity: 'first-endpoint-test',
  };
  const beforeCount = (await server.state()).calls.filter((call) =>
    call.path.endsWith('/models'),
  ).length;
  const checked = await client.testAiEndpoint(testInput);
  expect(checked.connection).toMatchObject({
    status: 'valid',
    auth: 'verified',
  });
  expect(checked.profiles).toHaveLength(2);
  expect(await client.testAiEndpoint(testInput)).toEqual(checked);
  await client.testAiEndpoint({
    ...testInput,
    identity: 'second-endpoint-test',
  });
  expect(
    (await server.state()).calls.filter((call) =>
      call.path.endsWith('/models'),
    ),
  ).toHaveLength(beforeCount + 2);
  expect(job()).toMatchObject({ state: 'blocked', attempts: 0 });
  await configureAi(client, { enabled: true });
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 4000 },
  );
  const row = db((sql) =>
    sql.prepare('SELECT value,provenance FROM fixture_ai_results').get(),
  ) as { value: string; provenance: string };
  expect(JSON.parse(row.value)).toEqual({ same: true });
  expect(JSON.parse(row.provenance)).toMatchObject({
    profileId: fast.id,
    revisionNumber: 1,
    task: 'grouping-judge',
    model: 'claude-haiku-4-5-20251001',
    provider: 'anthropic-messages',
    settings: {},
  });
  expect(
    db((sql) =>
      sql
        .prepare('SELECT outcome FROM ai_usage ORDER BY started_at_ms')
        .pluck()
        .all(),
    ),
  ).toEqual(['invalid-output', 'success']);
  expect((await usage(client)).items).toEqual([
    expect.objectContaining({
      id: 'grouping-judge',
      calls: 2,
      tokens: { input: 40, output: 20, cacheRead: 4, cacheWrite: 0 },
      reported: [],
      estimated: [{ currency: 'USD', amount: 140 }],
      unknownCost: 0,
    }),
  ]);
  expect((await server.state()).safe).toBe(true);
  assertNoKeys();
  await server.stop();
}, 15_000);

test('a new address continues the same question on the replacement with no new input', async () => {
  const server = await launch('seed-ai'),
    { client } = server;
  const credential = await connect(client, providerKey);
  await server.state({ mode: 'fail-once' });
  await chooseModels(client);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  await server.state({ mode: 'ok' });
  const endpoint = (await client.listAiEndpoints({})).items[0]!;
  await client.updateAiEndpoint({
    params: { id: endpoint.id },
    body: {
      name: endpoint.name,
      protocol: endpoint.protocol,
      baseAddress: 'https://replacement.test',
      credentialId: credential.id,
      expectedVersion: endpoint.version,
    },
  });
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 7500 },
  );
  const calls = (await server.state()).calls.filter((call) =>
    call.path.endsWith('/messages'),
  );
  expect(calls.map((call) => call.host)).toEqual([
    'api.anthropic.com',
    'replacement.test',
  ]);
  expect(
    db((sql) =>
      sql.prepare('SELECT COUNT(*) FROM fixture_ai_triggers').pluck().get(),
    ),
  ).toBe(1);
  expect((await usage(client)).items[0]).toMatchObject({
    calls: 2,
    unknownCost: 2,
    estimated: [],
  });
  assertNoKeys();
  await server.stop();
}, 15_000);

test('invalid configuration is refused, and a restart keeps models and choices', async () => {
  const server = await launch(),
    { client } = server;
  const create = (address: string, allowInsecureLoopback?: boolean) =>
    client.createAiEndpoint({
      body: {
        name: 'Local gateway',
        protocol: 'openai-compatible',
        credentialId: null,
        baseAddress: address,
        ...(allowInsecureLoopback !== undefined && { allowInsecureLoopback }),
      },
    });
  for (const address of [
    'http://localhost:1234',
    'http://127.1',
    'http://192.168.1.10',
    'https://user@company.test',
    'https://company.test?',
    'https://company.test/#',
  ]) {
    await expect(create(address, true)).rejects.toMatchObject({
      code: 'invalid_config',
    });
  }
  await expect(create('http://127.0.0.1:1234')).rejects.toMatchObject({
    code: 'invalid_config',
  });
  expect((await server.state()).calls).toEqual([]);
  const endpoint = await create('http://127.0.0.1:1234/v1/', true);
  expect(endpoint).toMatchObject({
    baseAddress: 'http://127.0.0.1:1234/v1',
    check: { status: 'valid' },
  });
  await expect(
    configureAi(client, {
      checks: [{ check: 'attention', step: 'rules', profileId: 'local' }],
    }),
  ).rejects.toMatchObject({ code: 'invalid_config' });
  const { id: connectionId } = (await client.listAiConnections({})).items.find(
    ({ endpointId }) => endpointId === endpoint.id,
  )!;
  await expect(
    client.createAiProfile({
      body: {
        name: 'Embeddings',
        kind: 'embedding',
        model: 'other',
        target: { kind: 'remote', connectionId },
        settings: defaultLocal.settings,
      } as never,
    }),
  ).rejects.toThrow();
  const profile = await saveModel(client, connectionId, 'fixture-chat');
  const saved = await configureAi(client, {
    mainProfileId: profile.id,
    checks: [{ check: 'attention', step: 'rules', profileId: profile.id }],
  });
  await server.stop();
  const restarted = await launch();
  expect(await restarted.client.getAiConfiguration({})).toEqual(saved);
  expect((await history(restarted.client, profile.id)).items).toEqual([
    profile.current,
  ]);
  const key = db((db) =>
    db
      .prepare(
        "SELECT identity_key FROM embedding_spaces WHERE id = 'space:normalized-v2:local'",
      )
      .pluck()
      .get(),
  );
  expect(key).toBe(identityKey(defaultLocal));
  // The service owns the only live writer; stop it before the direct write.
  await restarted.stop();
  expect(() =>
    db(
      (db) =>
        db
          .prepare(
            "UPDATE ai_profile_revisions SET model='edited history' WHERE id=?",
          )
          .run(profile.current.id),
      false,
    ),
  ).toThrow('immutable');
}, 45_000);

test('usage separates currencies and costs and uses the start-time half-open interval', async () => {
  // Seed before launch: once ready, the service owns the only live writer.
  const setup = new ApplicationDatabase(join(directory, 'db.sqlite'));
  try {
    setup.migrate();
  } finally {
    setup.close();
  }
  const first = Date.parse('2026-01-01T00:00:00Z'),
    last = Date.parse('2026-01-02T00:00:00Z');
  db((db) => {
    const add =
      db.prepare(`INSERT INTO ai_usage (id,job_id,attempt_id,task,profile_revision_id,
      started_at_ms,outcome,input_tokens,output_tokens,cost_kind,currency,amount_millionths)
      VALUES (?,1,'fixture','embedding','local:1',?,'success',?,? ,?,?,?)`);
    add.run('before', first - 1, 10, 50, 'estimate', 'USD', 16);
    add.run('first', first, 5, null, 'reported', 'USD', 12);
    add.run('second', first + 1, 9, 6, 'reported', 'EUR', 18);
    add.run('estimate', first + 2, null, 7, 'estimate', 'USD', 11);
    add.run('local', first + 3, 4, null, 'local-zero', null, 0);
    add.run('unknown', first + 4, null, null, 'unknown', null, null);
    add.run('outside', last, 10, 50, 'estimate', 'USD', 17);
  }, false);
  const server = await launch(),
    { client } = server;
  const report = await client.getAiUsage({
    query: {
      from: new Date(first).toISOString(),
      to: new Date(last).toISOString(),
      groupBy: 'profileRevision',
    },
  });
  expect(report.items).toEqual([
    {
      id: 'local:1',
      profileRevision: {
        profileId: 'local',
        name: 'Local',
        model: defaultLocal.model,
        revisionNumber: 1,
      },
      calls: 5,
      tokens: { input: 18, output: 13, cacheRead: 0, cacheWrite: 0 },
      missing: { input: 2, output: 3, cacheRead: 5, cacheWrite: 5 },
      reported: [
        { currency: 'EUR', amount: 18 },
        { currency: 'USD', amount: 12 },
      ],
      estimated: [{ currency: 'USD', amount: 11 }],
      unknownCost: 1,
      localZero: 1,
    },
  ]);
  await server.stop();
}, 15_000);

test('a new model answers a question that is waiting to be asked again', async () => {
  const server = await launch('seed-ai', false, false, undefined, true),
    { client } = server;
  await connect(client, providerKey);
  await server.state({ mode: 'fail-once' });
  const { stronger } = await chooseModels(client);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  await configureAi(client, { mainProfileId: stronger.id });
  await server.state({ mode: 'ok' });
  await vi.waitFor(
    async () => {
      await server.state({ advance: 1000 });
      expect(job()).toMatchObject({ state: 'done', attempts: 1 });
    },
    { timeout: 6000 },
  );
  const models = (await server.state()).calls.flatMap(({ model }) =>
    model ? [model] : [],
  );
  expect(models[0]).toBe('claude-haiku-4-5-20251001');
  expect(models.at(-1)).toBe('claude-sonnet-4-6');
  const actual = db((sql) =>
    sql.prepare('SELECT provenance FROM fixture_ai_results').pluck().get(),
  ) as string;
  expect(JSON.parse(actual)).toMatchObject({
    revisionId: stronger.current.id,
  });
  await server.stop();
});

test('a withdrawn retry survives a parked successor and restart before replacement setup', async () => {
  let server = await launch('seed-ai');
  const credential = await connect(server.client, providerKey);
  await server.state({ mode: 'fail-once' });
  await chooseModels(server.client);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  const { endpointId } = await anthropic(server.client);
  await server.client.updateAiEndpoint({
    params: { id: endpointId! },
    body: {
      name: 'Replacement',
      protocol: 'anthropic-messages',
      credentialId: null,
      baseAddress: 'https://new.test',
      expectedVersion: 1,
    },
  });
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 6000 },
  );
  expect(
    (await server.state()).calls.filter((call) => call.model),
  ).toHaveLength(1);
  await server.stop();
  server = await launch('resume-ai');
  expect(job()).toMatchObject({ state: 'blocked', attempts: 0 });
  await server.client.updateAiEndpoint({
    params: { id: endpointId! },
    body: {
      name: 'Replacement',
      protocol: 'anthropic-messages',
      credentialId: credential.id,
      baseAddress: 'https://new.test',
      expectedVersion: 2,
    },
  });
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 6000 },
  );
  expect(
    (await server.state()).calls
      .filter((call) => call.model)
      .map((call) => call.host),
  ).toEqual(['new.test']);
  expect(
    db((sql) =>
      sql.prepare('SELECT COUNT(*) FROM fixture_ai_triggers').pluck().get(),
    ),
  ).toBe(1);
  await server.stop();
}, 15_000);

/** An OpenAI-compatible provider on this Mac, for every check. */
async function useLoopback(
  client: Client,
  settings: { maxOutputTokens?: number } = {},
) {
  const { profiles } = await connectProvider(client, {
    main: 'fixture-chat',
  });
  let mainProfileId = profiles.main!;
  if (settings.maxOutputTokens !== undefined) {
    const { items } = await client.listAiProfiles({});
    const { current } = items.find(({ id }) => id === mainProfileId)!;
    if (current.target.kind !== 'remote' || !('connectionId' in current.target))
      throw new Error('Expected a connection');
    const { connectionId } = current.target;
    mainProfileId = (
      await saveModel(client, connectionId, 'fixture-chat', settings)
    ).id;
  }
  await configureAi(client, { mainProfileId, enabled: true });
}

test('compatible loopback does not spend beyond two invalid outputs across restart', async () => {
  let server = await launch('seed-ai');
  const { client } = server;
  await server.state({ mode: 'invalid' });
  await useLoopback(client);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  expect(
    db((db) =>
      db.prepare('SELECT COUNT(*) FROM fixture_ai_results').pluck().get(),
    ),
  ).toBe(0);
  expect(
    db((db) =>
      db
        .prepare('SELECT outcome FROM ai_usage ORDER BY started_at_ms')
        .pluck()
        .all(),
    ),
  ).toEqual(['invalid-output', 'invalid-output']);
  expect(
    (await server.state()).calls
      .filter((call) => call.path.endsWith('/chat/completions'))
      .map((call) => call.outputLimit),
  ).toEqual([4096, 4096]);
  expect((await usage(client)).items[0]).toMatchObject({
    calls: 2,
    reported: [{ currency: 'EUR', amount: 260 }],
    estimated: [],
    unknownCost: 0,
  });
  await server.stop();
  server = await launch('resume-ai');
  expect(job()).toMatchObject({ state: 'blocked', attempts: 0 });
  expect((await server.state()).calls.filter(({ model }) => model)).toEqual([]);
  expect((await usage(server.client)).items[0]?.calls).toBe(2);
  await server.stop();
}, 15_000);

test.each([
  ['prompt-too-long', 'ready', null],
  ['unknown-model', 'invalid', 'model-unavailable'],
] as const)(
  'a provider 400 (%s) parks without spending an attempt; only explicit model rejection invalidates readiness',
  async (mode, status, reason) => {
    const server = await launch('seed-ai');
    await connect(server.client, providerKey);
    await server.state({ mode });
    await chooseModels(server.client);
    await vi.waitFor(
      () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
      { timeout: 4000 },
    );
    const { checks } = await server.client.getAiConfiguration({});
    const pair = checks.find(({ step }) => step === 'pair')!;
    expect(pair).toMatchObject({ status, reason });
    expect(checks.find(({ check }) => check === 'details')).toMatchObject({
      status: 'ready',
    });
    expect(
      db((db) => db.prepare('SELECT outcome FROM ai_usage').pluck().all()),
    ).toEqual(['failed']);
    expect(
      db((db) =>
        db.prepare('SELECT COUNT(*) FROM fixture_ai_results').pluck().get(),
      ),
    ).toBe(0);
    expect(pair.runtime).toBeNull();
    expect(job()).toMatchObject({
      blocked_reason:
        mode === 'prompt-too-long'
          ? expect.stringMatching(/^ai-failed-input:/)
          : 'needs-setup:check:grouping-pair',
    });
    await server.stop();
  },
  15_000,
);

test('AI GETs check presence without reading credentials and isolate a Keychain failure', async () => {
  const server = await launch(),
    { client } = server;
  const active = await connect(client, providerKey);
  await chooseModels(client);
  const spare = await client.createAiCredential({
    body: { name: 'Spare', secret: rotatedKey },
  });
  const before = await server.state();
  expect(before.secretReads).toBeGreaterThan(0); // endpoint validation actually read the active key
  const readSettings = async () => {
    const pair = await groupingPair(client);
    await client.listAiReadiness({});
    await client.listAiProfiles({});
    await client.listAiEndpoints({});
    await client.listAiConnections({ query: { detail: 'settings' } });
    return { pair, credentials: await client.listAiCredentials({}) };
  };
  expect((await readSettings()).pair).toMatchObject({
    status: 'ready',
  });
  await server.state({ failPresenceFor: active.id });
  await vi.waitFor(
    async () => {
      const failed = await readSettings();
      expect(failed.pair).toMatchObject({
        status: 'invalid',
        reason: 'credential-unavailable',
      });
      expect(
        failed.credentials.items.find((row) => row.id === active.id),
      ).toMatchObject({ keyPresent: false, check: { status: 'invalid' } });
    },
    { timeout: 4000 },
  );
  const failed = await readSettings();
  expect(
    failed.credentials.items.find((row) => row.id === spare.id),
  ).toMatchObject({ keyPresent: true, check: { status: 'unchecked' } });
  await server.state({ failPresenceFor: null });
  await vi.waitFor(
    async () => {
      const restored = await readSettings();
      expect(restored.pair).toMatchObject({ status: 'ready' });
      expect(
        restored.credentials.items.find((row) => row.id === active.id),
      ).toMatchObject({ keyPresent: true });
    },
    { timeout: 4000 },
  );
  // Only Settings asks for counts.
  expect(
    await client.listAiConnections({ query: { detail: 'settings' } }),
  ).toMatchObject({
    items: [{ waitingChecks: 0, health: null }],
    waitingConversations: 0,
  });
  const uncounted = await client.listAiConnections({});
  expect(uncounted).not.toHaveProperty('waitingConversations');
  expect(uncounted.items[0]).not.toHaveProperty('waitingChecks');
  const after = await server.state();
  expect(after.secretReads).toBe(before.secretReads);
  expect(after.presenceChecks).toBeGreaterThan(before.presenceChecks);
  expect(after.calls).toEqual(before.calls); // no provider probes on GET either
  expect(after.safe).toBe(true);
  await server.stop();
}, 15_000);

test('two profile edits preserve all three immutable revisions and their original settings', async () => {
  const server = await launch(),
    { client } = server;
  await connect(client, providerKey);
  const { id: connectionId } = await anthropic(client);
  const input = {
    name: 'Versioned',
    kind: 'language' as const,
    model: 'claude-sonnet-4-6',
    target: { kind: 'remote' as const, connectionId },
    settings: {
      effort: 'low' as const,
      thinking: 'adaptive' as const,
      maxOutputTokens: 100,
    },
  };
  const first = await client.createAiProfile({ body: input });
  const second = await client.updateAiProfile({
    params: { id: first.id },
    body: {
      ...input,
      expectedRevisionId: first.current.id,
      settings: { effort: 'medium', maxOutputTokens: 200 },
    },
  });
  const third = await client.updateAiProfile({
    params: { id: first.id },
    body: {
      ...input,
      expectedRevisionId: second.current.id,
      settings: { effort: 'high', maxOutputTokens: 300 },
    },
  });
  const revisions = await history(client, first.id);
  expect(revisions.items).toEqual([
    third.current,
    second.current,
    first.current,
  ]);
  expect(
    revisions.items.map(({ revisionNumber, settings }) => [
      revisionNumber,
      settings,
    ]),
  ).toEqual([
    [3, { effort: 'high', maxOutputTokens: 300 }],
    [2, { effort: 'medium', maxOutputTokens: 200 }],
    [1, input.settings],
  ]);
  await server.stop();
}, 15_000);

test('the emitted writer keeps inference quota paused after a successful configuration check and across restart', async () => {
  let server = await launch('seed-ai', false, false, undefined, true);
  await connect(server.client, providerKey);
  await server.state({ mode: 'quota' });
  await chooseModels(server.client);
  await vi.waitFor(
    () =>
      expect(job()).toMatchObject({
        state: 'blocked',
        attempts: 0,
        blocked_reason: expect.stringMatching(/^ai-failed-input:/),
      }),
    { timeout: 4000 },
  );
  const endpoint = (await server.client.listAiEndpoints({})).items[0]!;
  expect(endpoint).toMatchObject({
    check: { status: 'valid' },
    runtime: {
      state: 'paused',
      failureClass: 'quota',
      nextCheckAtMs: expect.any(Number),
    },
  });
  expect(
    (await server.client.testAiEndpoint({ params: { id: endpoint.id } }))
      .connection.status,
  ).toBe('valid');
  expect((await server.client.listAiEndpoints({})).items[0]?.runtime).toEqual(
    endpoint.runtime,
  );
  expect(
    (await server.state()).calls.filter(({ model }) => model),
  ).toHaveLength(1);
  await server.stop();
  server = await launch('resume-ai', false, false, undefined, true);
  expect((await server.client.listAiEndpoints({})).items[0]?.runtime).toEqual(
    endpoint.runtime,
  );
  await vi.waitFor(
    async () => {
      await server.state({ advance: 1000 });
      expect(job()).toMatchObject({ state: 'done', attempts: 1 });
    },
    { timeout: 6000 },
  );
  expect(
    (await server.client.listAiEndpoints({})).items[0]?.runtime,
  ).toBeNull();
  expect(
    db((db) =>
      db
        .prepare(
          'SELECT attempt_kind, outcome, failure_class, http_status FROM ai_usage ORDER BY started_at_ms',
        )
        .all(),
    ),
  ).toEqual([
    {
      attempt_kind: 'job',
      outcome: 'failed',
      failure_class: 'quota',
      http_status: 402,
    },
    {
      attempt_kind: 'probe',
      outcome: 'success',
      failure_class: null,
      http_status: null,
    },
    {
      attempt_kind: 'job',
      outcome: 'success',
      failure_class: null,
      http_status: null,
    },
  ]);
  await server.stop();
});

function fixtureLoad() {
  return db((db) =>
    db
      .prepare(
        `SELECT state, CASE WHEN blocked_reason LIKE 'ai-failed-input:%'
           THEN 'ai-failed-input' ELSE blocked_reason END AS reason,
           count(*) AS keys, sum(claims) AS claims, max(claims) AS maxClaims
         FROM (
           SELECT jobs.key, jobs.state, jobs.blocked_reason, count(a.id) AS claims
           FROM jobs LEFT JOIN job_attempts a ON a.job_id = jobs.id
           WHERE jobs.type = 'fixture.grouping-judge'
           GROUP BY jobs.key, jobs.state, jobs.blocked_reason
         ) GROUP BY state, reason`,
      )
      .all(),
  );
}

test('a continuous inference outage parks 1,000 logical keys without dead jobs or probe churn', async () => {
  const server = await launch('seed-ai', false, false, 1000);
  await connect(server.client, providerKey);
  await server.state({ mode: 'quota' });
  await chooseModels(server.client);
  await vi.waitFor(
    () =>
      expect(fixtureLoad()).toEqual([
        {
          state: 'blocked',
          reason: 'ai-failed-input',
          keys: 1000,
          claims: expect.any(Number),
          maxClaims: expect.any(Number),
        },
      ]),
    { timeout: 40_000, interval: 50 },
  );
  const parked = fixtureLoad() as { maxClaims: number }[];
  expect(parked[0]!.maxClaims).toBeLessThanOrEqual(2);
  const initial = (await server.state()).calls.filter(({ model }) => model);
  expect(initial.length).toBeGreaterThan(0);
  expect(initial.length).toBeLessThanOrEqual(2);
  expect(initial.every(({ probe }) => !probe)).toBe(true);

  // Advance each probe deadline separately. Wait for durable settlement before
  // advancing again so a late probe cannot silently collapse two intervals.
  let expected = initial.length;
  for (const advance of [16, 31, 61, 121, 241, 301, 301]) {
    await server.state({ advance: advance * 1000 });
    expected++;
    await vi.waitFor(() =>
      expect(
        db((db) =>
          db
            .prepare('SELECT count(*) AS n FROM ai_usage WHERE outcome = ?')
            .get('failed'),
        ),
      ).toEqual({ n: expected }),
    );
    expect(fixtureLoad()).toEqual(parked);
  }
  await server.state({ advance: 60_000 });
  const wire = (await server.state()).calls.filter(({ model }) => model);
  expect(wire).toHaveLength(expected);
  expect(wire.slice(initial.length).every(({ probe }) => probe)).toBe(true);
  for (const { time } of wire)
    expect(
      wire.filter((call) => call.time! >= time! && call.time! < time! + 60_000)
        .length,
    ).toBeLessThanOrEqual(6);
  expect(fixtureLoad()).toEqual(parked);
  expect(
    db((db) =>
      db.prepare("SELECT count(*) AS n FROM jobs WHERE state = 'dead'").get(),
    ),
  ).toEqual({ n: 0 });
  await server.stop();
}, 60_000);

test('five distinct bare 400s pause inference and one successful probe re-drives each stopped basis once', async () => {
  const server = await launch('seed-ai', false, false, 5);
  await connect(server.client, providerKey);
  await server.state({ mode: 'bare-400' });
  await chooseModels(server.client);
  await vi.waitFor(
    async () =>
      expect(
        (await server.client.listAiEndpoints({})).items[0]?.runtime,
      ).toMatchObject({
        state: 'paused',
        failureClass: 'provider-rejected',
      }),
    { timeout: 8000 },
  );
  expect(
    (await server.state()).calls
      .filter(({ model }) => model)
      .map(({ probe }) => probe),
  ).toEqual(Array(5).fill(false));
  await server.state({ mode: 'ok', advance: 16_000 });
  await vi.waitFor(
    () =>
      expect(fixtureLoad()).toEqual([
        {
          state: 'done',
          reason: null,
          keys: 5,
          claims: expect.any(Number),
          maxClaims: expect.any(Number),
        },
      ]),
    { timeout: 8000 },
  );
  expect(
    (await server.client.listAiEndpoints({})).items[0]?.runtime,
  ).toBeNull();
  const done = fixtureLoad() as { maxClaims: number }[];
  // Initial route wait, first dispatch and the one recovery wake.
  expect(done[0]!.maxClaims).toBeLessThanOrEqual(3);
  await server.state({ advance: 60_000 });
  expect(fixtureLoad()).toEqual(done);
  expect(
    (await server.state()).calls
      .filter(({ model }) => model)
      .map(({ probe }) => probe),
  ).toEqual([...Array(5).fill(false), true, ...Array(5).fill(false)]);
  expect(
    db((db) =>
      db
        .prepare(
          `SELECT jobs.key, count(*) AS calls,
        sum(outcome = 'success') AS successes FROM ai_usage
        JOIN jobs ON jobs.id = ai_usage.job_id
        WHERE attempt_kind = 'job' GROUP BY jobs.key`,
        )
        .all(),
    ),
  ).toEqual(
    Array.from({ length: 5 }, () => ({
      key: expect.stringMatching(/^fixture\.grouping-judge:/),
      calls: 2,
      successes: 1,
    })),
  );
  await server.stop();
}, 20_000);

test.each([undefined, 1000, 4096, 8192])(
  'the emitted grouping job bills once for a length stop with profile ceiling %s',
  async (cap) => {
    const server = await launch('seed-ai');
    await server.state({ mode: 'length-always' });
    await useLoopback(
      server.client,
      cap === undefined ? {} : { maxOutputTokens: cap },
    );
    await vi.waitFor(
      () =>
        expect(job()).toMatchObject({
          state: 'blocked',
          attempts: 0,
          blocked_reason: expect.stringMatching(/^ai-failed-input:/),
        }),
      { timeout: 4000 },
    );
    const calls = (await server.state()).calls.filter(({ model }) => model);
    expect(calls.map(({ outputLimit }) => outputLimit)).toEqual([cap ?? 4096]);
    expect(
      db((db) =>
        db
          .prepare(
            'SELECT invalid_output_reason, effective_output_limit, reasoning_output_tokens, output_tokens, amount_millionths FROM ai_usage',
          )
          .all(),
      ),
    ).toEqual([
      {
        invalid_output_reason: 'truncated',
        effective_output_limit: cap ?? 4096,
        reasoning_output_tokens: 3,
        output_tokens: 4,
        amount_millionths: 130,
      },
    ]);
    const { outputWarning } = await groupingPair(server.client);
    expect(outputWarning).toEqual(
      cap === undefined || cap >= 4096
        ? null
        : {
            limit: 1000,
            needed: 4096,
            reasoningCounts: true,
            truncatedCalls: 1,
          },
    );
    await server.stop();
  },
  15_000,
);

const seedSource = () => seedDatabase(join(directory, 'db.sqlite'));

type Server = Awaited<ReturnType<typeof launch>>;
/** A signed-in account for the summary only. AI stays off until `turn`. */
const summaryAccount = (server: Server) =>
  setUpSummary(server.client, (id) => server.state({ cutOff: id }));
const turn = (server: Server, enabled: boolean) =>
  configureAi(server.client, { enabled });

/** Other checks wait for the other account, so look only at the summary. */
const incompleteSummary = async (server: Server) =>
  (await server.client.listAiIncompleteChecks({ query: {} })).items.find(
    ({ check }) => check === 'details',
  );

function summaryAttempts() {
  return db((db) =>
    db
      .prepare(
        `SELECT j.state, j.blocked_reason, a.outcome
         FROM jobs j JOIN job_attempts a ON a.job_id = j.id
         WHERE j.type = 'conversations.conversation-properties'`,
      )
      .all(),
  );
}

test('a Claude summary waits until AI is turned on and publishes through the normal job', async () => {
  seedSource();
  const server = await launch(undefined, false, false, undefined, 'installed');
  const { client } = server;
  const { login, profile } = await summaryAccount(server);
  const { address, messageId } = await postMessage(server);
  await server.state({ advance: 60_000 });
  expect(await server.state()).toMatchObject({ claudeCalls: [], calls: [] });
  expect(
    db((db) => db.prepare('SELECT count(*) FROM ai_usage').pluck().get()),
  ).toBe(0);
  expect(await turn(server, true)).toMatchObject({ enabled: true });
  await vi
    .waitFor(
      async () => {
        await server.state({ advance: 10_000 });
        expect(await server.conversationRead(address)).toMatchObject({
          row: {
            properties: {
              summary: {
                state: 'set',
                value: 'Synthetic Claude summary.',
                provenance: {
                  task: 'conversation-properties',
                  provider: 'claude-subscription',
                  model: claudeModel,
                  profileId: profile.id,
                  profileRevision: profile.current.revisionNumber,
                  messagesRead: [
                    { id: messageId, version: expect.any(Number) },
                  ],
                },
              },
            },
          },
        });
      },
      { timeout: 4_000, interval: 50 },
    )
    .catch(async (error: unknown) => {
      const details = db((db) => ({
        jobs: db
          .prepare(
            "SELECT type, state, attempts, blocked_reason, last_error FROM jobs WHERE type LIKE '%summary%' OR type LIKE '%generated-seed%'",
          )
          .all(),
        usage: db
          .prepare(
            'SELECT outcome, invalid_output_reason, provider_error_code FROM ai_usage',
          )
          .all(),
      }));
      throw new Error(
        JSON.stringify({
          ...details,
          claudeCalls: (await server.state()).claudeCalls,
        }),
        { cause: error },
      );
    });
  expect(await server.state()).toMatchObject({
    calls: [],
    claudeCalls: [{ recipe: 'properties', limit: 8192, login }],
    secretReads: 0,
    safe: true,
    diagnosticSafe: true,
  });
  expect(readFileSync(join(directory, 'service.log'), 'utf8')).toBe('');
  expect(
    db((db) =>
      db
        .prepare(
          'SELECT outcome, input_tokens, output_tokens, cost_kind, amount_millionths, endpoint_id, recipe FROM ai_usage u JOIN ai_subscription_calls c ON c.id = u.id',
        )
        .all(),
    ),
  ).toEqual([
    {
      outcome: 'success',
      input_tokens: 8,
      output_tokens: 12,
      cost_kind: 'unknown',
      amount_millionths: null,
      endpoint_id: null,
      recipe: 'properties',
    },
  ]);
  const usage = await client.getAiUsage({
    query: {
      from: new Date(0).toISOString(),
      to: '2099-01-01T00:00:00Z',
      groupBy: 'task',
    },
  });
  expect(usage.items).toMatchObject([
    {
      id: 'conversation-properties',
      calls: 1,
      subscription: {
        reservations: 1,
        submissions: 1,
        indeterminate: 0,
        continued: 1,
        unknownContinuation: 0,
        missingEstimate: 1,
        listPrice: [],
      },
      unknownCost: 1,
      estimated: [],
      reported: [],
    },
  ]);
  await server.stop();
}, 30_000);

test('a new time zone gives held work a new day, saved the way Settings saves it', async () => {
  seedSource();
  const server = await launch(undefined, false, false, undefined, true);
  const { client } = server;
  await summaryAccount(server);
  const hour = 3_600_000;
  // An hour in UTC, 30 to 90 minutes from now. In `zone(0)` that is midnight.
  const next = new Date(Math.round(Date.now() / hour + 1) * hour).getUTCHours();
  const zone = (hours: number) => {
    const offset = ((hours - next + 36) % 24) - 12;
    return client.putConfig({
      params: { namespace: 'ui', key: 'timeZone' },
      body: { value: `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}` },
      identity: randomBytes(16).toString('hex'),
    });
  };
  const summaries = async (ms: number) =>
    (await server.state({ advance: ms })).claudeCalls.length;
  const settings = { timeout: 6_000, interval: 50 };

  // Morning there, so the day goes on for hours.
  await zone(6);
  await configureAi(client, { dailyCheckLimit: 1, enabled: true });
  await postMessage(server);
  await vi.waitFor(async () => expect(await summaries(5000)).toBe(1), settings);
  await server.state({ advance: 2 * hour });
  await postMessage(server, 1, 'CPLAN', 'Another synthetic decision.');
  await vi.waitFor(async () => {
    await server.state({ advance: 5000 });
    expect(summaryAttempts()).toContainEqual({
      state: 'blocked',
      blocked_reason: 'ai-daily-limit',
      outcome: expect.anything(),
    });
  }, settings);
  expect(await summaries(60_000)).toBe(1);

  // Here midnight has passed since the first one.
  await zone(0);
  await vi.waitFor(async () => expect(await summaries(1000)).toBe(2), settings);
  await server.stop();
}, 30_000);

test('a Claude send interrupted by a restart is asked again without using up an answer', async () => {
  seedSource();
  const before = await launch(undefined, false, false, undefined, true);
  await summaryAccount(before);
  await before.state({ mode: 'barrier' });
  const { address } = await postMessage(before);
  await turn(before, true);
  await vi.waitFor(
    async () => {
      await before.state({ advance: 5000 });
      expect((await before.state()).claudeCalls).toHaveLength(1);
    },
    { timeout: 6000, interval: 50 },
  );
  await before.crash();

  const after = await launch(undefined, false, false, undefined, true);
  await vi.waitFor(
    async () => {
      await after.state({ advance: 5000 });
      expect(await after.conversationRead(address)).toMatchObject({
        row: { properties: { summary: { state: 'set' } } },
      });
    },
    { timeout: 9000, interval: 50 },
  );
  expect((await after.state()).claudeCalls).toHaveLength(1);
  const settlements = summarySettlements();
  expect(settlements).toHaveLength(2);
  expect(settlements).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ outcome: 'indeterminate', status: 'settled' }),
      expect.objectContaining({ outcome: 'success', status: 'settled' }),
    ]),
  );
  await after.stop();
}, 30_000);

test('after first-run setup, nothing is sent for any step while AI is off', async () => {
  let server = await launch(undefined, false, false, undefined, true);
  const { client } = server;
  const { profile } = await signIn(client);
  await connect(client, providerKey);
  const { stronger } = await chooseModels(client, false);
  await configureAi(client, {
    mainProfileId: profile.id,
    enabled: true,
    checks: [{ check: 'details', step: 'properties', profileId: stronger.id }],
  });
  const step = (step: OnboardingStep, action: 'complete' | 'skip') =>
    client.actOnboardingStep({ params: { step }, body: { action } });
  await step('welcome', 'complete');
  for (const name of ['choose-source', 'manager', 'vips'] as const)
    await step(name, 'skip');
  expect(
    (await client.getOnboarding()).steps.find(({ id }) => id === 'ai-setup'),
  ).toMatchObject({ status: 'completed' });
  await step('owned-topics', 'skip');
  const finished = await client.actOnboardingStep({
    params: { step: 'owned-topics' },
    body: { action: 'finish' },
  });
  expect(finished.finishedAt).not.toBeNull();
  await turn(server, false);
  await server.stop();

  server = await launch('seed-ai-steps', false, false, undefined, true);
  const waiting = () =>
    db((db) =>
      db
        .prepare(
          "SELECT state FROM jobs WHERE type = 'fixture.grouping-judge' ORDER BY id",
        )
        .pluck()
        .all(),
    );
  await vi.waitFor(() =>
    expect(waiting()).toEqual(recipes.map(() => 'blocked')),
  );
  await server.state({ advance: 24 * 3_600_000 });
  const quiet = await server.state();
  expect(quiet.claudeCalls).toEqual([]);
  expect(quiet.calls.filter(({ model }) => model)).toEqual([]);

  await turn(server, true);
  await vi.waitFor(() => expect(waiting()).toEqual(recipes.map(() => 'done')), {
    timeout: 6000,
  });
  const sent = await server.state();
  expect(sent.claudeCalls).toHaveLength(recipes.length - 1);
  expect(
    sent.calls.filter(({ model }) => model).map(({ model }) => model),
  ).toEqual(['claude-sonnet-4-6']);
  await server.stop();
}, 20_000);

test.each([
  ['prepare-barrier', 'preparing'],
  ['permit-barrier', 'permitted'],
  ['barrier', 'answer'],
] as const)(
  'turning AI off at the %s keeps the summary job',
  async (mode, point) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    await summaryAccount(server);
    await server.state({ mode });
    const { address } = await postMessage(server);
    await turn(server, true);
    await vi.waitFor(
      async () =>
        expect((await server.state({ advance: 5000 })).holding).toEqual([
          point,
        ]),
      { timeout: 5_000 },
    );
    await turn(server, false);
    await server.state({ mode: 'ok', release: point });
    const summary = async () =>
      expect(await server.conversationRead(address)).toMatchObject({
        row: { properties: { summary: { state: 'set' } } },
      });
    // An answer to a question that had already left is still used.
    if (mode === 'barrier') await vi.waitFor(summary, { timeout: 5_000 });
    else {
      await vi.waitFor(
        async () => {
          await server.state({ advance: 1000 });
          expect(summaryAttempts().at(-1)).toMatchObject({
            state: 'blocked',
            blocked_reason: 'needs-setup:check:properties',
          });
        },
        { timeout: 5_000 },
      );
      expect((await server.state({ advance: 60_000 })).claudeCalls).toEqual([]);
      expect(
        db((db) =>
          db.prepare('SELECT status, handoff FROM ai_subscription_calls').all(),
        ),
      ).toEqual(
        mode === 'permit-barrier'
          ? [{ status: 'settled', handoff: 'not-sent' }]
          : [],
      );
      await turn(server, true);
      await vi.waitFor(
        async () => {
          await server.state({ advance: 5000 });
          await summary();
        },
        { timeout: 6_000 },
      );
    }
    expect((await server.state()).claudeCalls).toHaveLength(1);
    await server.stop();
  },
  30_000,
);

test('a matching look at the account allows one real trial', async () => {
  seedSource();
  const server = await launch(undefined, false, false, undefined, true);
  const { connection } = await summaryAccount(server);
  await server.state({ mode: 'quota' });
  const { address } = await postMessage(server);
  await turn(server, true);
  const paused = await waitFor(
    async () => {
      await server.state({ advance: 5000 });
      const s = await connectionById(server.client, connection.id);
      return s.reason === 'allowance-reached' ? s : undefined;
    },
    { description: 'automatic quota wait', deadlineMs: 5000, intervalMs: 50 },
  );
  expect(paused.nextCheckAtMs).not.toBeNull();
  expect((await server.state({ mode: 'ok' })).claudeCalls).toHaveLength(1);
  expect(await recheck(server.client, connection.id)).toMatchObject({
    reason: 'allowance-reached',
    nextCheckAtMs: null,
  });
  await vi.waitFor(
    async () => {
      await server.state({ advance: 5000 });
      expect(await server.conversationRead(address)).toMatchObject({
        row: { properties: { summary: { state: 'set' } } },
      });
    },
    { timeout: 6000, interval: 50 },
  );
  expect((await server.state()).claudeCalls).toHaveLength(2);
  expect(await connectionById(server.client, connection.id)).toMatchObject({
    reason: null,
  });
  await server.stop();
}, 30_000);

test.each([false, true])(
  'moving a check to an API key keeps its late retry slot (AI off first: %s)',
  async (offFirst) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    const { client } = server;
    const { connection } = await summaryAccount(server);
    await connect(client, providerKey);
    const gateway = await anthropic(client);
    const api = await saveModel(client, gateway.id, 'claude-sonnet-4-6');
    await server.state({ mode: 'ambiguous' });
    const { address } = await postMessage(server);
    await turn(server, true);
    const hour = 3_600_000;
    const saved = () =>
      db((reader) =>
        reader
          .prepare<
            [],
            {
              job_id: number;
              destination: string;
              phase: number;
              sent_at: number;
              due_at: number;
              state: string;
              jobState: string;
              blocked_reason: string | null;
            }
          >(
            `SELECT r.job_id, r.destination, r.phase, r.sent_at, r.due_at, r.state,
            j.state AS jobState, j.blocked_reason
          FROM ai_check_retry r JOIN jobs j ON j.id = r.job_id
          WHERE r.check_kind = 'details'`,
          )
          .get(),
      );
    const slot = await waitFor(
      async () => {
        await server.state({ advance: 5000 });
        const row = saved();
        return row?.phase === 2 && row.jobState === 'blocked' ? row : undefined;
      },
      {
        description: 'prompt retry settled',
        deadlineMs: 5000,
        intervalMs: 25,
      },
    );
    expect(slot.due_at - slot.sent_at).toBe(hour);
    let before = slot;
    for (const phase of [3, 4, 5, 6]) {
      await server.state({ advance: before.due_at - before.sent_at + 5000 });
      before = await waitFor(
        () => {
          const row = saved();
          return row?.phase === phase && row.jobState === 'blocked'
            ? row
            : undefined;
        },
        {
          description: `retry phase ${phase}`,
          deadlineMs: 5000,
          intervalMs: 25,
        },
      );
    }
    expect(before).toMatchObject({
      state: 'waiting',
      destination: connection.id,
      blocked_reason: expect.stringMatching(/^ai-failed-input:/),
    });
    expect(before.due_at - before.sent_at).toBe(16 * hour);
    if (offFirst) {
      await turn(server, false);
      expect(await incompleteSummary(server)).toMatchObject({
        condition: 'off',
        retryAtMs: null,
      });
    }

    await server.state({ mode: 'fail-once' });
    await configureAi(client, {
      enabled: true,
      checks: [{ check: 'details', step: 'properties', profileId: api.id }],
    });
    expect(await incompleteSummary(server)).toMatchObject({
      condition: 'dated',
      retryAtMs: before.due_at,
    });
    expect(saved()).toMatchObject({
      job_id: before.job_id,
      phase: 6,
      due_at: before.due_at,
      destination: gateway.id,
    });
    const wire = async () => {
      const state = await server.state();
      return {
        api: state.calls.filter(({ model }) => model).map(({ model }) => model),
        claude: state.claudeCalls.length,
      };
    };
    await server.state({ advance: 15 * hour });
    expect(await wire()).toEqual({ api: [], claude: 6 });

    await server.state({ advance: hour + 5000 });
    const after = await waitFor(
      () => {
        const row = saved();
        return row && row.sent_at > before.sent_at && row.jobState === 'blocked'
          ? row
          : undefined;
      },
      {
        description: 'the API key settled its first unanswered send',
        deadlineMs: 5000,
        intervalMs: 25,
      },
    );
    expect(after).toMatchObject({
      phase: 6,
      state: 'waiting',
      destination: gateway.id,
    });
    expect(after.sent_at).toBeGreaterThanOrEqual(before.due_at);
    expect(after.due_at - after.sent_at).toBe(24 * hour);
    expect(await wire()).toEqual({ api: ['claude-sonnet-4-6'], claude: 6 });

    await server.state({ mode: 'route-summary', advance: 24 * hour + 5000 });
    await vi.waitFor(
      async () => {
        expect(await server.conversationRead(address)).toMatchObject({
          row: {
            properties: {
              summary: { state: 'set', value: 'Synthetic API summary.' },
            },
          },
        });
      },
      { timeout: 5000, interval: 25 },
    );
    expect(await wire()).toEqual({
      api: Array(3).fill('claude-sonnet-4-6'),
      claude: 6,
    });
    expect(
      db((reader) =>
        reader
          .prepare(
            `SELECT attempt_kind AS kind, count(*) AS n
        FROM ai_usage WHERE profile_revision_id = ? GROUP BY attempt_kind ORDER BY attempt_kind`,
          )
          .all(api.current.id),
      ),
    ).toEqual([
      { kind: 'job', n: 2 },
      { kind: 'probe', n: 1 },
    ]);
    expect(saved()).toBeUndefined();
    await server.stop();
  },
  40_000,
);

test.each([
  ['invalid', 'schema-mismatch', 2, 'dated'],
  ['refused', 'refusal', 1, 'dated'],
  ['truncated', 'truncated', 1, 'stopped'],
] as const)(
  'a Claude summary that is %s records %s without publishing',
  async (mode, reason, attempts, condition) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    await summaryAccount(server);
    await server.state({ mode });
    const { address } = await postMessage(server);
    await turn(server, true);
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(
          db((db) =>
            db
              .prepare('SELECT outcome, invalid_output_reason FROM ai_usage')
              .all(),
          ),
        ).toEqual(
          Array.from({ length: attempts }, () => ({
            outcome: 'invalid-output',
            invalid_output_reason: reason,
          })),
        );
      },
      { timeout: 5000 },
    );
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'pending' } } },
    });
    if (mode !== 'invalid') {
      await vi.waitFor(
        () =>
          expect(summaryAttempts()).toEqual([
            {
              state: 'blocked',
              blocked_reason: expect.stringMatching(/^ai-failed-input:/),
              outcome: 'blocked',
            },
          ]),
        { timeout: 5_000 },
      );
    }
    const { claudeCalls, prepares } = await server.state();
    expect(claudeCalls).toHaveLength(attempts);
    expect(await incompleteSummary(server)).toMatchObject({
      conversation: { id: 'r-' + address },
      condition,
      reason: reason === 'schema-mismatch' ? 'unreadable' : reason,
    });
    if (mode !== 'invalid') expect(prepares).toBe(1);
    await server.stop();
  },
  30_000,
);

/** The same account for grouping too, with AI on. */
async function enableSplit(server: Server) {
  const account = await summaryAccount(server);
  await configureAi(server.client, {
    enabled: true,
    checks: (['pair', 'split', 'cut-recheck'] as const).map((step) => ({
      check: 'grouping' as const,
      step,
      profileId: account.profile.id,
    })),
  });
  return account;
}

function splitUsage() {
  return db((db) =>
    db
      .prepare(
        "SELECT outcome, invalid_output_reason AS reason FROM ai_usage WHERE task = 'grouping-judge'",
      )
      .all(),
  );
}

test.each([
  ['split-truncated', 'truncated', 1],
  ['split-invalid', 'schema-mismatch', 2],
  ['split-malformed', 'schema-mismatch', 2],
  ['split-semantic', 'schema-mismatch', 2],
] as const)(
  'Claude split acceptance: %s leaves grouping intact and keeps unrelated work moving',
  async (mode, reason, attempts) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    await enableSplit(server);
    await server.state({ mode });
    const affected = await postMessage(server, 5);
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(splitUsage()).toContainEqual({
          outcome: 'invalid-output',
          reason,
        });
      },
      { timeout: 7000 },
    );
    // Post this only after the split fails. A separate conversation's summary
    // must still be able to dispatch and publish through the same made-up account.
    const independent = await postMessage(server, 1, 'CUNRELATED');
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(
          await server.conversationRead(independent.address),
        ).toMatchObject({
          row: { properties: { summary: { state: 'set' } } },
        });
      },
      { timeout: 7000 },
    );
    const state = await server.state({ advance: 90_000 });
    expect(await server.conversationRead(affected.address)).toMatchObject({
      row: { visibleMessageIds: affected.messageIds },
    });
    expect(
      db((reader) =>
        reader
          .prepare('SELECT message_id FROM conversation_grouping_reviewed')
          .all(),
      ),
    ).toEqual([]);
    expect(
      state.claudeCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toHaveLength(attempts);
    expect(splitUsage()).toEqual(
      Array(attempts).fill({ outcome: 'invalid-output', reason }),
    );
    await server.stop();
  },
  30_000,
);

test.each(['split-large', 'split-multi'] as const)(
  'Claude split acceptance: %s at 16384 tokens',
  async (mode) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    const { login } = await enableSplit(server);
    await server.state({ mode });
    const affected = await postMessage(server, 5);
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(splitUsage()).toHaveLength(1);
      },
      { timeout: 7000 },
    );
    const state = await server.state();
    expect(
      state.claudeCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toEqual([{ recipe: 'grouping-split', limit: 16384, login }]);
    await vi.waitFor(
      () => {
        expect(splitUsage()).toEqual([{ outcome: 'success', reason: null }]);
        expect(
          db((reader) =>
            reader
              .prepare('SELECT message_id FROM conversation_grouping_reviewed')
              .all(),
          ),
        ).toEqual(
          expect.arrayContaining(
            affected.messageIds.map((message_id) => ({ message_id })),
          ),
        );
      },
      { timeout: 7000 },
    );
    if (mode === 'split-multi') {
      expect(
        db((reader) =>
          reader
            .prepare(
              'SELECT count(DISTINCT conversation_id) AS rows FROM conversation_membership',
            )
            .get(),
        ),
      ).toEqual({ rows: 2 });
    }
    await server.stop();
  },
  30_000,
);

test('a failed continuation survives restart and an append outside the window, but a material edit can send', async () => {
  seedSource();
  const before = await launch(undefined, false, false, undefined, true);
  await enableSplit(before);
  await before.state({ mode: 'split-progress-fail' });
  const { messages, messageIds } = await postMessage(
    before,
    40,
    'CPLAN',
    'A synthetic long excerpt. '.repeat(60),
  );
  const progress = () =>
    db((reader) => ({
      reviewed: reader
        .prepare(
          'SELECT message_id FROM conversation_grouping_reviewed ORDER BY message_id',
        )
        .all(),
      work: reader
        .prepare(
          `SELECT cursor, watermark FROM conversation_grouping_work
      WHERE kind='split' AND cursor IS NOT NULL`,
        )
        .all(),
    }));
  await vi.waitFor(
    async () => {
      await before.state({ advance: 5000 });
      expect(splitUsage()).toEqual([
        { outcome: 'success', reason: null },
        { outcome: 'invalid-output', reason: 'truncated' },
      ]);
    },
    { timeout: 12_000 },
  );
  const saved = progress();
  expect(saved.reviewed.length).toBeGreaterThan(0);
  expect(saved.reviewed.length).toBeLessThan(messageIds.length);
  expect(saved.work).toHaveLength(1);
  await before.stop();

  const after = await launch(undefined, false, false, undefined, true);
  await after.state({ mode: 'split-invalid' });
  const last = messages.at(-1)!;
  await postMessage(after, 1, 'CPLAN', last.markup.text, last.sourceTime + 100);
  await vi.waitFor(async () => {
    await after.state({ advance: 5000 });
    expect(
      db((reader) =>
        reader
          .prepare(
            `SELECT state FROM jobs
      WHERE type='conversations.grouping.judge' AND state='blocked'
      AND blocked_reason LIKE 'ai-failed-input:%' LIMIT 1`,
          )
          .get(),
      ),
    ).toEqual({ state: 'blocked' });
  });
  expect(progress()).toEqual(saved);
  expect(splitUsage()).toHaveLength(2);

  const checked = new Set(
    saved.reviewed.map((row) => (row as { message_id: string }).message_id),
  );
  const edited = messages[messageIds.findIndex((id) => !checked.has(id))]!;
  await after.state({ mode: 'split-large' });
  await after.conversation({
    kind: 'grouping-inputs',
    messages: [
      {
        ...edited,
        sourceVersion: {
          kind: 'edited',
          edited: ((last.sourceTime + 500) / 1000).toFixed(6),
          observation: 2,
        },
        markup: {
          ...edited.markup,
          text: 'Material change. ' + edited.markup.text,
        },
      },
    ],
  });
  await vi.waitFor(
    async () => {
      await after.state({ advance: 5000 });
      expect(splitUsage()).toContainEqual({ outcome: 'success', reason: null });
      expect(progress().reviewed.length).toBeGreaterThan(saved.reviewed.length);
    },
    { timeout: 12_000 },
  );
  await after.stop();
}, 45_000);

test.each([undefined, 4096, 8192])(
  'a window that Claude could not read goes to an API key with the prior cap %s',
  async (cap) => {
    seedSource();
    const server = await launch(undefined, false, false, undefined, true);
    await enableSplit(server);
    await server.state({ mode: 'split-invalid' });
    await postMessage(server, 5);
    const unreadable = { outcome: 'invalid-output', reason: 'schema-mismatch' };
    await vi.waitFor(async () => {
      await server.state({ advance: 5000 });
      expect(splitUsage()).toEqual([unreadable, unreadable]);
    });
    const { client } = server;
    await connect(client, providerKey);
    const remote = await saveModel(
      client,
      (await anthropic(client)).id,
      'claude-haiku-4-5-20251001',
      cap === undefined ? {} : { maxOutputTokens: cap },
    );
    await server.state({ mode: 'split-remote' });
    await configureAi(client, {
      checks: [{ check: 'grouping', step: 'split', profileId: remote.id }],
    });
    // The question keeps its place in line, whoever answers it.
    await server.state({ advance: 60_000 });
    expect(splitUsage()).toHaveLength(2);
    await server.state({ advance: 24 * 3_600_000 });
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(splitUsage()).toEqual([
          unreadable,
          unreadable,
          { outcome: 'success', reason: null },
        ]);
      },
      { timeout: 8_000 },
    );
    const { calls, claudeCalls } = await server.state();
    expect(
      claudeCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toHaveLength(2);
    expect(
      calls.filter(({ model }) => model).map(({ outputLimit }) => outputLimit),
    ).toEqual([cap ?? 4096]);
    await server.stop();
  },
  30_000,
);

function summarySettlements() {
  return db((reader) =>
    reader
      .prepare(
        `
    SELECT c.status, c.handoff, c.continuation,
      coalesce(b.reservations, 0) AS reservations, u.outcome,
      u.failure_class, u.input_tokens, u.output_tokens, u.cost_kind, u.amount_millionths
    FROM ai_subscription_calls c
    LEFT JOIN ai_input_budgets b ON b.id = c.basis JOIN ai_usage u ON u.id = c.id
    WHERE c.recipe = 'properties'
    ORDER BY u.finished_at_ms
  `,
      )
      .all(),
  );
}

const rejectionSettlement = {
  status: 'held',
  handoff: 'confirmed',
  continuation: null,
  reservations: 0,
  outcome: 'failed',
  failure_class: 'network',
  input_tokens: null,
  output_tokens: null,
  cost_kind: 'unknown',
  amount_millionths: null,
};

test.each([
  ['session-changed', ['session-changed', 'session', true, 1]],
  ['invalid-init', ['invalid-init', 'init', false, 0, ['model']]],
  [
    'invalid-init-post',
    ['invalid-init', 'init', true, 0, ['claude-code-version']],
  ],
  ['invalid-init-post-absent', null],
  ['invalid-init-post-invalid', null],
  ['invalid-init-post-sink-failure', null],
  ['invalid-stream-model', ['invalid-stream-model', 'stream', true, 1]],
  ['invalid-stream-model-later', ['invalid-stream-model', 'stream', true, 2]],
  ['invalid-content-block', ['invalid-content-block', 'stream', true, 0]],
  ['assistant-error', ['assistant-error', 'assistant', true, 0]],
  [
    'invalid-assistant-payload',
    ['invalid-assistant-payload', 'assistant', true, 0],
  ],
  [
    'invalid-terminal-model-usage',
    ['invalid-terminal-model-usage', 'result', true, 1],
  ],
  ['assistant-error-absent', null],
  ['assistant-error-invalid', null],
  ['assistant-error-sink-failure', null],
  ['quota', null],
  ['ambiguity', null],
  ['lost-reply', null],
] as const)(
  'a Claude summary that ends in %s keeps accounting separate from the private log',
  async (mode, entry) => {
    seedSource();
    const server = await launch(
      undefined,
      false,
      false,
      undefined,
      'installed',
    );
    const { connection, login } = await summaryAccount(server);
    await server.state({ mode });
    const { address } = await postMessage(
      server,
      1,
      'CPLAN',
      'invented-prompt-secret',
    );
    await turn(server, true);
    const quota = mode === 'quota';
    const ambiguous = mode === 'ambiguity' || mode === 'lost-reply';
    const expected = {
      ...rejectionSettlement,
      ...(mode === 'invalid-init' && {
        status: 'settled',
        handoff: 'not-sent',
      }),
      ...(ambiguous && { status: 'settled' }),
      ...(mode === 'lost-reply' && { handoff: 'indeterminate' }),
      ...(quota && { status: 'settled', failure_class: 'quota' }),
    };
    await vi.waitFor(
      async () => {
        const state = await server.state({ advance: 5000 });
        expect(summarySettlements()).toEqual(
          ambiguous ? [expected, expected] : [expected],
        );
        expect(state.diagnosticAttempts).toBe(
          Number(entry !== null || mode.endsWith('-sink-failure')),
        );
        expect(summaryAttempts().at(-1)).toMatchObject({
          state: 'blocked',
          outcome: 'blocked',
        });
      },
      { timeout: 6000 },
    );
    const paused = await connectionById(server.client, connection.id);
    if (quota)
      expect(paused).toMatchObject({
        reason: 'allowance-reached',
        review: null,
      });
    else if (ambiguous)
      expect(paused).toMatchObject({ reason: null, review: null });
    else {
      expect(paused).toMatchObject({
        reason: 'review-required',
        review: { ready: false },
      });
      // A later look at the account can only make the send ready for review.
      await server.state({ mode: 'normal' });
      expect(await recheck(server.client, connection.id)).toMatchObject({
        reason: 'review-required',
        review: { call: paused.review!.call, ready: true },
      });
    }
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'pending' } } },
    });

    expect(await server.state()).toMatchObject({
      calls: [],
      claudeCalls: Array.from({ length: ambiguous ? 2 : 1 }, () => ({
        recipe: 'properties',
        limit: 8192,
        login,
      })),
      diagnosticSafe: true,
    });
    expect(summarySettlements()).toEqual(
      ambiguous ? [expected, expected] : [expected],
    );
    await server.stop();
    const log = readFileSync(join(directory, 'service.log'), 'utf8');
    expect(diagnosticSentinel.test(log)).toBe(false);
    if (entry) {
      const [
        reasonCode,
        stage,
        handoffObserved,
        observedStreamStarts,
        initCheckCodes,
      ] = entry;
      expect(log).toBe(
        JSON.stringify({
          event: 'claude-runtime-rejection',
          reasonCode,
          stage,
          handoffObserved,
          observedStreamStarts,
          ...(initCheckCodes && { initCheckCodes }),
        }) + '\n',
      );
    } else expect(log).toBe('');
  },
  30_000,
);

test.each([
  'invalid-init-post',
  'invalid-init-post-absent',
  'invalid-init-post-invalid',
  'invalid-init-post-sink-failure',
  'invalid-terminal-model-usage',
] as const)(
  'a %s summary cannot replace a previously permitted one',
  async (mode) => {
    seedSource();
    const server = await launch(
      undefined,
      false,
      false,
      undefined,
      'installed',
    );
    const { login } = await summaryAccount(server);
    await server.state({ mode: 'valid-none-init' });
    const {
      address,
      messages: [original],
    } = await postMessage(server);
    await turn(server, true);
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(await server.conversationRead(address)).toMatchObject({
          row: {
            properties: {
              summary: { state: 'set', value: 'Synthetic Claude summary.' },
            },
          },
        });
      },
      { timeout: 6000 },
    );
    expect(readFileSync(join(directory, 'service.log'), 'utf8') === '').toBe(
      true,
    );
    await server.state({ mode });
    await server.conversation({
      kind: 'grouping-inputs',
      messages: [
        {
          ...original!,
          sourceVersion: {
            kind: 'edited',
            edited: ((Date.now() - 1000) / 1000).toFixed(6),
            observation: 2,
          },
          normalizedMarkdown: 'Material change: invented-prompt-secret.',
          markup: {
            ...original!.markup,
            text: 'Material change: invented-prompt-secret.',
          },
        },
      ],
    });
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(summarySettlements()).toContainEqual(rejectionSettlement);
      },
      { timeout: 6000 },
    );
    const publication = await server.conversationRead(address);
    expect(JSON.stringify(publication).includes('invented-output-secret')).toBe(
      false,
    );
    // The existing guards may mark the old permitted output stale, but a rejected reply
    // cannot replace it with a new value.
    expect(publication).toMatchObject({
      row: { properties: { summary: { value: 'Synthetic Claude summary.' } } },
    });
    expect(await server.state({ advance: 60 * 60_000 })).toMatchObject({
      calls: [],
      claudeCalls: [
        { recipe: 'properties', limit: 8192, login },
        { recipe: 'properties', limit: 8192, login },
      ],
      diagnosticSafe: true,
    });
    await server.stop();
  },
  30_000,
);

test('a send from the wrong account is asked again once, after a fresh look and the owner’s review', async () => {
  seedSource();
  const server = await launch(undefined, false, false, undefined, 'installed');
  const { connection } = await summaryAccount(server);
  await server.state({ mode: 'invalid-stream-model' });
  const { address } = await postMessage(
    server,
    1,
    'CPLAN',
    'Synthetic summary',
  );
  await turn(server, true);
  const paused = await waitFor(
    async () => {
      await server.state({ advance: 5000 });
      const state = await connectionById(server.client, connection.id);
      return state.review ? state : undefined;
    },
    { description: 'review hold', deadlineMs: 6000, intervalMs: 25 },
  );
  expect(summarySettlements()).toEqual([rejectionSettlement]);
  expect(await incompleteSummary(server)).toMatchObject({
    condition: 'review',
    reason: 'send-unknown',
  });
  await server.state({ mode: 'normal', advance: 20_000 });
  expect((await server.state()).claudeCalls).toHaveLength(1);
  const review = (expectedVersion: number) =>
    server.client.changeAiConnection({
      params: { id: connection.id },
      body: {
        action: 'review-hold',
        expectedVersion,
        call: paused.review!.call,
        acknowledge: true,
      },
    });
  await expect(review(paused.version)).rejects.toMatchObject({
    code: 'ai_edit_conflict',
  });
  const checked = await recheck(server.client, connection.id);
  expect(checked.review).toMatchObject({ ready: true });
  expect(await review(checked.version)).toMatchObject({
    reason: null,
    review: null,
  });
  await vi.waitFor(async () => {
    await server.state({ advance: 5_000 });
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'set' } } },
    });
  });
  expect((await server.state({ advance: 100_000 })).claudeCalls).toHaveLength(
    2,
  );
  expect(summarySettlements()).toMatchObject([
    { status: 'settled', outcome: 'failed' },
    { status: 'settled', outcome: 'success' },
  ]);
  expect(await incompleteSummary(server)).toBeUndefined();
  await server.stop();
});
