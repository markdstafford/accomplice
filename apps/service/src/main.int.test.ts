/// <reference lib="es2024.promise" />
import {
  createClient,
  type ViewStreamHandle,
  type ViewStreamState,
} from '@accomplice/sdk';
import type {
  StreamEvent,
  ViewMarker,
  ViewSnapshot,
} from '@accomplice/contract';
import { defaultMotionPreference } from '@accomplice/contract';
import {
  initialHealth,
  registerSourceChanges,
  slackLiveState,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  invalidMotionValues,
  motionValues,
} from './motion-config.test-support.js';
import {
  ReleasedContract,
  mediaType,
  readCatchUp,
} from './released-contract.test-support.js';
import { decodeMarker, encodeMarker } from './live/marker.js';
import {
  ApplicationDatabase,
  openCommittedReader,
  readLogHead,
  readLogRange,
} from '@accomplice/store';
import { viewChange, viewIds } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { mutateScratch, registerScratch } from './dev/scratch/actions.js';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { JobFixture } from './job-fixture.js';
import { acquireLocks } from './lock.js';
import {
  connectionRefused,
  freePort,
  openPort,
  requester,
  serviceStateDeadlineMs,
  waitForHealth,
} from './network.test-support.js';
import { ScratchCache } from './scratch-cache.test-support.js';
import { canonicalDirectory } from './settings.js';
import { waitFor } from './wait-for.test-support.js';
import {
  gapLogRecords,
  gapRecord,
} from './sources/history-log.test-support.js';

const forState = (description: string) => ({
  deadlineMs: serviceStateDeadlineMs,
  intervalMs: 50,
  description,
});

const launcher = fileURLToPath(
  new URL('./process-launcher.test-support.mjs', import.meta.url),
);
let root: string;
let accountHome: string;
let dataDirectory: string;
const children: { child: ChildProcess; closed: Promise<unknown> }[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'accomplice-process-'));
  accountHome = join(root, 'account home');
  dataDirectory = join(root, 'private data');
});
afterEach(async () => {
  for (const { child } of children) child.kill('SIGKILL');
  await Promise.all(children.splice(0).map(({ closed }) => closed));
  rmSync(root, { recursive: true, force: true });
});

function launch(
  port: number,
  data = dataDirectory,
  composition: 'development' | 'standard' = 'development',
  jobFixture?: JobFixture,
  options: {
    fixtures?: boolean;
    viewFixture?: boolean;
    secret?: string;
    replayLimit?: number;
    defaultLogLevel?: true;
  } = {},
) {
  const bearer = options.secret ?? randomBytes(32).toString('base64url');
  const child = fork(launcher, {
    execPath: process.execPath,
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    cwd: root, // Neither the repository nor the package working directory.
    env: {
      ...process.env,
      // Nx can set FORCE_COLOR while the caller has NO_COLOR. Node warns on stderr.
      FORCE_COLOR: undefined,
      ACCOMPLICE_PORT: String(port),
      ACCOMPLICE_DATA_DIR: data,
      ACCOMPLICE_SECRET_STORE: 'memory',
      ACCOMPLICE_LOG_LEVEL: options.defaultLogLevel ? undefined : 'trace',
      ACCOMPLICE_DEV_FIXTURES: options.fixtures ? '1' : '0',
      ACCOMPLICE_STREAM_REPLAY_LIMIT: String(options.replayLimit ?? 1000),
      HOME: join(root, 'changed-home'),
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout!.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr!.on('data', (chunk) => {
    stderr += String(chunk);
  });
  child.on('error', () => undefined);
  const closed = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  children.push({ child, closed });
  child.send({
    accountHome,
    bearer,
    composition,
    jobFixture,
    viewFixture: options.viewFixture,
  });
  const request = requester(port, bearer);
  const logs = () => readFileSync(join(data, 'service.log'), 'utf8');
  return {
    request,
    client: createClient({
      baseUrl: `http://127.0.0.1:${port}`,
      secret: bearer,
    }),
    bearer,
    logs,
    child,
    closed,
    async verifyExit(
      code: number | null,
      signal: NodeJS.Signals | null = null,
    ) {
      expect(await closed).toEqual({ code, signal });
      const clean =
        !stdout.includes(bearer) &&
        !stderr.includes(bearer) &&
        !logs().includes(bearer);
      expect(clean).toBe(true);
      expect(stdout).toBe('');
      expect(stderr).toBe('');
    },
  };
}

test('compiled boot logs the newly committed Slack startup hold at the default level', async () => {
  const port = await freePort();
  mkdirSync(dataDirectory);
  const filename = join(dataDirectory, 'accomplice.sqlite');
  const db = new ApplicationDatabase(filename);
  try {
    db.migrate();
    registerSourceChanges(db);
    const sourceId = randomUUID();
    const now = Date.now();
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          appId: 'AFIXTUREBOOT',
          workspaceId: 'TFIXTUREBOOT',
          workspaceName: 'Synthetic boot workspace',
          workspaceDomain: 'fixture',
          slackUserId: 'UFIXTUREBOOT',
          slackUserDisplayName: null,
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now), now);
      tx.db
        .insert(slackLiveState)
        .values({
          sourceId,
          binding: 'synthetic-previous-binding',
          opening: now - 2000,
          confirmed: now - 1000,
        })
        .run();
    });
  } finally {
    db.close();
  }
  // The memory store has no Slack credentials; only the durable startup
  // transition runs, with no contact with Slack.
  const service = launch(port, dataDirectory, 'standard', undefined, {
    defaultLogLevel: true,
  });
  await waitForHealth(service.request, 'ready');
  const reader = new Sqlite(filename, { readonly: true });
  try {
    expect(reader.prepare('SELECT held FROM slack_live_state').all()).toEqual([
      { held: 1 },
    ]);
  } finally {
    reader.close();
  }
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
  expect(gapLogRecords(service.logs())).toEqual([
    gapRecord({ reason: 'unknown' }),
  ]);
});

test('compiled duplicate exits before binding or opening SQLite, even with another data directory', async () => {
  const canonical = canonicalDirectory(accountHome);
  mkdirSync(canonical, { recursive: true });
  const release = acquireLocks(canonical, canonical);
  try {
    const duplicate = launch(43127);
    await duplicate.verifyExit(2);
    expect(duplicate.logs()).toContain('service already running');
    expect(duplicate.logs()).not.toContain('service starting');
    expect(existsSync(join(dataDirectory, 'accomplice.sqlite'))).toBe(false);
    expect(existsSync(join(root, 'changed-home'))).toBe(false);
  } finally {
    release();
  }
});

test('the listener stays responsive during a held migration and publishes ready after commit', async () => {
  const port = await freePort();
  mkdirSync(dataDirectory);
  const writer = new Sqlite(join(dataDirectory, 'accomplice.sqlite'), {
    timeout: 0,
  });
  writer.pragma('journal_mode = WAL');
  writer.exec('BEGIN IMMEDIATE');
  const service = launch(port);
  try {
    expect(
      (await waitForHealth(service.request, 'starting')).json(),
    ).toMatchObject({ database: 'unavailable' });
    expect((await requester(port)('/health')).status).toBe(401);
    for (const path of ['/v1/config/dev.test/key', '/unknown']) {
      const response = await service.request(path, 'PUT', {
        invalid: 'not parsed',
      });
      expect([response.status, response.json().error.code]).toEqual([
        503,
        'starting',
      ]);
    }
    expect(
      writer
        .prepare("SELECT name FROM sqlite_master WHERE name = 'config_records'")
        .get(),
    ).toBeUndefined();
  } finally {
    writer.close();
  }
  expect((await waitForHealth(service.request, 'ready')).json()).toMatchObject({
    database: 'ok',
  });
  expect((await service.request('/unknown')).status).toBe(404);
  expect((await requester(port)('/health')).status).toBe(401);
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 30_000);

test('SIGKILL releases the locks and the replacement reads the committed revision', async () => {
  const port = await freePort();
  const original = launch(port);
  await waitForHealth(original.request, 'ready');
  const path = '/v1/config/dev.test';
  const value = { enabled: true, credential: { secretRef: 'test' } };
  const written = (
    await original.request(`${path}/first`, 'PUT', { value })
  ).json();
  expect(written).toMatchObject({ value, revision: 1 });

  const override = join(root, 'different override');
  const duplicate = launch(port, override);
  await duplicate.verifyExit(2);
  expect(duplicate.logs()).toContain('service already running');
  expect(existsSync(join(override, 'accomplice.sqlite'))).toBe(false);
  expect((await original.request('/health')).json().status).toBe('ready');

  original.child.kill('SIGKILL');
  await original.verifyExit(null, 'SIGKILL');
  const replacement = launch(port);
  await waitForHealth(replacement.request, 'ready');
  expect((await original.request('/health')).status).toBe(401);
  expect((await replacement.request(path)).json()).toEqual({
    namespace: 'dev.test',
    records: [written],
  });
  replacement.child.kill('SIGINT');
  await replacement.verifyExit(0);

  const standard = launch(port, dataDirectory, 'standard');
  await waitForHealth(standard.request, 'ready');
  expect((await standard.request(path)).status).toBe(404);
  standard.child.kill('SIGTERM');
  await standard.verifyExit(0);
}, 45_000);

test('bind and migration failures do not retain locks', async () => {
  const bound = await openPort();
  try {
    const blocked = launch(bound.port);
    await blocked.verifyExit(1);
    expect(blocked.logs()).toContain('"stage":"bind"');
    expect(existsSync(join(dataDirectory, 'accomplice.sqlite'))).toBe(false);
  } finally {
    await bound.close();
  }

  const filename = join(dataDirectory, 'accomplice.sqlite');
  const db = new Sqlite(filename);
  db.exec('CREATE TABLE config_records (obstruction text)');
  db.close();

  const failed = launch(bound.port);
  await failed.verifyExit(1);
  expect(failed.logs()).toContain('"stage":"migration"');
  const repair = new Sqlite(filename);
  repair.exec('DROP TABLE config_records');
  repair.close();
  const repaired = launch(bound.port);
  await waitForHealth(repaired.request, 'ready');
  repaired.child.kill('SIGTERM');
  await repaired.verifyExit(0);
}, 30_000);

test('ui.motion persists across compositions and retry does not write a second revision', async () => {
  const port = await freePort();
  const standard = launch(port, dataDirectory, 'standard');
  await waitForHealth(standard.request, 'ready');
  const namespace = '/v1/config/ui';
  const path = `${namespace}/motion`;
  const initial = await standard.request(namespace);
  expect(initial.status).toBe(200);
  expect(initial.json()).toEqual({ namespace: 'ui', records: [] });
  expect(defaultMotionPreference.style).toBe('slide');

  const unauthorized = await requester(port)(path, 'PUT', {
    value: motionValues[0],
  });
  expect([unauthorized.status, unauthorized.json().error.code]).toEqual([
    401,
    'unauthorized',
  ]);
  for (const [key, value] of [
    ['other', motionValues[0]],
    ...invalidMotionValues.map((value) => ['motion', value] as const),
  ] as const) {
    const invalid = await standard.request(`${namespace}/${key}`, 'PUT', {
      value,
    });
    expect([invalid.status, invalid.json().error.code]).toEqual([
      400,
      'invalid_config',
    ]);
  }
  const invalidEnvelope = await standard.request(path, 'PUT', {
    motion: 'slide',
  });
  expect([invalidEnvelope.status, invalidEnvelope.json().error.code]).toEqual([
    400,
    'invalid_request',
  ]);

  let committed: unknown;
  for (const [index, value] of motionValues.entries()) {
    const identity = randomUUID();
    const saved = await standard.request(path, 'PUT', { value }, identity);
    expect(saved.status).toBe(200);
    committed = saved.json();
    expect(committed).toMatchObject({
      namespace: 'ui',
      key: 'motion',
      value,
      revision: index + 1,
    });
    const retry = await standard.request(path, 'PUT', { value }, identity);
    expect(retry.status).toBe(200);
    expect(retry.json()).toEqual(committed);
  }
  standard.child.kill('SIGTERM');
  await standard.verifyExit(0);

  const development = launch(port);
  await waitForHealth(development.request, 'ready');
  const after = await development.request(namespace);
  expect(after.status).toBe(200);
  expect(after.json()).toEqual({ namespace: 'ui', records: [committed] });
  const invalid = await development.request(path, 'PUT', { value: 'calm' });
  expect([invalid.status, invalid.json().error.code]).toEqual([
    400,
    'invalid_config',
  ]);
  expect((await development.request(namespace)).json()).toEqual(after.json());
  development.child.kill('SIGTERM');
  await development.verifyExit(0);
}, 30_000);

test('a shutdown signal during migration closes HTTP before the worker settles and never publishes ready', async () => {
  const port = await freePort();
  mkdirSync(dataDirectory);
  const writer = new Sqlite(join(dataDirectory, 'accomplice.sqlite'), {
    timeout: 0,
  });
  writer.pragma('journal_mode = WAL');
  writer.exec('BEGIN IMMEDIATE');
  const service = launch(port);
  try {
    await waitForHealth(service.request, 'starting');
    service.child.kill('SIGTERM');
    await waitFor(async (signal) => {
      try {
        const reply = await service.request(
          '/health',
          'GET',
          undefined,
          undefined,
          signal,
        );
        if (reply.status === 200) expect(reply.json().status).toBe('starting');
      } catch (error) {
        // Only a refusal proves the listener is gone. Shutdown also tears down
        // the probe's pooled connection, which surfaces as a reset, a broken
        // pipe, or an unspecified socket close; the next probe reconnects.
        if (connectionRefused(error)) return true;
        const code =
          error instanceof TypeError
            ? (error.cause as NodeJS.ErrnoException | undefined)?.code
            : undefined;
        if (
          code === 'ECONNRESET' ||
          code === 'EPIPE' ||
          code === 'UND_ERR_SOCKET'
        )
          return;
        throw error;
      }
    }, forState('the listener to stop accepting connections'));
  } finally {
    writer.close();
  }
  await service.verifyExit(0);
  expect(service.logs()).not.toContain('service ready');
}, 30_000);

test.each(['seed-pending', 'seed-running'] as const)(
  'SIGKILL after %s recovers exactly one durable effect and successful completion',
  async (fixture) => {
    const port = await freePort();
    const original = launch(port, dataDirectory, 'standard', fixture);
    await waitForHealth(original.request, 'ready');
    const filename = join(dataDirectory, 'accomplice.sqlite');
    const read = (query: string) => {
      const db = new Sqlite(filename, { readonly: true });
      try {
        return db.prepare(query).all();
      } finally {
        db.close();
      }
    };
    if (fixture === 'seed-running') {
      await waitFor(
        () =>
          read(
            "SELECT id FROM jobs WHERE type = 'fixture.refresh' AND state = 'running'",
          )[0],
        forState('the fixture claim to commit'),
      );
    }
    // Ready implies that all recovery transactions, including the synthetic producer, committed.
    expect(
      read(
        "SELECT position, subject_id FROM change_log WHERE kind = 'fixture.input'",
      ),
    ).toEqual([{ position: 1, subject_id: 'one' }]);
    expect(
      read("SELECT state FROM jobs WHERE type = 'fixture.refresh'"),
    ).toEqual([{ state: fixture === 'seed-pending' ? 'pending' : 'running' }]);
    expect(read('SELECT id FROM fixture_effects')).toEqual([]);
    expect(
      read(`SELECT outcome FROM job_attempts a JOIN jobs j ON a.job_id = j.id
      WHERE j.type = 'fixture.refresh'`),
    ).toEqual(fixture === 'seed-running' ? [{ outcome: null }] : []);
    original.child.kill('SIGKILL');
    await original.verifyExit(null, 'SIGKILL');

    const replacement = launch(port, dataDirectory, 'standard', 'resume');
    await waitForHealth(replacement.request, 'ready');
    await waitFor(
      () =>
        read(
          "SELECT id FROM jobs WHERE type = 'fixture.refresh' AND state = 'done'",
        )[0],
      forState('the recovered fixture job to finish'),
    );
    expect(read('SELECT id FROM fixture_effects')).toEqual([{ id: 'one' }]);
    expect(
      read(
        "SELECT position, subject_id FROM change_log WHERE kind = 'fixture.input'",
      ),
    ).toEqual([{ position: 1, subject_id: 'one' }]);
    expect(
      read(`SELECT outcome FROM job_attempts a JOIN jobs j ON a.job_id = j.id
      WHERE j.type = 'fixture.refresh' ORDER BY a.rowid`),
    ).toEqual(
      fixture === 'seed-running'
        ? [{ outcome: 'lease-expired-retry' }, { outcome: 'committed-current' }]
        : [{ outcome: 'committed-current' }],
    );
    replacement.child.kill('SIGTERM');
    await replacement.verifyExit(0);
  },
  45_000,
);

type Client = ReturnType<typeof createClient>;

function collect(
  client: Client,
  view: string,
  marker?: ViewMarker,
  callbacks: {
    onState?: (state: ViewStreamState) => void;
    onEvent?: (
      event: StreamEvent,
      handle: ViewStreamHandle,
    ) => void | Promise<void>;
  } = {},
) {
  const events: StreamEvent[] = [];
  const live = Promise.withResolvers<void>();
  const handle = client.openViewStream({
    views: [view],
    ...(marker ? { marker } : {}),
    onState(state) {
      callbacks.onState?.(state);
      if (state.status === 'live') live.resolve();
    },
    onEvent(event) {
      events.push(event);
      return callbacks.onEvent?.(event, handle);
    },
  });
  void handle.completion.catch(live.reject);
  void live.promise.catch(() => undefined);
  return { events, handle, live: live.promise };
}

const scratchSnapshot = (client: Client) =>
  client.getViewSnapshot({ params: { viewId: 'scratch' } });
const contents = ({ items, count }: ViewSnapshot) => ({ items, count });

function followScratch(client: Client, initial: ViewSnapshot) {
  const cache = new ScratchCache();
  cache.install(initial);
  const states: ViewStreamState[] = [];
  const events: StreamEvent[] = [];
  let terminal: { error: unknown } | undefined;
  const handle = client.openViewStream({
    views: ['scratch'],
    marker: initial.marker,
    onState(state) {
      states.push(state);
      if (state.status === 'snapshot-required') cache.invalidate();
      if (state.status === 'reconciling' && state.replacementSnapshot)
        cache.install(state.replacementSnapshot);
    },
    onEvent(event) {
      events.push(event);
      cache.apply(event);
    },
  });
  void handle.completion.catch((error: unknown) => {
    terminal = { error };
  });
  return {
    cache,
    states,
    events,
    handle,
    until: (predicate: () => boolean) =>
      waitFor(() => {
        if (terminal) throw terminal.error;
        return predicate() ? true : undefined;
      }, forState('the SDK stream checkpoint')),
  };
}

// Seeds 40 scratch positions. Startup may already have written log entries of
// its own, so positions are relative to `base`, the head before seeding.
async function scratchAt40(
  client: Client,
): Promise<{ initial: ViewSnapshot; base: number }> {
  const base = decodeMarker((await scratchSnapshot(client)).marker)!.position;
  for (const id of ['one', 'two'])
    await client.createScratchItem({ body: { id, title: id, rank: 1 } });
  for (let i = 0; i < 36; i++)
    await client.setScratchTitle({
      params: { id: 'one' },
      body: { title: 'seed' + i },
    });
  const initial = await scratchSnapshot(client);
  expect(decodeMarker(initial.marker)?.position).toBe(base + 40);
  return { initial, base };
}

test('every released route on the emitted service satisfies the committed baseline with scratch disabled', async () => {
  const port = await freePort();
  const service = launch(port, dataDirectory, 'development', 'seed-pending', {
    viewFixture: true,
  });
  await waitForHealth(service.request, 'ready');
  const released = new ReleasedContract();
  async function rest(
    template: string,
    method: string,
    path: string,
    expected: number,
    data?: unknown,
    key?: string,
  ) {
    const { status, body, headers } = await service.request(
      path,
      method,
      data,
      key,
    );
    expect(status).toBe(expected);
    const payload = body ? (JSON.parse(body) as unknown) : undefined;
    released.validate(template, method, status, mediaType(headers), payload);
    return payload;
  }
  await rest('/health', 'GET', '/health', 200);
  const config = {
    value: { enabled: true, credential: { secretRef: 'fixture' } },
  };
  await rest(
    '/v1/config/{namespace}/{key}',
    'PUT',
    '/v1/config/dev.test/key',
    200,
    config,
  );
  await rest('/v1/config/{namespace}', 'GET', '/v1/config/dev.test', 200);
  await rest('/v1/config/{namespace}', 'GET', '/v1/config/unknown', 404);
  const secretPath = '/v1/secrets/{name}';
  const secret = '/v1/secrets/fixture';
  await rest(
    secretPath,
    'PUT',
    secret,
    200,
    { value: 'synthetic-value' },
    'save-fixture',
  );
  await rest(
    secretPath,
    'PUT',
    secret,
    409,
    { value: 'synthetic-different' },
    'save-fixture',
  );
  await rest(secretPath, 'GET', secret, 200);
  await rest(secretPath, 'DELETE', secret, 204, undefined, 'remove-fixture');
  await rest(secretPath, 'DELETE', secret, 204, undefined, 'remove-fixture');

  const snapshotPath = '/v1/views/{viewId}/snapshot';
  await rest(snapshotPath, 'GET', '/v1/views/scratch/snapshot', 404);
  await rest('/v1/stream', 'GET', '/v1/stream?views=scratch', 404);
  const snapshot = await rest(
    snapshotPath,
    'GET',
    '/v1/views/proof/snapshot',
    200,
  );
  expect(snapshot).toMatchObject({
    count: 1,
    items: [{ fields: { score: 17 } }],
  });
  const databaseId = decodeMarker(
    (snapshot as { marker: string }).marker,
  )!.databaseId;
  const after = encodeMarker(databaseId, 0);
  const response = await fetch(
    `http://127.0.0.1:${port}/v1/stream?views=proof&after=${after}`,
    {
      headers: { authorization: `Bearer ${service.bearer}` },
      signal: AbortSignal.timeout(serviceStateDeadlineMs),
    },
  );
  expect(response.status).toBe(200);
  const events: unknown[] = [];
  await readCatchUp(response, (value) => {
    released.validate(
      '/v1/stream',
      'GET',
      response.status,
      mediaType(response.headers),
      value,
    );
    events.push(value);
  });
  expect(events[0]).toEqual({
    type: 'left',
    position: 1,
    viewId: 'proof',
    itemRef: { kind: 'fixture', id: 'one' },
  });
  expect(released.missingSuccessfulOperations()).toEqual([]);
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 30_000);

test('emitted standard composition cannot enable scratch', async () => {
  const port = await freePort();
  const service = launch(port, dataDirectory, 'standard', undefined, {
    fixtures: true,
  });
  await waitForHealth(service.request, 'ready');
  expect(
    (
      await service.request('/v1/dev/scratch/items', 'POST', {
        id: 'one',
        title: 'Demo',
        rank: 1,
      })
    ).status,
  ).toBe(404);
  expect((await service.request('/v1/views/scratch/snapshot')).status).toBe(
    404,
  );
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 30_000);

// Health can become ready before the built-in views commit their startup
// change. Wait for both before pinning positions in the shared change log.
async function waitForReplayReady(service: ReturnType<typeof launch>) {
  await waitForHealth(service.request, 'ready');
  await waitFor(async (signal) => {
    const response = await service.request(
      '/v1/views',
      'GET',
      undefined,
      undefined,
      signal,
    );
    if (response.status === 503) return;
    expect(response.status).toBe(200);
    return response;
  }, forState('the built-in projection to settle'));
}

test('emitted service and SDK resume a partial replay and withdraw refs outside the followed view', async () => {
  const port = await freePort();
  const fixtures = {
    fixtures: true,
    viewFixture: true,
  };
  let service = launch(port, dataDirectory, 'development', undefined, fixtures);
  await waitForReplayReady(service);
  const one = { kind: 'scratch', id: 'one' };
  const two = { kind: 'scratch', id: 'two' };
  for (const { id } of [one, two])
    await service.client.createScratchItem({
      body: { id, title: id, rank: 1 },
    });
  const scratch = await scratchSnapshot(service.client);
  const proof = await service.client.getViewSnapshot({
    params: { viewId: 'proof' },
  });
  expect(proof.items.map(({ itemRef }) => itemRef)).not.toContainEqual(two);
  expect(proof.marker).toBe(scratch.marker);
  const baseline = decodeMarker(scratch.marker)!;
  await service.client.setScratchTitle({
    params: { id: one.id },
    body: { title: 'permitted' },
  });
  await service.client.hideScratchItem({ params: { id: 'two' } });
  const readReplayRange = () => {
    const reader = openCommittedReader(
      join(dataDirectory, 'accomplice.sqlite'),
    );
    try {
      return reader.readCommitted((db) => {
        const { databaseId, head } = readLogHead(db);
        return {
          databaseId,
          head,
          rows: readLogRange(db, baseline.position, head),
        };
      });
    } finally {
      reader.close();
    }
  };
  const committed = readReplayRange();
  expect(committed.databaseId).toBe(baseline.databaseId);
  expect(committed.rows).toMatchObject([
    { kind: 'scratch.property', subjectKind: one.kind, subjectId: one.id },
    {
      kind: 'scratch.withdrawn',
      subjectKind: two.kind,
      subjectId: two.id,
      withdrawal: true,
    },
    { kind: 'scratch.count', subjectKind: two.kind, subjectId: two.id },
  ]);
  const [edit, hidden, count] = committed.rows;
  const withdrawal = {
    type: 'withdrawn',
    position: hidden!.position,
    early: true,
    itemRefs: [two],
  };
  const replay = (view: string, marker: ViewMarker, interrupt = false) =>
    collect(service.client, view, marker, {
      onState(state) {
        expect(state).not.toMatchObject({ status: 'snapshot-required' });
        expect(state).not.toHaveProperty('replacementSnapshot');
      },
      async onEvent(event, handle) {
        if (interrupt) {
          expect(event).toEqual(withdrawal);
          handle.close();
        } else if (event.type === 'caught-up') {
          // Check while the callback is still pending, before the SDK can save the marker.
          await Promise.resolve();
          expect(handle.marker).toBe(marker);
        }
      },
    });
  const partial = replay('scratch', scratch.marker, true);
  await partial.handle.completion;
  expect(partial.handle.marker).toBe(scratch.marker);
  expect(partial.events).toEqual([withdrawal]);

  // A process restart does not change the retained marker domain.
  service.child.kill('SIGKILL');
  await service.verifyExit(null, 'SIGKILL');
  service = launch(port, dataDirectory, 'development', undefined, {
    ...fixtures,
    secret: service.bearer,
  });
  await waitForReplayReady(service);
  const restarted = readReplayRange();
  expect(restarted.databaseId).toBe(committed.databaseId);
  expect(restarted.rows.slice(0, committed.rows.length)).toEqual(
    committed.rows,
  );
  // Startup rebuilds the built-ins even when empty. The checkpoint advances
  // to the wake entry without producing a scratch or proof event.
  expect(restarted.head).toBe(committed.head + 1);
  expect(restarted.rows.slice(committed.rows.length)).toMatchObject([
    {
      position: restarted.head,
      kind: viewChange,
      subjectKind: 'conversation',
      subjectId: viewIds[0],
      viewHints: [viewIds[0]],
      withdrawal: false,
      requiresResnapshot: false,
      data: { view: viewIds[0], event: 'settled', after: 'start' },
    },
  ]);
  const headMarker = encodeMarker(restarted.databaseId, restarted.head);
  const caughtUp = {
    type: 'caught-up',
    position: restarted.head,
    marker: headMarker,
  };
  const resumed = replay('scratch', partial.handle.marker!);
  const offView = replay('proof', proof.marker);
  try {
    await waitFor(
      () => Promise.all([resumed.live, offView.live]),
      forState('both replay streams to catch up'),
    );
    expect(resumed.events).toEqual([
      withdrawal,
      {
        type: 'property',
        position: edit!.position,
        itemRef: one,
        fields: { title: 'permitted' },
      },
      { type: 'count', position: count!.position, viewId: 'scratch', count: 1 },
      caughtUp,
    ]);
    expect(offView.events).toEqual([withdrawal, caughtUp]);
    expect(resumed.handle.marker).toBe(headMarker);
    expect(offView.handle.marker).toBe(headMarker);
  } finally {
    resumed.handle.close();
    offView.handle.close();
    await Promise.all([resumed.handle.completion, offView.handle.completion]);
  }
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 45_000);

test('an already open SDK handle holds back and reconnects across a process restart', async () => {
  const port = await freePort();
  const original = launch(port, dataDirectory, 'development', undefined, {
    fixtures: true,
  });
  await waitForReplayReady(original);
  await original.client.createScratchItem({
    body: { id: 'one', title: 'before restart', rank: 1 },
  });
  const initial = await scratchSnapshot(original.client);
  const follow = followScratch(original.client, initial);
  const { cache, states, events, handle } = follow;
  try {
    await follow.until(() => states.at(-1)?.status === 'live');
    expect(handle.marker).toBe(initial.marker);
    const liveIndex = states.length;
    original.child.kill('SIGKILL');
    await original.verifyExit(null, 'SIGKILL');
    await follow.until(() =>
      states
        .slice(liveIndex)
        .some((state) => state.status === 'connecting' && state.heldBack),
    );
    expect(handle.marker).toBe(initial.marker);

    const replacement = launch(port, dataDirectory, 'development', undefined, {
      fixtures: true,
      secret: original.bearer,
    });
    await waitForReplayReady(replacement);
    await replacement.client.setScratchTitle({
      params: { id: 'one' },
      body: { title: 'after restart' },
    });
    await replacement.client.createScratchItem({
      body: { id: 'two', title: 'new after restart', rank: 0 },
    });
    const expected = await scratchSnapshot(replacement.client);
    await follow.until(
      () =>
        states.at(-1)?.status === 'live' && handle.marker === expected.marker,
    );
    expect(
      states
        .slice(liveIndex)
        .some(
          (state) =>
            state.status === 'reconciling' && !state.replacementSnapshot,
        ),
    ).toBe(true);
    expect(
      states.some(
        (state) =>
          state.status === 'snapshot-required' ||
          'replacementSnapshot' in state,
      ),
    ).toBe(false);
    expect(cache.view).toEqual(contents(expected));
    expect(events.filter((event) => event.type === 'property')).toMatchObject([
      { fields: { title: 'after restart' } },
    ]);
    handle.close();
    await handle.completion;
    replacement.child.kill('SIGTERM');
    await replacement.verifyExit(0);
  } finally {
    handle.close();
    await handle.completion;
  }
}, 65_000);

test.each([false, true])(
  'SDK gap suppresses an edit at 41 when access is lost at 43 (restored: %s)',
  async (restore) => {
    const port = await freePort();
    const service = launch(port, dataDirectory, 'development', undefined, {
      fixtures: true,
    });
    await waitForReplayReady(service);
    const client = service.client;
    const { initial, base } = await scratchAt40(client);
    const privateTitle = 'private edit not to publish';
    await client.setScratchTitle({
      params: { id: 'two' },
      body: { title: privateTitle },
    }); // 41
    await client.setScratchTitle({
      params: { id: 'one' },
      body: { title: 'permitted' },
    }); // 42
    await client.hideScratchItem({ params: { id: 'two' } }); // 43 withdrawal, 44 count
    if (restore) {
      await client.setScratchTitle({
        params: { id: 'two' },
        body: { title: 'current after restoration' },
      }); // 45
      await client.setScratchRank({ params: { id: 'two' }, body: { rank: 0 } }); // 46
      await client.restoreScratchItem({ params: { id: 'two' } }); // 47 entered, 48 count
    }
    const expected = await scratchSnapshot(client);
    const follow = followScratch(client, initial);
    const { cache, events, handle, states } = follow;
    try {
      await follow.until(() => states.at(-1)?.status === 'live');
      expect(events.slice(0, 2)).toMatchObject([
        {
          type: 'withdrawn',
          position: base + 43,
          early: true,
          itemRefs: [{ id: 'two' }],
        },
        {
          type: 'property',
          position: base + 42,
          fields: { title: 'permitted' },
        },
      ]);
      expect(events.some(({ position }) => position === base + 41)).toBe(false);
      expect(JSON.stringify(events)).not.toContain(privateTitle);
      const entries = events.filter(({ type }) => type === 'entered');
      expect(entries).toMatchObject(
        restore
          ? [
              {
                position: base + 47,
                itemRef: { id: 'two' },
                row: {
                  fields: { title: 'current after restoration', rank: 0 },
                },
              },
            ]
          : [],
      );
      expect(cache.view).toEqual(contents(expected));
      expect(handle.marker).toBe(expected.marker);
    } finally {
      handle.close();
      await handle.completion;
    }
    service.child.kill('SIGTERM');
    await service.verifyExit(0);
  },
  30_000,
);

test('16 emitted streams and fixed-seed concurrent snapshots match committed scratch state', async () => {
  const port = await freePort();
  const service = launch(port, dataDirectory, 'development', undefined, {
    fixtures: true,
    replayLimit: 2,
  });
  await waitForReplayReady(service);
  const client = service.client;
  const checkpoint = async () =>
    client.getViewSnapshot({ params: { viewId: 'scratch' } });
  const items = Array.from({ length: 8 }, (_, i) => ({
    id: 'item' + i,
    title: 'initial' + i,
    rank: i,
  }));
  for (const body of items) await client.createScratchItem({ body });
  const baseline = (await checkpoint()).marker;
  const first = decodeMarker(baseline)!.position;
  const streams = Array.from({ length: 16 }, () =>
    collect(client, 'scratch', baseline),
  );
  const handles: ViewStreamHandle[] = streams.map((stream) => stream.handle);
  try {
    await waitFor(
      () => Promise.all(streams.map((stream) => stream.live)),
      forState('all 16 streams to catch up'),
    );
    let seed = 91237;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const model = new Map([[first, structuredClone(items)]]);
    const snapshots = [];
    const writes = 36;
    const range: number[] = [];
    for (let j = 1; j <= writes; ++j) {
      const chosen = items[random() % items.length]!;
      const before = checkpoint();
      if (j % 2 === 0) {
        chosen.rank = j + 100;
        await client.setScratchRank({
          params: { id: chosen.id },
          body: { rank: chosen.rank },
        });
      } else {
        chosen.title = 'edit' + j;
        await client.setScratchTitle({
          params: { id: chosen.id },
          body: { title: chosen.title },
        });
      }
      model.set(first + j, structuredClone(items));
      range.push(first + j);
      snapshots.push(await before);
    }
    for (const snapshot of snapshots) {
      const state = model.get(decodeMarker(snapshot.marker)!.position)!;
      expect(snapshot.count).toBe(state.length);
      expect(snapshot.items).toEqual(
        [...state]
          .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))
          .map(({ id, title, rank }) => ({
            itemRef: { kind: 'scratch', id },
            fields: { title, rank },
          })),
      );
    }
    await waitFor(
      () =>
        streams.every(
          ({ handle }) =>
            handle.marker &&
            decodeMarker(handle.marker)?.position === first + writes,
        ) || undefined,
      forState('all 16 streams to deliver the committed range'),
    );
    for (const { events } of streams)
      expect(
        events
          .filter(({ type }) => type === 'moved' || type === 'property')
          .map(({ position }) => position),
      ).toEqual(range);
    const waits = service
      .logs()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { code?: string; waitMs?: number })
      .filter(({ code }) => code === 'writer_admitted')
      .map(({ waitMs }) => waitMs!);
    expect(waits.length).toBeGreaterThanOrEqual(writes);
    // Recorded, not asserted: the 250 ms target depends on the runner.
    console.info('Longest writer permit wait:', Math.max(...waits), 'ms');
  } finally {
    for (const handle of handles) handle.close();
    await Promise.all(handles.map((handle) => handle.completion));
  }
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 60_000);

test('all emitted replay rejections require an acknowledged SDK replacement', async () => {
  mkdirSync(dataDirectory);
  const db = new ApplicationDatabase(join(dataDirectory, 'accomplice.sqlite'));
  let databaseId: string;
  try {
    db.migrate();
    registerScratch(db);
    const update = (title: string) =>
      db.transaction((tx) =>
        mutateScratch(tx, {
          route: 'setScratchTitle',
          params: { id: 'one' },
          body: { title },
        }),
      );
    db.changeLog.registerKind('fixture.unsafe', {});
    for (const item of [
      { id: 'one', rank: 9 },
      { id: 'two', rank: 5 },
      { id: 'three', rank: -1 },
    ])
      db.transaction((tx) =>
        mutateScratch(tx, {
          route: 'createScratchItem',
          params: undefined,
          body: { ...item, title: item.id },
        }),
      );
    db.transaction((tx) =>
      tx.recordChange({
        kind: 'fixture.unsafe',
        subjectKind: 'scratch',
        subjectId: 'one',
        data: {},
        requiresResnapshot: true,
      }),
    );
    for (const title of [
      'revision-8',
      'revision-9',
      'revision-10',
      'revision-11',
    ])
      update(title);
    databaseId = db.transaction(({ db }) => {
      db.run(sql`DELETE FROM change_log WHERE position = 1`);
      db.run(sql`UPDATE meta SET change_log_oldest_retained = 2`);
      return db.get<{ databaseId: string }>(
        sql`SELECT database_id AS databaseId FROM meta`,
      )!.databaseId;
    });
  } finally {
    db.close();
  }

  const port = await freePort();
  const service = launch(port, dataDirectory, 'development', undefined, {
    fixtures: true,
    replayLimit: 2,
  });
  await waitForReplayReady(service);
  const expected = await scratchSnapshot(service.client);
  expect(expected.items.map((item) => item.itemRef.id)).toEqual([
    'three',
    'two',
    'one',
  ]);
  expect(expected.count).toBe(3);
  for (const [after, reason] of [
    [encodeMarker('foreign-database', 0), 'unknown-database'],
    [encodeMarker(databaseId, 0), 'too-old'],
    [
      encodeMarker(databaseId, decodeMarker(expected.marker)!.position + 1),
      'ahead-of-head',
    ],
    [encodeMarker(databaseId, 1), 'not-replayable'],
    [encodeMarker(databaseId, 7), 'gap-too-large'],
  ] as const) {
    const stale: ViewSnapshot = {
      viewId: 'scratch',
      marker: after,
      count: 1,
      items: [
        {
          itemRef: { kind: 'scratch', id: 'phantom' },
          fields: { title: 'stale cache', rank: 0 },
        },
      ],
    };
    const follow = followScratch(service.client, stale);
    const { cache, events, handle, states } = follow;
    try {
      await follow.until(() => states.at(-1)?.status === 'live');
      expect(
        states.filter((state) => state.status === 'snapshot-required'),
      ).toEqual([{ status: 'snapshot-required', heldBack: true, reason }]);
      expect(states.filter((state) => 'replacementSnapshot' in state)).toEqual([
        {
          status: 'reconciling',
          heldBack: true,
          replacementSnapshot: expected,
        },
      ]);
      expect(events.map(({ type }) => type)).toEqual([
        'snapshot-required',
        'caught-up',
      ]);
      expect(cache.view).toEqual(contents(expected));
      expect(handle.marker).toBe(expected.marker);
    } finally {
      handle.close();
      await handle.completion;
    }
  }
  service.child.kill('SIGTERM');
  await service.verifyExit(0);
}, 75_000);

// THROWAWAY (#181 proof): fails only where the macOS native smoke runs.
test('THROWAWAY #181: a failing macOS-only native check', () => {
  expect(process.platform).not.toBe('darwin');
});
