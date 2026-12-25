import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, onTestFailed, test, vi } from 'vitest';
import {
  configureTeam,
  exactTeamModel,
  postTeamMessage,
  seedTeamSource as seedTeamDatabase,
} from './claude-team.test-support.js';
import type { ConversationFixture } from './database-protocol.js';
import { waitFor } from './wait-for.test-support.js';
import { ApiError, createClient } from '@accomplice/sdk';
import { aiTasks, type AiEmbeddingConflict } from '@accomplice/contract';
import { ApplicationDatabase, openCommittedReader } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import {
  tasks,
  defaultRoutes,
  defaultLocal,
  pendingModels,
  identityKey,
  acceptsResultFrom,
} from '@accomplice/ai';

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
  fixture?: 'seed-ai' | 'resume-ai',
  guardPublisher = false,
  transfer = false,
  count?: number,
  team: boolean | 'installed' = false,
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
      team,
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
        teamCalls: { recipe: string; limit: number }[];
        teamRuntime: { prepares: number; inputCounts: number };
        preparing: boolean;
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
  const routes = await server.client.listAiRoutes({});
  expect(routes.items.find((item) => item.task === 'embedding')?.status).toBe(
    'pending-download',
  );
  expect(routes.items.some((item) => item.task !== 'embedding')).toBe(true);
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
const history = (
  client: Awaited<ReturnType<typeof launch>>['client'],
  id: string,
) => client.listAiProfileRevisions({ params: { id }, query: {} });
async function chooseModels(
  client: Awaited<ReturnType<typeof launch>>['client'],
) {
  for (const [id, model] of [
    ['fast', 'claude-haiku-4-5-20251001'],
    ['stronger', 'claude-sonnet-4-6'],
  ] as const) {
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
  }
}
async function connect(
  client: Awaited<ReturnType<typeof launch>>['client'],
  secret: string,
) {
  const cred = await client.createAiCredential({
    body: { name: 'Test key', secret },
  });
  const endpoint = (await client.listAiEndpoints({})).items[0]!;
  await client.updateAiEndpoint({
    params: { id: endpoint.id },
    body: {
      name: endpoint.name,
      protocol: endpoint.protocol,
      credentialId: cred.id,
      baseAddress: endpoint.baseAddress,
      expectedVersion: endpoint.version,
    },
  });
  return cred;
}
const usage = (client: Awaited<ReturnType<typeof launch>>['client']) =>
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
  const defaults = (await client.listAiRoutes({})).items;
  expect(defaults.map(({ task, profileId }) => ({ task, profileId }))).toEqual(
    defaultRoutes,
  );
  expect(defaults.map(({ status, reason }) => [status, reason])).toEqual([
    ...Array.from({ length: 6 }, () => ['needs-setup', 'missing-credential']),
    ['pending-download', 'model-file-missing'],
  ]);
  const profiles = (await client.listAiProfiles({})).items;
  const local = profiles.find((p) => p.id === 'local')!.current;
  expect(local).toMatchObject(defaultLocal);
  expect(
    profiles.filter((p) => p.kind === 'language').map((p) => p.current.model),
  ).toEqual(pendingModels);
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
      createdAtMs: local.createdAtMs,
      status: 'building',
    },
  ]);
  await vi.waitFor(
    () =>
      expect(job()).toMatchObject({
        state: 'blocked',
        attempts: 0,
        blocked_reason: 'needs-setup:route:grouping-judge',
      }),
    { timeout: 5000, interval: 100 },
  );
  expect(
    db((sql) => sql.prepare('SELECT * FROM ai_job_resolutions').all()),
  ).toEqual([]);
  await chooseModels(client);
  const cred = await connect(client, rejectedKey);
  expect((await client.listAiReadiness({})).items[0]).toMatchObject({
    status: 'invalid',
    reason: 'unauthorized',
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
  const testInput = {
    params: { id: 'anthropic-default' },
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
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 4000 },
  );
  const row = db((sql) =>
    sql.prepare('SELECT value,provenance FROM fixture_ai_results').get(),
  ) as { value: string; provenance: string };
  expect(JSON.parse(row.value)).toEqual({ same: true });
  expect(JSON.parse(row.provenance)).toMatchObject({
    profileId: 'fast',
    revisionNumber: 3,
    task: 'grouping-judge',
    model: 'claude-haiku-4-5-20251001',
    endpointId: 'anthropic-default',
    protocol: 'anthropic-messages',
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

test('withdrawn pin gets a same-key successor on the replacement destination with no new input', async () => {
  const server = await launch('seed-ai'),
    { client } = server;
  await chooseModels(client);
  await server.state({ mode: 'fail-once' });
  const credential = await connect(client, providerKey);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  const pinned = db((sql) =>
    sql
      .prepare('SELECT job_id,profile_revision_id FROM ai_job_resolutions')
      .get(),
  );
  expect(pinned).toBeDefined();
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
  const current = (await client.listAiRoutes({})).items[0]!;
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
  expect(
    db((sql) =>
      sql
        .prepare(
          'SELECT job_id,profile_revision_id FROM ai_job_resolutions ORDER BY job_id',
        )
        .all(),
    ),
  ).toEqual([
    pinned,
    expect.objectContaining({ profile_revision_id: current.revisionId }),
  ]);
  expect(
    db((sql) =>
      sql
        .prepare('SELECT COUNT(*) FROM change_log WHERE kind = ?')
        .pluck()
        .get('ai.job.handoff'),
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

async function confirmation(
  action: Promise<unknown>,
): Promise<AiEmbeddingConflict> {
  try {
    await action;
  } catch (error) {
    if (error instanceof ApiError && error.embedding) return error.embedding;
    throw error;
  }
  throw new Error('Expected embedding confirmation');
}
test('space confirmation is fenced by revisions; reactivation uses a fresh revision and never accepts old results', async () => {
  // Seed the serving space before starting the service. Once ready, the
  // worker owns all writes, including deferred embedding reconciliation.
  const setup = new ApplicationDatabase(join(directory, 'db.sqlite'));
  try {
    setup.migrate();
    setup.transaction(({ db }) =>
      db.run(sql`UPDATE embedding_spaces SET status = 'serving'
        WHERE id = 'space:normalized-v2:local'`),
    );
  } finally {
    setup.close();
  }
  const server = await launch(),
    { client } = server;
  const local = (name: string, dimension: number) => ({
    name,
    kind: 'embedding' as const,
    model: defaultLocal.model,
    target: defaultLocal.target,
    settings: { ...defaultLocal.settings, dimension },
  });
  const initialVersion = (await client.listAiRoutes({})).items.find(
    (route) => route.task === 'embedding',
  )!.version;
  const b = await client.createAiProfile({ body: local('B', 512) });
  const c = await client.createAiProfile({ body: local('C', 256) });
  const change = (
    profileId: string,
    versionOffset: number,
    identity?: string,
    embeddingConfirmation?: string,
  ) =>
    client.updateAiRoute({
      params: { task: 'embedding' },
      body: {
        profileId,
        expectedVersion: initialVersion + versionOffset,
        ...(embeddingConfirmation && { embeddingConfirmation }),
      },
      ...(identity && { identity }),
    });
  const countReceipts = () =>
    db((db) =>
      db.prepare('SELECT COUNT(*) FROM action_requests').pluck().get(),
    );
  const countEvents = () =>
    db((db) => db.prepare('SELECT COUNT(*) FROM change_log').pluck().get());
  const receipts = countReceipts(),
    events = countEvents();
  const previewB = await confirmation(change(b.id, 0, 'preview-b'));
  expect(previewB.impact).toMatchObject({
    kind: 'start-build',
    servingSpaceId: 'space:normalized-v2:local',
    buildingSpaceId: null,
  });
  expect(countReceipts()).toBe(receipts);
  expect(countEvents()).toBe(events);
  const routeB = await change(
    b.id,
    0,
    'confirm-b',
    previewB.embeddingConfirmation,
  );
  expect(routeB.revisionId).toBe(b.current.id);
  const previewStaleC = await confirmation(change(c.id, 1));
  const newC = await client.updateAiProfile({
    params: { id: c.id },
    body: { ...local('C updated', 384), expectedRevisionId: c.current.id },
  });
  const beforeStale = [countReceipts(), countEvents()];
  await expect(
    change(c.id, 1, 'stale-c', previewStaleC.embeddingConfirmation),
  ).rejects.toMatchObject({ code: 'ai_edit_conflict' });
  expect([countReceipts(), countEvents()]).toEqual(beforeStale);
  const previewC = await confirmation(change(c.id, 1));
  const routeC = await change(
    c.id,
    1,
    'confirm-c',
    previewC.embeddingConfirmation,
  );
  expect(routeC.revisionId).toBe(newC.current.id);
  const spaces = (await client.listAiEmbeddingSpaces({})).items;
  expect(
    spaces.map((space) => [space.definingRevisionId, space.status]),
  ).toEqual(
    expect.arrayContaining([
      ['local:normalized-v2:local:2', 'serving'],
      [b.current.id, 'discarded'],
      [newC.current.id, 'building'],
    ]),
  );
  const again = await confirmation(change(b.id, 2));
  const current = await change(
    b.id,
    2,
    'activate-b-again',
    again.embeddingConfirmation,
  );
  expect(current.revisionId).not.toBe(b.current.id);
  expect(
    await change(b.id, 2, 'activate-b-again', again.embeddingConfirmation),
  ).toEqual(current);
  expect(
    (await history(client, b.id)).items.map((revision) => revision.id),
  ).toEqual([current.revisionId, b.current.id]);
  expect(
    (await client.listAiProfiles({})).items.find(
      (profile) => profile.id === b.id,
    )?.current.id,
  ).toBe(current.revisionId);
  await expect(
    client.updateAiProfile({
      params: { id: b.id },
      body: { ...local('old editor', 256), expectedRevisionId: b.current.id },
    }),
  ).rejects.toMatchObject({ code: 'ai_edit_conflict' });
  expect(
    db((db) =>
      db
        .prepare(
          'SELECT e.status FROM ai_embedding_space_members m JOIN embedding_spaces e ON e.id=m.space_id WHERE m.revision_id = ?',
        )
        .pluck()
        .get(b.current.id),
    ),
  ).toBe('discarded');
  const cancel = await confirmation(change('local', 3));
  expect(cancel.impact.kind).toBe('cancel-build');
  const reader = openCommittedReader(join(directory, 'db.sqlite'));
  try {
    reader.readCommitted((db) => {
      expect(acceptsResultFrom(db, 'local:normalized-v2:local:2')).toBe(true);
      expect(acceptsResultFrom(db, current.revisionId)).toBe(true);
      expect(acceptsResultFrom(db, b.current.id)).toBe(false);
      expect(acceptsResultFrom(db, newC.current.id)).toBe(false);
      expect(acceptsResultFrom(db, 'never-assigned')).toBe(false);
    });
    await change('local', 3, 'cancel', cancel.embeddingConfirmation);
    reader.readCommitted((db) => {
      expect(acceptsResultFrom(db, 'local:normalized-v2:local:2')).toBe(true);
      expect(acceptsResultFrom(db, current.revisionId)).toBe(false);
    });
  } finally {
    reader.close();
  }

  expect(
    (await client.listAiEmbeddingSpaces({})).items.filter((space) =>
      ['serving', 'building'].includes(space.status),
    ),
  ).toMatchObject([{ id: 'space:normalized-v2:local', status: 'serving' }]);
  const spaceEvents = db((db) =>
    db
      .prepare(
        "SELECT data FROM change_log WHERE kind='embedding-space.changed' ORDER BY position",
      )
      .pluck()
      .all(),
  ) as string[];
  expect(spaceEvents.map((value) => JSON.parse(value).status)).toEqual([
    'building',
    'discarded',
    'building',
    'discarded',
    'building',
    'discarded',
  ]);
  expect((await server.state()).calls).toEqual([]);
  await server.stop();
}, 15_000);

test('endpoint and route writes reject invalid configuration and seed replay preserves revisions and routing', async () => {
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
  const invalidRoute = {
    params: { task: 'attention' } as const,
    body: { profileId: 'local', expectedVersion: 1 },
  };
  await expect(client.updateAiRoute(invalidRoute)).rejects.toMatchObject({
    code: 'invalid_config',
  });
  await expect(
    client.createAiProfile({
      body: {
        name: 'Embeddings',
        kind: 'embedding',
        model: 'other',
        target: { kind: 'remote', endpointId: 'anthropic-default' },
        settings: defaultLocal.settings,
      },
    }),
  ).rejects.toMatchObject({ code: 'invalid_config' });
  const profile = await client.updateAiProfile({
    params: { id: 'stronger' },
    body: {
      name: 'Capable',
      kind: 'language',
      model: 'fixture-chat',
      target: { kind: 'remote', endpointId: endpoint.id },
      settings: {},
      expectedRevisionId: 'stronger:1',
    },
  });
  const changed = await client.updateAiRoute({
    params: { task: 'attention' },
    body: { profileId: 'stronger', expectedVersion: 1 },
  });
  const migration = readFileSync(
    new URL(
      '../../../packages/store/migrations/0006_ai_configuration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const seed = migration.slice(migration.indexOf('PRAGMA defer_foreign_keys'));
  // The seed replay is an offline maintenance write. Don't race it against
  // an active writer's recovery/maintenance transactions.
  await server.stop();
  db((db) => {
    db.pragma('foreign_keys=ON');
    db.transaction(() => db.exec(seed))();
  }, false);
  const restarted = await launch();
  expect(
    (await restarted.client.listAiRoutes({})).items.find(
      (route) => route.task === 'attention',
    ),
  ).toEqual({ ...changed, runtime: null, outputWarning: null });
  expect(
    (await history(restarted.client, 'stronger')).items.map((row) => row.id),
  ).toEqual([profile.current.id, 'stronger:1']);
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
        db.exec(
          "UPDATE ai_profile_revisions SET model='edited history' WHERE id='stronger:1'",
        ),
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

test('a route edit keeps a retry pinned to its original revision', async () => {
  const server = await launch('seed-ai'),
    { client } = server;
  await chooseModels(client);
  await server.state({ mode: 'fail-once' });
  await connect(client, providerKey);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  const revision = (await client.listAiRoutes({})).items[0]!.revisionId;
  const updated = await client.updateAiRoute({
    params: { task: 'grouping-judge' },
    body: { profileId: 'stronger', expectedVersion: 1 },
  });
  expect(updated.revisionId).not.toBe(revision);
  await server.state({ mode: 'ok' });
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 18_000 },
  );
  expect(
    (await server.state()).calls
      .filter((call) => call.model)
      .map((call) => call.model),
  ).toEqual(Array(3).fill('claude-haiku-4-5-20251001'));
  const actual = db((sql) =>
    sql.prepare('SELECT provenance FROM fixture_ai_results').pluck().get(),
  ) as string;
  expect(JSON.parse(actual)).toMatchObject({ revisionId: revision });
  expect(
    db((sql) =>
      sql.prepare('SELECT COUNT(*) FROM ai_job_resolutions').pluck().get(),
    ),
  ).toBe(1);
  await server.stop();
}, 25_000);

test('a withdrawn retry survives a parked successor and restart before replacement setup', async () => {
  let server = await launch('seed-ai');
  await chooseModels(server.client);
  await server.state({ mode: 'fail-once' });
  const credential = await connect(server.client, providerKey);
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
    { timeout: 4000 },
  );
  await server.client.updateAiEndpoint({
    params: { id: 'anthropic-default' },
    body: {
      name: 'Replacement',
      protocol: 'anthropic-messages',
      credentialId: null,
      baseAddress: 'https://new.test',
      expectedVersion: 2,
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
    params: { id: 'anthropic-default' },
    body: {
      name: 'Replacement',
      protocol: 'anthropic-messages',
      credentialId: credential.id,
      baseAddress: 'https://new.test',
      expectedVersion: 3,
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

test('compatible loopback does not spend beyond two invalid outputs across restart', async () => {
  let server = await launch('seed-ai');
  const { client } = server;
  await server.state({ mode: 'invalid' });
  const endpoint = await client.createAiEndpoint({
    body: {
      name: 'Local provider',
      protocol: 'openai-compatible',
      baseAddress: 'http://127.0.0.1:7777/v1',
      credentialId: null,
      allowInsecureLoopback: true,
    },
  });
  await client.updateAiProfile({
    params: { id: 'fast' },
    body: {
      name: 'Local fast',
      kind: 'language',
      model: 'fixture-chat',
      settings: {},
      expectedRevisionId: 'fast:1',
      target: { kind: 'remote', endpointId: endpoint.id },
    },
  });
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
    await chooseModels(server.client);
    await server.state({ mode });
    await connect(server.client, providerKey);
    await vi.waitFor(
      () => expect(job()).toMatchObject({ state: 'blocked', attempts: 0 }),
      { timeout: 4000 },
    );
    const routes = (await server.client.listAiRoutes({})).items;
    expect(routes.find((row) => row.task === 'grouping-judge')).toMatchObject({
      status,
      reason,
    });
    expect(
      routes.find((row) => row.task === 'conversation-summary'),
    ).toMatchObject({ status: 'ready' });
    expect(
      db((db) => db.prepare('SELECT outcome FROM ai_usage').pluck().all()),
    ).toEqual(['failed']);
    expect(
      db((db) =>
        db.prepare('SELECT COUNT(*) FROM fixture_ai_results').pluck().get(),
      ),
    ).toBe(0);
    expect(
      routes.find((row) => row.task === 'grouping-judge')?.runtime,
    ).toBeNull();
    expect(job()).toMatchObject({
      blocked_reason:
        mode === 'prompt-too-long'
          ? expect.stringMatching(/^ai-failed-input:/)
          : 'needs-setup:route:grouping-judge',
    });
    await server.stop();
  },
  15_000,
);

test('AI GETs check presence without reading credentials and isolate a Keychain failure', async () => {
  const server = await launch(),
    { client } = server;
  await chooseModels(client);
  const active = await connect(client, providerKey);
  const spare = await client.createAiCredential({
    body: { name: 'Spare', secret: rotatedKey },
  });
  const before = await server.state();
  expect(before.secretReads).toBeGreaterThan(0); // endpoint validation actually read the active key
  const readSettings = async () => {
    const routes = await client.listAiRoutes({});
    await client.listAiReadiness({});
    await client.listAiProfiles({});
    await client.listAiEndpoints({});
    return { routes, credentials: await client.listAiCredentials({}) };
  };
  expect((await readSettings()).routes.items[0]).toMatchObject({
    status: 'ready',
  });
  await server.state({ failPresenceFor: active.id });
  await vi.waitFor(
    async () => {
      const failed = await readSettings();
      expect(failed.routes.items[0]).toMatchObject({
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
      expect(restored.routes.items[0]).toMatchObject({ status: 'ready' });
      expect(
        restored.credentials.items.find((row) => row.id === active.id),
      ).toMatchObject({ keyPresent: true });
    },
    { timeout: 4000 },
  );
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
  const input = {
    name: 'Versioned',
    kind: 'language' as const,
    model: 'claude-opus-5-5',
    target: { kind: 'remote' as const, endpointId: 'anthropic-default' },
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
  let server = await launch('seed-ai');
  await chooseModels(server.client);
  await server.state({ mode: 'quota' });
  await connect(server.client, providerKey);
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
  server = await launch('resume-ai');
  expect((await server.client.listAiEndpoints({})).items[0]?.runtime).toEqual(
    endpoint.runtime,
  );
  await vi.waitFor(
    () => expect(job()).toMatchObject({ state: 'done', attempts: 1 }),
    { timeout: 18_000, interval: 100 },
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
}, 26_000);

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
  await chooseModels(server.client);
  await server.state({ mode: 'quota' });
  await connect(server.client, providerKey);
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
  await chooseModels(server.client);
  await server.state({ mode: 'bare-400' });
  await connect(server.client, providerKey);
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
    const endpoint = await server.client.createAiEndpoint({
      body: {
        name: 'Synthetic local gateway',
        protocol: 'openai-compatible',
        baseAddress: 'http://127.0.0.1:7777/v1',
        credentialId: null,
        allowInsecureLoopback: true,
      },
    });
    await server.client.updateAiProfile({
      params: { id: 'fast' },
      body: {
        name: 'Synthetic language model',
        kind: 'language',
        model: 'fixture-chat',
        settings: cap === undefined ? {} : { maxOutputTokens: cap },
        expectedRevisionId: 'fast:1',
        target: { kind: 'remote', endpointId: endpoint.id },
      },
    });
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
    const route = (await server.client.listAiRoutes({})).items.find(
      ({ task }) => task === 'grouping-judge',
    );
    expect(route?.outputWarning).toEqual(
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

const seedTeamSource = () => seedTeamDatabase(join(directory, 'db.sqlite'));

function teamSummaryAttempts() {
  return db((db) =>
    db
      .prepare(
        `SELECT j.state, j.blocked_reason, a.outcome
         FROM jobs j JOIN job_attempts a ON a.job_id = j.id
         WHERE j.type = 'conversations.conversation-summary'`,
      )
      .all(),
  );
}

test('Team writer fences stale observations and does not renew evidence by inspecting or resaving', async () => {
  seedTeamSource();
  const server = await launch(undefined, false, false, undefined, true);
  const { client } = server;
  const { attest, scope } = await configureTeam(server, 'unknown');
  const { owner, expiresAt, binding, ...policy } = attest.policy!;
  expect(owner).toBe('owner');
  expect(expiresAt).toBe(
    Math.min(policy.observedAt, policy.permissionObservedAt) + 30 * 86400_000,
  );

  const checked = await client.updateAiSubscription({
    body: { action: 'check', expectedVersion: attest.version },
  });
  expect(checked.policy?.expiresAt).toBe(expiresAt);
  const save = (
    observed = policy,
    scoped = binding,
    version = checked.version,
  ) =>
    client.updateAiSubscription({
      body: {
        action: 'attest',
        binding: scoped,
        expectedVersion: version,
        policy: observed,
      },
    });
  await expect(save(policy, binding + 1)).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    save({ ...policy, observedAt: policy.observedAt - 1 }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    save({ ...policy, permissionObservedAt: Date.now() + 60_000 }),
  ).rejects.toMatchObject({ status: 409 });
  const same = await save();
  expect(same.policy?.expiresAt).toBe(expiresAt);
  expect(same.evidence).toBe(checked.evidence);
  await expect(
    client.updateAiSubscription({
      body: {
        ...scope,
        action: 'authorize',
        expectedVersion: same.version,
        category: 'unknown',
        expiresAt: expiresAt + 1,
      },
    }),
  ).rejects.toMatchObject({ status: 409 });
  const denied = await save(
    { ...policy, permission: false },
    binding,
    same.version,
  );
  expect(denied.policyStatus).toBe('denied');
  await expect(
    client.updateAiSubscription({
      body: {
        ...scope,
        action: 'enable',
        evidence: denied.evidence,
        expectedVersion: denied.version,
      },
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect((await server.state()).teamCalls).toEqual([]);
  await server.stop();
}, 30_000);

test('emitted Team summary waits for scoped consent and publishes through the normal job', async () => {
  seedTeamSource();
  const server = await launch(undefined, false, false, undefined, 'installed');
  const { client } = server;
  const { attest, scope, profile } = await configureTeam(server, 'unknown');
  const { address, messageId } = await postTeamMessage(server);
  await expect(
    client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    }),
  ).rejects.toMatchObject({ status: 409 });
  const authorized = await client.updateAiSubscription({
    body: {
      ...scope,
      action: 'authorize',
      expectedVersion: attest.version,
      category: 'unknown',
      expiresAt: Date.now() + 60 * 60_000,
    },
  });
  expect(authorized.status).toBe('ready-to-enable');
  expect((await server.state()).teamCalls).toEqual([]);
  expect(
    db((db) =>
      db
        .prepare(
          "SELECT count(*) AS count FROM jobs WHERE type = 'conversations.conversation-summary'",
        )
        .get(),
    ),
  ).toEqual({ count: 0 });
  expect(
    (
      await client.updateAiSubscription({
        body: {
          ...scope,
          action: 'enable',
          expectedVersion: authorized.version,
        },
      })
    ).enabled,
  ).toEqual(scope.selections);
  await vi
    .waitFor(
      async () => {
        await server.state({ advance: 10_000 });
        expect(await server.conversationRead(address)).toMatchObject({
          row: {
            properties: {
              summary: {
                state: 'set',
                value: 'Synthetic Team summary.',
                provenance: {
                  task: 'conversation-summary',
                  provider: 'claude-team',
                  model: exactTeamModel,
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
          teamCalls: (await server.state()).teamCalls,
        }),
        { cause: error },
      );
    });
  expect(await server.state()).toMatchObject({
    calls: [],
    teamCalls: [{ recipe: 'summary', limit: 4096 }],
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
      recipe: 'summary',
    },
  ]);
  const usage = await client.getAiUsage({
    query: {
      from: new Date(0).toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
      groupBy: 'task',
    },
  });
  expect(usage.items).toMatchObject([
    {
      id: 'conversation-summary',
      calls: 1,
      team: {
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

test('a Team handoff interrupted by restart retries without using answered allowance', async () => {
  seedTeamSource();
  const before = await launch(undefined, false, false, undefined, true);
  const { attest, scope } = await configureTeam(before, 'included');
  await before.state({ mode: 'barrier' });
  const { address } = await postTeamMessage(before);
  await before.client.updateAiSubscription({
    body: { ...scope, action: 'enable', expectedVersion: attest.version },
  });
  await vi.waitFor(
    async () => {
      await before.state({ advance: 5000 });
      expect((await before.state()).teamCalls).toHaveLength(1);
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
  expect((await after.state()).teamCalls).toHaveLength(1);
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

test.each(['prepare-barrier', 'barrier'] as const)(
  'disabling Team fences %s without losing its summary job',
  async (mode) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    const { attest, scope } = await configureTeam(server, 'included');
    await server.state({ mode });
    const { address } = await postTeamMessage(server);
    const enabled = await server.client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
    await vi.waitFor(
      async () => {
        const observed = await server.state({ advance: 5000 });
        if (mode === 'prepare-barrier') expect(observed.preparing).toBe(true);
        else expect(observed.teamCalls).toHaveLength(1);
      },
      { timeout: 5_000 },
    );
    expect(
      await server.client.updateAiSubscription({
        body: { action: 'disable', expectedVersion: enabled.version },
      }),
    ).toMatchObject({ status: 'dispatch-off', enabled: [] });
    await server.state({ releasePreparation: true, releaseTeam: true });
    await vi.waitFor(
      async () => {
        await server.state({ advance: 1000 });
        expect(
          db((db) =>
            db
              .prepare(
                "SELECT state, blocked_reason FROM jobs WHERE type = 'conversations.conversation-summary' ORDER BY id DESC LIMIT 1",
              )
              .get(),
          ),
        ).toEqual({
          state: 'blocked',
          blocked_reason: 'needs-setup:route:conversation-summary',
        });
      },
      { timeout: 5_000 },
    );
    expect((await server.state()).teamCalls).toHaveLength(
      mode === 'barrier' ? 1 : 0,
    );
    expect(
      db((db) => db.prepare('SELECT outcome FROM ai_usage').all()),
    ).toEqual(mode === 'barrier' ? [{ outcome: 'success' }] : []);
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'pending' } } },
    });
    await server.stop();
  },
  30_000,
);

test('matching Team inspection allows one real trial without a manual Resume', async () => {
  seedTeamSource();
  const server = await launch(undefined, false, false, undefined, true);
  const { attest, scope } = await configureTeam(server, 'included');
  await server.state({ mode: 'quota' });
  const { address } = await postTeamMessage(server);
  await server.client.updateAiSubscription({
    body: { ...scope, action: 'enable', expectedVersion: attest.version },
  });
  const paused = await waitFor(
    async () => {
      await server.state({ advance: 5000 });
      const s = await server.client.getAiSubscription({});
      return s.availability?.reason === 'quota' ? s : undefined;
    },
    { description: 'automatic quota wait', deadlineMs: 5000, intervalMs: 50 },
  );
  expect(paused.pause).toBeNull();
  expect((await server.state({ mode: 'ok' })).teamCalls).toHaveLength(1);
  const inspected = await server.client.updateAiSubscription({
    body: { action: 'check', expectedVersion: paused.version },
  });
  expect(inspected.availability).toEqual({
    reason: 'quota',
    nextCheckAt: null,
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
  expect((await server.state()).teamCalls).toHaveLength(2);
  expect(
    (await server.client.getAiSubscription({})).availability,
  ).toBeUndefined();
  await server.stop();
}, 30_000);

test.each([false, true])(
  'moving the only Team task to API preserves its late retry slot (owner hold: %s)',
  async (ownerHold) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    const { client } = server;
    const { attest, scope } = await configureTeam(server, 'included');
    const api = await client.updateAiProfile({
      params: { id: 'stronger' },
      body: {
        name: 'Synthetic API summary',
        kind: 'language',
        model: 'claude-sonnet-4-6',
        settings: {},
        expectedRevisionId: 'stronger:1',
        target: { kind: 'remote', endpointId: 'anthropic-default' },
      },
    });
    await connect(client, providerKey);
    await server.state({ mode: 'ambiguous' });
    const { address } = await postTeamMessage(server);
    await client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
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
          WHERE r.check_kind = 'summary'`,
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
        description: 'Team prompt retry settled',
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
          description: `Team retry phase ${phase}`,
          deadlineMs: 5000,
          intervalMs: 25,
        },
      );
    }
    expect(before).toMatchObject({
      state: 'waiting',
      destination: 'subscription:claude-team',
      blocked_reason: expect.stringMatching(/^ai-failed-input:/),
    });
    expect(before.due_at - before.sent_at).toBe(16 * hour);
    if (ownerHold) {
      const current = await client.getAiSubscription({});
      const denied = await client.updateAiSubscription({
        body: {
          action: 'attest',
          binding: scope.binding,
          expectedVersion: current.version,
          policy: {
            permissionSource: 'workspace-admin',
            permissionObservedAt: Date.now(),
            source: 'workspace-admin',
            observedAt: Date.now(),
            permission: false,
            allowance: 'available',
            extraUsage: 'disabled',
            usesCredits: false,
          },
        },
      });
      expect(denied.pause?.reason).toBe('permission');
      expect(await client.listAiIncompleteChecks({ query: {} })).toMatchObject({
        items: [
          { check: 'summary', condition: 'team-review', retryAtMs: null },
        ],
      });
    }

    await server.state({ mode: 'fail-once' });
    const route = await client.updateAiRoute({
      params: { task: 'conversation-summary' },
      body: {
        profileId: api.id,
        expectedVersion: scope.selections[0]!.routeVersion,
      },
    });
    const team = await client.getAiSubscription({});
    expect(team.enabled).toEqual([]);
    expect(team.pause?.reason ?? null).toBe(ownerHold ? 'permission' : null);
    expect(await client.listAiIncompleteChecks({ query: {} })).toMatchObject({
      items: [
        {
          check: 'summary',
          condition: 'dated',
          retryAtMs: before.due_at,
          team: false,
        },
      ],
    });
    expect(saved()).toMatchObject({
      job_id: before.job_id,
      phase: 6,
      due_at: before.due_at,
      destination: 'anthropic-default',
    });
    const wire = async () => {
      const state = await server.state();
      return {
        api: state.calls.filter(({ model }) => model).map(({ model }) => model),
        team: state.teamCalls.length,
      };
    };
    await server.state({ advance: 15 * hour });
    expect(await wire()).toEqual({ api: [], team: 6 });

    await server.state({ advance: hour + 5000 });
    const continued = await waitFor(
      () => {
        const row = saved();
        return row?.jobState === 'pending' && row.job_id !== before.job_id
          ? row
          : undefined;
      },
      {
        description: 'retry now belongs to the API continuation',
        deadlineMs: 5000,
        intervalMs: 25,
      },
    );
    expect(continued).toMatchObject({
      phase: 6,
      due_at: before.due_at,
      state: 'released',
    });
    expect(
      db((reader) =>
        reader
          .prepare('SELECT state FROM jobs WHERE id = ?')
          .pluck()
          .get(before.job_id),
      ),
    ).toBe('done');
    await server.state({ advance: 60_000 }); // Normal summary-job debounce.
    const after = await waitFor(
      () => {
        const row = saved();
        return row && row.job_id !== before.job_id && row.jobState === 'blocked'
          ? row
          : undefined;
      },
      {
        description: 'API continuation settled its first unanswered send',
        deadlineMs: 5000,
        intervalMs: 25,
      },
    );
    expect(after).toMatchObject({
      phase: 6,
      state: 'waiting',
      destination: 'anthropic-default',
    });
    expect(after.sent_at).toBeGreaterThanOrEqual(before.due_at);
    expect(after.due_at - after.sent_at).toBe(24 * hour);
    expect(await wire()).toEqual({ api: ['claude-sonnet-4-6'], team: 6 });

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
      team: 6,
    });
    expect(
      db((reader) =>
        reader
          .prepare(
            `SELECT attempt_kind AS kind, count(*) AS n
        FROM ai_usage WHERE profile_revision_id = ? GROUP BY attempt_kind ORDER BY attempt_kind`,
          )
          .all(route.revisionId),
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
  ['invalid', 'schema-mismatch', 2],
  ['refused', 'refusal', 1],
  ['truncated', 'truncated', 1],
] as const)(
  'Team summary %s records %s without publishing',
  async (mode, reason, attempts) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    const { attest, scope } = await configureTeam(server, 'included');
    await server.state({ mode });
    const { address } = await postTeamMessage(server);
    await server.client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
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
          expect(teamSummaryAttempts()).toEqual([
            {
              state: 'blocked',
              blocked_reason: expect.stringMatching(/^ai-failed-input:/),
              outcome: 'blocked',
            },
          ]),
        { timeout: 5_000 },
      );
    }
    const { teamCalls, teamRuntime } = await server.state();
    expect(teamCalls).toHaveLength(attempts);
    const status = await server.client.listAiIncompleteChecks({
      query: { limit: '1' },
    });
    expect(status).toMatchObject({
      items: [
        {
          conversation: { id: 'r-' + address },
          check: 'summary',
          condition: 'stopped',
          reason: reason === 'schema-mismatch' ? 'unreadable' : reason,
        },
      ],
      next: null,
    });
    if (mode !== 'invalid')
      expect(teamRuntime).toEqual({ prepares: 1, inputCounts: 1 });
    await server.stop();
  },
  30_000,
);

async function enableTeamSplit(server: Awaited<ReturnType<typeof launch>>) {
  const { client } = server;
  const { scope, profile } = await configureTeam(server, 'included');
  const before = (await client.listAiRoutes({})).items.find(
    (route) => route.task === 'grouping-judge',
  )!;
  const route = await client.updateAiRoute({
    params: { task: 'grouping-judge' },
    body: { profileId: profile.id, expectedVersion: before.version },
  });
  const current = await client.getAiSubscription({});
  await client.updateAiSubscription({
    body: {
      ...scope,
      evidence: current.evidence,
      selections: [
        ...scope.selections,
        {
          task: 'grouping-judge',
          revisionId: profile.current.id,
          routeVersion: route.version,
        },
      ],
      action: 'enable',
      expectedVersion: current.version,
    },
  });
  return profile;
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
  ['split-truncated', 'truncated'],
  ['split-invalid', 'schema-mismatch'],
  ['split-malformed', 'schema-mismatch'],
  ['split-semantic', 'schema-mismatch'],
] as const)(
  'isolated Team split acceptance: %s leaves grouping intact and keeps unrelated work moving',
  async (mode, reason) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    await enableTeamSplit(server);
    await server.state({ mode });
    const affected = await postTeamMessage(server, 5);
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
    // must still be able to dispatch and publish through the same fake Team seat.
    const independent = await postTeamMessage(server, 1, 'CUNRELATED');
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
      state.teamCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toHaveLength(1);
    expect(splitUsage()).toEqual([{ outcome: 'invalid-output', reason }]);
    await server.stop();
  },
  30_000,
);

test.each(['split-large', 'split-multi'] as const)(
  'isolated Team split acceptance: %s at 16384 tokens',
  async (mode) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    await enableTeamSplit(server);
    await server.state({ mode });
    const affected = await postTeamMessage(server, 5);
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(splitUsage()).toHaveLength(1);
      },
      { timeout: 7000 },
    );
    const state = await server.state();
    expect(
      state.teamCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toEqual([{ recipe: 'grouping-split', limit: 16384 }]);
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

test('a failed Team continuation survives restart and an append outside the window, but a material edit can send', async () => {
  seedTeamSource();
  const before = await launch(undefined, false, false, undefined, true);
  await enableTeamSplit(before);
  await before.state({ mode: 'split-progress-fail' });
  const { messages, messageIds } = await postTeamMessage(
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
  await vi.waitFor(async () =>
    expect((await after.client.getAiSubscription({})).status).toBe('enabled'),
  );
  await after.state({ mode: 'split-invalid' });
  const last = messages.at(-1)!;
  await postTeamMessage(
    after,
    1,
    'CPLAN',
    last.markup.text,
    last.sourceTime + 100,
  );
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
  'an explicit remote reroute of a known invalid Team window sends the prior cap %s',
  async (cap) => {
    seedTeamSource();
    const server = await launch(undefined, false, false, undefined, true);
    const teamProfile = await enableTeamSplit(server);
    await server.state({ mode: 'split-invalid' });
    await postTeamMessage(server, 5);
    await vi.waitFor(async () => {
      await server.state({ advance: 5000 });
      expect(splitUsage()).toEqual([
        { outcome: 'invalid-output', reason: 'schema-mismatch' },
      ]);
    });
    const { client } = server;
    const target = teamProfile.current.target;
    if (target.kind !== 'subscription')
      throw new Error('Expected Team profile');
    const revised = await client.updateAiProfile({
      params: { id: teamProfile.id },
      body: {
        name: 'Edited synthetic Team',
        kind: 'language',
        target,
        model: exactTeamModel,
        settings: {},
        expectedRevisionId: teamProfile.current.id,
      },
    });
    const getRoute = async () =>
      (await client.listAiRoutes({})).items.find(
        ({ task }) => task === 'grouping-judge',
      )!;
    const team = await client.getAiSubscription({});
    const selection = {
      task: 'grouping-judge' as const,
      revisionId: revised.current.id,
      routeVersion: (await getRoute()).version,
    };
    await client.updateAiSubscription({
      body: {
        action: 'enable',
        expectedVersion: team.version,
        binding: team.binding!.revision,
        evidence: team.evidence,
        selections: [selection],
      },
    });
    await server.state({ advance: 5000 });
    expect(splitUsage()).toHaveLength(1);
    await connect(client, providerKey);
    const remote = await client.createAiProfile({
      body: {
        name: 'Synthetic remote grouping',
        kind: 'language',
        target: { kind: 'remote', endpointId: 'anthropic-default' },
        model: 'claude-haiku-4-5-20251001',
        settings: cap === undefined ? {} : { maxOutputTokens: cap },
      },
    });
    await server.state({ mode: 'split-remote' });
    const route = await getRoute();
    await client.updateAiRoute({
      params: { task: 'grouping-judge' },
      body: { expectedVersion: route.version, profileId: remote.id },
    });
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(splitUsage()).toEqual([
          { outcome: 'invalid-output', reason: 'schema-mismatch' },
          { outcome: 'success', reason: null },
        ]);
      },
      { timeout: 8_000 },
    );
    const { calls, teamCalls } = await server.state();
    expect(
      teamCalls.filter(
        ({ recipe }: { recipe: string }) => recipe === 'grouping-split',
      ),
    ).toHaveLength(1);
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
    SELECT c.status, c.handoff, c.continuation, b.reservations, u.outcome,
      u.provider_error_code, u.input_tokens, u.output_tokens, u.cost_kind, u.amount_millionths
    FROM ai_subscription_calls c
    JOIN ai_input_budgets b ON b.id = c.basis JOIN ai_usage u ON u.id = c.id
    WHERE c.recipe = 'summary'
    ORDER BY u.finished_at_ms
  `,
      )
      .all(),
  );
}

const rejectionSettlement = {
  status: 'settled',
  handoff: 'indeterminate',
  continuation: null,
  reservations: 0,
  outcome: 'indeterminate',
  provider_error_code: 'claude-team-identity-or-billing',
  input_tokens: null,
  output_tokens: null,
  cost_kind: 'unknown',
  amount_millionths: null,
};

test.each([
  ['session-changed', ['session-changed', 'session', true, 1]],
  ['invalid-init', ['invalid-init', 'init', false, 0, ['model']]],
  ['invalid-init-post', ['invalid-init', 'init', true, 0, ['model']]],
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
  'emitted Team summary: %s keeps accounting separate from the private log',
  async (mode, entry) => {
    seedTeamSource();
    const server = await launch(
      undefined,
      false,
      false,
      undefined,
      'installed',
    );
    const { attest, scope } = await configureTeam(server, 'included');
    await server.state({ mode });
    const { address } = await postTeamMessage(
      server,
      1,
      'CPLAN',
      'invented-prompt-secret',
    );
    await server.client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
    const quota = mode === 'quota';
    const ambiguous = mode === 'ambiguity' || mode === 'lost-reply';
    const expected = {
      ...rejectionSettlement,
      ...(mode === 'invalid-init' && { handoff: 'not-sent' }),
      ...(mode === 'lost-reply' && { handoff: 'indeterminate' }),
      ...(mode === 'ambiguity' && { handoff: 'confirmed' }),
      ...(ambiguous && {
        status: 'settled',
        reservations: 0,
        provider_error_code: 'claude-team-ambiguous',
      }),
      ...(quota && {
        handoff: 'confirmed',
        status: 'settled',
        reservations: 0,
        outcome: 'failed',
        provider_error_code: 'claude-team-quota',
      }),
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
        expect(teamSummaryAttempts().at(-1)).toMatchObject({
          state: 'blocked',
          outcome: 'blocked',
        });
      },
      { timeout: 6000 },
    );
    const availability = await server.client.getAiSubscription({});
    if (quota)
      expect(availability).toMatchObject({
        status: 'paused',
        pause: null,
        availability: { reason: 'quota' },
        enabled: [],
      });
    else if (ambiguous)
      expect(availability).toMatchObject({ status: 'enabled', pause: null });
    else {
      expect(availability).toMatchObject({
        status: 'paused',
        pause: { reason: 'ambiguous', independentReview: true },
        enabled: [],
      });
      const rechecked = await server.client.updateAiSubscription({
        body: { action: 'check', expectedVersion: availability.version },
      });
      expect(rechecked.pause).toEqual(availability.pause);
    }
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'pending' } } },
    });

    expect(await server.state()).toMatchObject({
      calls: [],
      teamCalls: Array.from({ length: ambiguous ? 2 : 1 }, () => ({
        recipe: 'summary',
        limit: 4096,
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
          event: 'claude-team-runtime-rejection',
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
    seedTeamSource();
    const server = await launch(
      undefined,
      false,
      false,
      undefined,
      'installed',
    );
    const { attest, scope } = await configureTeam(server, 'included');
    await server.state({ mode: 'valid-none-init' });
    const {
      address,
      messages: [original],
    } = await postTeamMessage(server);
    await server.client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
    await vi.waitFor(
      async () => {
        await server.state({ advance: 5000 });
        expect(await server.conversationRead(address)).toMatchObject({
          row: {
            properties: {
              summary: { state: 'set', value: 'Synthetic Team summary.' },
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
      row: { properties: { summary: { value: 'Synthetic Team summary.' } } },
    });
    expect(await server.state({ advance: 60 * 60_000 })).toMatchObject({
      calls: [],
      teamCalls: [
        { recipe: 'summary', limit: 4096 },
        { recipe: 'summary', limit: 4096 },
      ],
      diagnosticSafe: true,
    });
    await server.stop();
  },
  30_000,
);

test('an admitted Team identity mismatch retries once after the owner checks the binding and resumes', async () => {
  seedTeamSource();
  const server = await launch(undefined, false, false, undefined, 'installed');
  const { attest, scope } = await configureTeam(server, 'included');
  await server.state({ mode: 'invalid-stream-model' });
  const { address } = await postTeamMessage(
    server,
    1,
    'CPLAN',
    'Synthetic summary',
  );
  await server.client.updateAiSubscription({
    body: { ...scope, action: 'enable', expectedVersion: attest.version },
  });
  const paused = await waitFor(
    async () => {
      await server.state({ advance: 5000 });
      const state = await server.client.getAiSubscription({});
      return state.pause?.reason === 'ambiguous' ? state : undefined;
    },
    { description: 'Team mismatch hold', deadlineMs: 6000, intervalMs: 25 },
  );
  expect(summarySettlements()).toEqual([rejectionSettlement]);
  expect(
    await server.client.listAiIncompleteChecks({ query: {} }),
  ).toMatchObject({
    items: [{ check: 'summary', condition: 'team-review', retryAtMs: null }],
  });
  await server.state({ mode: 'normal', advance: 20_000 });
  expect((await server.state()).teamCalls).toHaveLength(1);
  const checked = await server.client.updateAiSubscription({
    body: { action: 'check', expectedVersion: paused.version },
  });
  await server.client.updateAiSubscription({
    body: {
      ...scope,
      action: 'resume',
      expectedVersion: checked.version,
      pauseGeneration: paused.pause!.generation,
      acknowledgeHold: true,
    },
  });
  await vi.waitFor(async () => {
    await server.state({ advance: 5_000 });
    expect(await server.conversationRead(address)).toMatchObject({
      row: { properties: { summary: { state: 'set' } } },
    });
  });
  expect((await server.state({ advance: 100_000 })).teamCalls).toHaveLength(2);
  expect(summarySettlements()).toMatchObject([
    { outcome: 'indeterminate' },
    { outcome: 'success' },
  ]);
  expect(
    await server.client.listAiIncompleteChecks({ query: {} }),
  ).toMatchObject({
    items: [],
  });
  await server.stop();
});
