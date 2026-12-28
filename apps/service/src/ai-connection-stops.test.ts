import { afterEach, expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  activeBinding,
  connectionById,
  snapshot,
  type SessionObservation,
} from '@accomplice/ai';
import { address } from './ai-setup.test-support.js';
import { aiService, haiku, type AiService } from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

/** One Claude account or one API provider, used by every check. */
async function one(kind: 'claude' | 'api') {
  const s = (service = aiService());
  const id = kind === 'claude' ? await s.signIn('a') : await s.addKey();
  const main = await s.profile(id, kind === 'claude' ? haiku! : 'api-model');
  await s.configure({ main, enabled: true });
  s.jobs.start();
  await s.turn();
  return { s, id, main };
}
const owner = { disposition: 'owner', checking: false };
const retrying = { disposition: 'retrying', checking: false };

test.each([
  'sign-in-required',
  'account-unverified',
  'version-unsupported',
  'isolation-unverified',
] as const)('%s waits for the owner', async (reason) => {
  const { s, id } = await one('claude');
  s.shows(id, { kind: 'incompatible', reason } as SessionObservation);
  await s.act(id, 'recheck');
  expect(s.connection(id)).toMatchObject({ reason, health: owner });
});

test('an account whose program is missing sends nothing until the owner checks it', async () => {
  const { s, id, main } = await one('claude');
  await s.configure({ checks: { 'topic-assignment': main } });
  s.ask('properties', 'already-published');
  await s.turn();
  expect(s.published).toEqual(['already-published']);
  const saved = () =>
    s.db.read((db) => {
      const { settings, routes } = snapshot(db);
      return {
        binding: activeBinding(db, connectionById(db, id)!),
        settings,
        routes,
      };
    });
  const before = saved();
  const folders = s.outside().folders;
  const missing = { kind: 'incompatible', reason: 'version-unsupported' };
  s.shows(id, missing as SessionObservation);
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id)).toMatchObject({
    reason: 'version-unsupported',
    requiredVersion: '2.1.328',
    nextCheckAtMs: null,
    health: owner,
  });
  s.matches(id, 'a');
  s.looks.length = 0;
  await s.turn(24 * 3_600_000);
  expect(s.looks).toEqual([]);
  expect(s.sent).toHaveLength(1);
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.connection(id)).toMatchObject({ reason: null });
  expect(s.connection(id)).not.toHaveProperty('requiredVersion');
  expect(s.published).toEqual(['already-published', 'one']);
  expect(saved()).toEqual(before);
  expect(s.outside().folders).toEqual(folders);
});

test('a different account waits for the owner', async () => {
  const { s, id } = await one('claude');
  s.matches(id, 'someone else');
  await s.act(id, 'recheck');
  expect(s.connection(id)).toMatchObject({
    reason: 'account-changed',
    health: owner,
  });
});

test('an account that is out of reach is retried, and only a trial under way is a check', async () => {
  const answers = Promise.withResolvers<void>();
  const { s, id } = await one('claude');
  s.shows(id, { kind: 'unavailable' });
  await s.act(id, 'recheck');
  expect(s.connection(id)).toMatchObject({
    reason: 'not-responding',
    health: retrying,
  });
  s.matches(id, 'a');
  await s.act(id, 'recheck');
  expect(s.connection(id)).toMatchObject({
    reason: 'not-responding',
    nextCheckAtMs: null,
    health: retrying,
  });
  const { claude } = s.answers;
  s.answers.claude = async (...call) => {
    await answers.promise;
    return claude(...call);
  };
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id).health).toEqual({
    ...retrying,
    checking: true,
    usedByEnabledCheck: true,
  });
  answers.resolve();
  await s.turn();
  expect(s.connection(id).health).toBeNull();
});

const answer =
  (status: number, code?: string, headers?: Record<string, string>) => () =>
    Response.json(code ? { error: { code } } : {}, {
      status,
      ...(headers && { headers }),
    });
test.each([
  [401, undefined, 'key-rejected', owner],
  [429, undefined, 'rate-limited', retrying],
  [429, 'insufficient_quota', 'allowance-reached', retrying],
  [503, undefined, 'server-error', retrying],
] as const)(
  'an API provider that answers %s %s reports %s',
  async (status, code, reason, health) => {
    const { s, id } = await one('api');
    s.answers.api = answer(status, code);
    s.ask('properties', 'one');
    await s.turn();
    expect(s.connection(id)).toMatchObject({ reason, health });
  },
);

test('an API provider that cannot be reached or refuses everything is retried', async () => {
  const { s, id } = await one('api');
  s.answers.api = () => {
    throw new TypeError('synthetic network failure');
  };
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id)).toMatchObject({
    reason: 'not-responding',
    health: retrying,
  });
  s.db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE ai_endpoint_runtime SET failure_class = 'provider-rejected'`,
    ),
  );
  expect(s.connection(id)).toMatchObject({
    reason: 'provider-rejected',
    health: retrying,
  });
});

test('a storage stop is retried and never hides one the owner has to end', async () => {
  const { s, id } = await one('claude');
  s.dispatch.runtime.failClosed(id);
  expect(s.connection(id)).toMatchObject({
    reason: 'storage-unavailable',
    nextCheckAtMs: null,
    health: retrying,
  });
  s.db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE ai_connections SET pause = ${JSON.stringify({
        reason: 'review-required',
        at: 1,
        call: 'held',
      })} WHERE id = ${id}`,
    ),
  );
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { call: 'held', ready: false },
    health: owner,
  });
  s.dispatch.runtime.storageRecovered(id);
});

test('a storage stop never hides a rejected key', async () => {
  const { s, id } = await one('api');
  s.answers.api = answer(401);
  s.ask('properties', 'one');
  await s.turn();
  s.dispatch.runtime.failClosed(id);
  expect(s.connection(id)).toMatchObject({
    reason: 'key-rejected',
    health: owner,
  });
  s.dispatch.runtime.storageRecovered(id);
});

/** An API provider that has just refused its key. */
async function refusedKey() {
  const s = (service = aiService());
  const { id } = await s.change<{ id: string }>(
    {
      kind: 'api',
      id: 'keyed',
      credentialId: 'first-key',
      stage: true,
      value: {
        ...address,
        baseAddress: 'https://api.example.com/v1',
        allowInsecureLoopback: false,
      },
    },
    'made-up-key-for-tests-4f2a',
  );
  await s.configure({ main: await s.profile(id, 'api-model'), enabled: true });
  s.jobs.start();
  await s.turn();
  const { api } = s.answers;
  s.answers.api = answer(401);
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id).reason).toBe('key-rejected');
  const replace = () =>
    s.change(
      {
        kind: 'replace-key',
        id,
        expectedVersion: s.connection(id).version,
        credentialId: 'unused',
        stage: true,
      },
      'another-made-up-key-9b1c',
    );
  return { s, id, api, replace };
}

test('a new key that the provider accepts ends the stop while its test waits', async () => {
  const { s, id, api, replace } = await refusedKey();
  await replace();
  expect(s.connection(id)).toMatchObject({ reason: null, health: null });
  // Nothing real leaves before the test passes. This one is refused.
  const sent = s.sent.length;
  await s.turn(20_000);
  expect(s.probes).toHaveLength(1);
  expect(s.sent).toHaveLength(sent);
  expect(s.connection(id)).toMatchObject({
    reason: 'key-rejected',
    health: owner,
  });

  await replace();
  const held = Promise.withResolvers<void>();
  s.answers.api = async (...call) => {
    await held.promise;
    return api(...call);
  };
  await s.turn(20_000);
  // The test itself is under way.
  expect(s.probes).toHaveLength(2);
  expect(s.sent).toHaveLength(sent);
  expect(s.connection(id)).toMatchObject({ reason: null, health: null });
  // Another stop is not hidden by it.
  s.dispatch.runtime.failClosed(id);
  expect(s.connection(id).reason).toBe('storage-unavailable');
  s.dispatch.runtime.storageRecovered(id);
  held.resolve();
  await s.turn(5000);
  expect(s.published).toEqual(['one']);

  // With AI off the test never runs, and the new key is still not rejected.
  s.answers.api = answer(401);
  s.ask('properties', 'two');
  await s.turn();
  await s.configure({ enabled: false });
  expect(s.connection(id).reason).toBe('key-rejected');
  await replace();
  await s.turn(20_000);
  expect(s.probes).toHaveLength(2);
  expect(s.connection(id)).toMatchObject({ reason: null, health: null });
});

test.each([
  [
    'network',
    async () => {
      throw new TypeError('invented');
    },
    'not-responding',
  ],
  ['a server error', answer(500), 'server-error'],
  ['a rate limit', answer(429), 'rate-limited'],
  ['a refused request', answer(400), 'provider-rejected'],
  ['an answer of no use', async () => Response.json({}), 'not-responding'],
] as const)(
  'a new key whose test meets %s says so until one passes',
  async (_, meets, reason) => {
    const { s, id, api, replace } = await refusedKey();
    await replace();
    s.answers.api = meets;
    await s.turn(20_000);
    expect(s.probes).toHaveLength(1);
    expect(s.connection(id)).toMatchObject({
      reason,
      nextCheckAtMs: expect.any(Number),
      health: retrying,
    });
    expect(s.published).toEqual([]);

    // The provider refuses the new key after all.
    s.answers.api = answer(401);
    await s.turn(60_000);
    expect(s.connection(id)).toMatchObject({
      reason: 'key-rejected',
      nextCheckAtMs: null,
      health: owner,
    });

    await replace();
    s.answers.api = meets;
    await s.turn(20_000);
    expect(s.connection(id).reason).toBe(reason);
    s.answers.api = api;
    await s.turn(300_000);
    expect(s.connection(id)).toMatchObject({ reason: null, health: null });
    expect(s.published).toEqual(['one']);
  },
);

test('a key that is gone or was never verified waits for the owner', async () => {
  const { s, id } = await one('api');
  const set = (status: string, reason: string) =>
    s.db.transaction((tx) =>
      tx.db.run(
        sql`UPDATE ai_endpoints SET status = ${status}, reason = ${reason}`,
      ),
    );
  set('missing', 'missing-credential');
  expect(s.connection(id)).toMatchObject({
    reason: 'key-missing',
    health: owner,
  });
  set('invalid', 'unauthorized');
  expect(s.connection(id)).toMatchObject({
    reason: 'key-rejected',
    health: owner,
  });
  set('invalid', 'unreachable');
  expect(s.connection(id)).toMatchObject({
    reason: 'connection-unchecked',
    health: owner,
  });
});

test('a stop says whether a check that is on uses the provider', async () => {
  const { s, id, main } = await one('claude');
  const other = await s.signIn('b');
  const used = (connection: string) =>
    s.connection(connection).health?.usedByEnabledCheck;
  expect(used(id)).toBeUndefined();
  for (const connection of [id, other]) {
    s.shows(connection, { kind: 'incompatible', reason: 'sign-in-required' });
    await s.act(connection, 'recheck');
  }
  expect([used(id), used(other)]).toEqual([true, false]);
  // One exception is enough, though its model has stopped too.
  await s.configure({
    checks: { 'topic-assignment': await s.profile(other, haiku!) },
  });
  expect([used(id), used(other)]).toEqual([true, true]);
  await s.configure({ enabled: false });
  expect([used(id), used(other)]).toEqual([false, false]);
  expect(main).toBeTruthy();
});

test('Try now tests an API provider at once, but not before it allows', async () => {
  const { s, id } = await one('api');
  const { api } = s.answers;
  s.answers.api = answer(503);
  s.ask('properties', 'one');
  await s.turn();
  expect(s.probes).toHaveLength(0);
  // The provider still fails, so the next test waits longer than the last.
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.probes).toHaveLength(1);
  const { nextCheckAtMs } = s.connection(id);
  expect(nextCheckAtMs).toBeGreaterThan(Date.now() + 20_000);
  s.answers.api = api;
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.probes).toHaveLength(2);
  expect(s.connection(id).health).toBeNull();
  await s.turn(5000);
  expect(s.published).toEqual(['one']);

  s.answers.api = answer(429, undefined, { 'retry-after': '3600' });
  s.ask('properties', 'two');
  await s.turn();
  const floor = s.connection(id).nextCheckAtMs;
  expect(floor).toBeGreaterThan(Date.now() + 3_000_000);
  s.answers.api = api;
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.connection(id)).toMatchObject({ nextCheckAtMs: floor });
  expect(s.probes).toHaveLength(2);
});

test('a stop follows its latest failed test, and so does Try now', async () => {
  const { s, id } = await one('api');
  const { api } = s.answers;
  s.answers.api = answer(503);
  s.ask('properties', 'one');
  await s.turn();
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.connection(id).reason).toBe('server-error');
  // By now the usual delay is as long as the one the provider asks for.
  s.answers.api = answer(429, undefined, { 'retry-after': '60' });
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.probes).toHaveLength(2);
  const limited = s.connection(id);
  expect(limited).toMatchObject({ reason: 'rate-limited', health: retrying });
  s.answers.api = api;
  await s.act(id, 'recheck');
  await s.turn(55_000);
  expect(s.probes).toHaveLength(2);
  expect(s.connection(id).nextCheckAtMs).toBe(limited.nextCheckAtMs);
  await s.turn(10_000);
  expect(s.probes).toHaveLength(3);
  await s.turn(5000);
  expect(s.connection(id).health).toBeNull();
  expect(s.published).toEqual(['one']);
});

test('a check held by a rejected request recovers after its stop changes', async () => {
  const { s, id } = await one('api');
  const { api } = s.answers;
  s.answers.api = answer(408);
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id).reason).toBe('provider-rejected');
  s.answers.api = answer(503);
  await s.turn(20_000);
  expect(s.connection(id).reason).toBe('server-error');
  s.answers.api = api;
  await s.turn(60_000);
  expect(s.connection(id).health).toBeNull();
  expect(s.published).toEqual(['one']);
});

test('Try now never tests a provider that limits requests, however short its delay', async () => {
  const { s, id } = await one('api');
  const { api } = s.answers;
  s.answers.api = answer(429, undefined, { 'retry-after': '5' });
  s.ask('properties', 'one');
  await s.turn();
  const { nextCheckAtMs } = s.connection(id);
  s.answers.api = api;
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.probes).toHaveLength(0);
  expect(s.connection(id)).toMatchObject({
    reason: 'rate-limited',
    nextCheckAtMs,
  });
  await s.turn(20_000);
  expect(s.published).toEqual(['one']);
});

test('Try now sends nothing while AI is off', async () => {
  const { s, id } = await one('api');
  s.answers.api = answer(503);
  s.ask('properties', 'one');
  await s.turn();
  const sent = s.sent.length;
  await s.configure({ enabled: false });
  await s.act(id, 'recheck');
  await s.turn(60_000);
  expect(s.probes).toHaveLength(0);
  expect(s.sent).toHaveLength(sent);
});

test('Try now during an outage keeps what was verified before', async () => {
  const { s, id } = await one('api');
  s.answers.models = () => new Response('{}', { status: 503 });
  expect((await s.act(id, 'recheck')).status).toBe(200);
  expect(s.connection(id).health).toBeNull();
  s.ask('properties', 'one');
  await s.turn();
  expect(s.published).toEqual(['one']);
});

test('Try now does not end a review', async () => {
  const { s, id } = await one('claude');
  s.db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE ai_connections SET pause = ${JSON.stringify({
        reason: 'review-required',
        at: 1,
        call: 'held',
      })} WHERE id = ${id}`,
    ),
  );
  await s.act(id, 'recheck');
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { call: 'held', ready: true },
  });
  s.ask('properties', 'one');
  await s.turn(60_000);
  expect(s.sent).toEqual([]);
});

test('a key hint belongs to the key in use, and a short key has none', async () => {
  const s = (service = aiService());
  const secret = 'made-up-key-for-tests-4f2a';
  const { id } = await s.change<{ id: string }>(
    {
      kind: 'api',
      id: 'keyed',
      credentialId: 'first-key',
      stage: true,
      value: {
        ...address,
        baseAddress: 'https://api.example.com/v1',
        allowInsecureLoopback: false,
      },
    },
    secret,
  );
  expect(s.connection(id).keyEnding).toBe('4f2a');
  const replace = (value: string) =>
    s.change(
      {
        kind: 'replace-key',
        id,
        expectedVersion: s.connection(id).version,
        credentialId: 'unused',
        stage: true,
      },
      value,
    );
  await replace('another-made-up-key-9b1c');
  expect(s.connection(id).keyEnding).toBe('9b1c');
  await s.act(id, 'recheck');
  expect(s.connection(id).keyEnding).toBe('9b1c');
  await replace('short');
  expect(s.connection(id)).not.toHaveProperty('keyEnding');
  // Both kinds of provider go away through the same action.
  expect((await s.act(id, 'disconnect')).status).toBe(200);
  expect(s.db.read((db) => connectionById(db, id))?.state).toBe('disconnected');
});
