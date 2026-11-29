import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
  freePort,
  openPort,
  poll,
  requester,
  waitForHealth,
} from './network.test-support.js';
import { canonicalDirectory } from './settings.js';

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
) {
  const bearer = randomBytes(32).toString('base64url');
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
      ACCOMPLICE_LOG_LEVEL: 'trace',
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
  child.send({ accountHome, bearer, composition, jobFixture });
  const request = requester(port, bearer);
  const logs = () => readFileSync(join(data, 'service.log'), 'utf8');
  return {
    request,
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
}, 10_000);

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
}, 15_000);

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
}, 10_000);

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
    await poll(async () => {
      try {
        const reply = await service.request('/health');
        if (reply.status === 200) expect(reply.json().status).toBe('starting');
      } catch (error) {
        if (error instanceof TypeError) return true;
        throw error;
      }
    });
  } finally {
    writer.close();
  }
  await service.verifyExit(0);
  expect(service.logs()).not.toContain('service ready');
}, 10_000);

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
      await poll(
        async () =>
          read(
            "SELECT id FROM jobs WHERE type = 'fixture.refresh' AND state = 'running'",
          )[0],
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
    await poll(
      async () =>
        read(
          "SELECT id FROM jobs WHERE type = 'fixture.refresh' AND state = 'done'",
        )[0],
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
  15_000,
);
