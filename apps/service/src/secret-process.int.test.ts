import { fork, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, beforeEach, expect, test } from 'vitest';

const launcher = new URL('./secret-process.test-support.mjs', import.meta.url);
const name = 'fixture';
const a = 'synthetic-value-a-610f96f2';
const b = 'synthetic-value-b-1ab1f773';
let directory: string;
let bearer: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'accomplice-secret-crash-'));
  bearer = randomBytes(32).toString('base64url');
});
afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'exit');
      child.kill('SIGKILL');
      await closed;
    }),
  );
  rmSync(directory, { recursive: true, force: true });
});

async function launch() {
  const child = fork(launcher, {
    execPath: process.execPath,
    execArgv: [],
    cwd: directory,
    env: { ...process.env, FORCE_COLOR: undefined },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  let stdio = '';
  child.stdout!.on('data', (data) => {
    stdio += String(data);
  });
  child.stderr!.on('data', (data) => {
    stdio += String(data);
  });
  const exchange = async (payload: object) => {
    const message = once(child, 'message');
    child.send(payload);
    return (await message)[0] as unknown;
  };
  expect(await exchange({ directory, bearer })).toEqual({ kind: 'ready' });
  return {
    request: (
      method: string,
      identity: string,
      value?: string,
      barrier?: 'committed' | 'staged',
    ) => exchange({ op: 'request', method, name, identity, value, barrier }),
    collect: () => exchange({ op: 'collect' }),
    async stop(crash = false) {
      const closed = once(child, 'close');
      if (crash) child.kill('SIGKILL');
      else child.send({ op: 'stop' });
      expect(await closed).toEqual(crash ? [null, 'SIGKILL'] : [0, null]);
      expect(stdio === '').toBe(true);
    },
  };
}

function inspect<T>(read: (db: Sqlite.Database) => T): T {
  const db = new Sqlite(join(directory, 'db.sqlite'), { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function active() {
  const slot = inspect((db) =>
    db
      .prepare('SELECT slot FROM secret_bindings WHERE name = ?')
      .pluck()
      .get(name),
  ) as string | undefined | null;
  return slot
    ? readFileSync(join(directory, 'slots', slot), 'utf8')
    : undefined;
}

test.each(['PUT', 'DELETE'])(
  'lost %s success replays after restart and never changes newer credential B',
  async (method) => {
    let server = await launch();
    if (method === 'DELETE') await server.request('PUT', 'first', a);
    const body = method === 'PUT' ? a : undefined;
    // Kill after the actual writer committed, with no HTTP reply delivered to the caller.
    expect(await server.request(method, 'original', body, 'committed')).toEqual(
      { kind: 'committed' },
    );
    await server.stop(true);
    expect(active() === body).toBe(true);

    server = await launch();
    const response = JSON.stringify({ name, present: true });
    expect(await server.request('PUT', 'newer', b)).toEqual({
      kind: 'response',
      status: 200,
      body: response,
    });
    expect(active() === b).toBe(true);
    expect(await server.request(method, 'original', body)).toEqual({
      kind: 'response',
      status: method === 'PUT' ? 200 : 204,
      body: method === 'PUT' ? response : '',
    });
    expect(await server.collect()).toEqual({ kind: 'collected' });
    expect(active() === b).toBe(true);
    expect(readdirSync(join(directory, 'slots'))).toHaveLength(1);
    const receipt = inspect((db) =>
      db
        .prepare(
          "SELECT request_hash, response_body_json FROM action_requests WHERE identity = 'original'",
        )
        .get(),
    ) as { request_hash: string; response_body_json: string | null };
    expect(receipt.response_body_json).toBe(method === 'PUT' ? response : null);
    const route = method === 'PUT' ? 'putSecret' : 'deleteSecret';
    const canonical = `[${JSON.stringify(route)},${JSON.stringify({ name })},undefined,${body === undefined ? 'undefined' : JSON.stringify({ value: body })}]`;
    const hmacKey = createHmac('sha256', Buffer.from(bearer, 'base64url'))
      .update('accomplice/action-receipts/secret/v1')
      .digest();
    expect(receipt.request_hash).toBe(
      createHmac('sha256', hmacKey).update(canonical).digest('hex'),
    );
    for (const filename of ['db.sqlite', 'db.sqlite-wal']) {
      const path = join(directory, filename);
      if (!existsSync(path)) continue;
      const bytes = readFileSync(path);
      expect(bytes.includes(a) || bytes.includes(b)).toBe(false);
    }
    await server.stop();
  },
  15_000,
);

test('crash after staging leaves no receipt or binding; restart removes the orphan and accepts a retry', async () => {
  const original = await launch();
  expect(
    await original.request('PUT', 'before-activation', a, 'staged'),
  ).toEqual({ kind: 'staged' });
  await original.stop(true);
  expect(active()).toBeUndefined();
  expect(readdirSync(join(directory, 'slots'))).toHaveLength(1);
  expect(
    inspect((db) => db.prepare('SELECT identity FROM action_requests').all()),
  ).toEqual([]);

  const recovered = await launch();
  expect(await recovered.collect()).toEqual({ kind: 'collected' });
  expect(readdirSync(join(directory, 'slots'))).toEqual([]);
  expect(
    inspect((db) => db.prepare('SELECT slot FROM secret_slots').all()),
  ).toEqual([]);
  expect(await recovered.request('PUT', 'before-activation', a)).toMatchObject({
    kind: 'response',
    status: 200,
  });
  expect(active() === a).toBe(true);
  await recovered.stop();
}, 15_000);
