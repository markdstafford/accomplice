import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { connect, connectInstalled } from '../reingestion/service.mjs';
import { setDepth } from '../reingestion/set-depth.mjs';

const bearer = 'A'.repeat(43);
const depth = { namespace: 'slack', key: 'backfillDays', value: 35 };

function fixture(
  t,
  { connected = false, started = false, badSchema = false } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-depth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile');
  mkdirSync(profile, { mode: 0o700 });
  const db = new DatabaseSync(join(profile, 'accomplice.sqlite'));
  db.exec('CREATE TABLE sources (kind TEXT, status TEXT)');
  db.prepare('INSERT INTO sources VALUES (?, ?)').run(
    'slack',
    connected ? 'connected' : 'disconnected',
  );
  if (!badSchema) {
    db.exec('CREATE TABLE slack_history_run (depth INTEGER)');
    if (started) db.exec('INSERT INTO slack_history_run VALUES (30)');
  }
  db.close();
  return { root, profile };
}

function fakeService({
  port = 55321,
  ready = true,
  readback = [depth],
  installed = true,
} = {}) {
  const calls = [];
  const fetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, 'http://127.0.0.1:' + port);
    assert.equal(options.headers.authorization, 'Bearer ' + bearer);
    if (installed) assert.equal(options.redirect, 'error');
    calls.push([options.method, url.pathname]);
    if (url.pathname === '/health')
      return Response.json({
        status: ready ? 'ready' : 'starting',
        database: ready ? 'ok' : 'unavailable',
      });
    if (options.method === 'PUT') {
      assert.deepEqual(JSON.parse(options.body), { value: 35 });
      assert.match(options.headers['idempotency-key'], /^[a-f0-9-]{36}$/);
      assert.equal(url.pathname, '/v1/config/slack/backfillDays');
      return Response.json(depth);
    }
    assert.equal(url.pathname, '/v1/config/slack');
    return readback === null
      ? new Response('', { status: 503 })
      : Response.json({ namespace: 'slack', records: readback });
  };
  return { calls, fetch, port };
}

function installedFixture(profile, fake) {
  return {
    installedTarget: () => ({
      profile,
      connect: () =>
        connectInstalled({
          port: fake.port,
          fetch: fake.fetch,
          readBearer: () => bearer,
        }),
    }),
  };
}

test('installed mode uses the fabricated bearer and verifies a namespace GET', async (t) => {
  const { profile } = fixture(t);
  const fake = fakeService();
  assert.equal(
    await setDepth(['--installed', '35'], installedFixture(profile, fake)),
    35,
  );
  assert.deepEqual(fake.calls, [
    ['GET', '/health'],
    ['PUT', '/v1/config/slack/backfillDays'],
    ['GET', '/v1/config/slack'],
  ]);
  const request = await connectInstalled({
    port: fake.port,
    fetch: fake.fetch,
    readBearer: () => bearer,
  });
  await assert.rejects(request('@example.com/v1/config/slack'), /loopback/);
});

for (const state of [
  { connected: true },
  { started: true },
  { badSchema: true },
]) {
  test(
    'both modes refuse before any request: ' + Object.keys(state)[0],
    async (t) => {
      const { profile } = fixture(t, state);
      const fake = fakeService();
      const modes = installedFixture(profile, fake);
      const connectProfile = () =>
        assert.fail('Must precheck before opening the profile transport');
      for (const target of ['--installed', profile]) {
        await assert.rejects(
          setDepth([target, '35'], { ...modes, connectProfile }),
          /connected or its first import|verify Slack connection/,
        );
      }
      assert.deepEqual(fake.calls, []);
    },
  );
}

for (const readback of [[{ ...depth, value: 30 }], null, [depth, depth]]) {
  test('never claims a mismatched, unreadable or ambiguous readback', async (t) => {
    const { profile } = fixture(t);
    const fake = fakeService({ readback });
    await assert.rejects(
      setDepth(['--installed', '35'], installedFixture(profile, fake)),
      /could not be verified/,
    );
    assert.equal(fake.calls.filter(([method]) => method === 'PUT').length, 1);
  });
}

test('readiness and safe integer bounds prevent a PUT', async (t) => {
  const { profile } = fixture(t);
  const fake = fakeService({ ready: false });
  const options = installedFixture(profile, fake);
  await assert.rejects(
    setDepth(['--installed', '9007199254740992'], options),
    /Usage/,
  );
  await assert.rejects(setDepth(['--installed', '35'], options), /ready local/);
  assert.deepEqual(fake.calls, [['GET', '/health']]);
});

test('the existing profile command works for rehearsal and injected development', async (t) => {
  const { root, profile } = fixture(t);
  const fake = fakeService({ installed: false });
  assert.equal(
    await setDepth([profile, '35'], {
      connectProfile: async (folder) => {
        assert.equal(folder, profile);
        return connect(folder, {
          fetch: fake.fetch,
          developmentPort: fake.port,
          readDevelopmentBearer: () => bearer,
        });
      },
    }),
    35,
  );
  writeFileSync(
    join(root, 'rehearsal.json'),
    JSON.stringify({ bearer, port: fake.port }),
  );
  assert.equal(
    await setDepth([profile, '35'], {
      connectProfile: (p) => connect(p, { fetch: fake.fetch }),
    }),
    35,
  );
});
