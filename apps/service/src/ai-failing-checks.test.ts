import { afterEach, expect, test } from 'vitest';
import { address } from './ai-setup.test-support.js';
import { aiService, haiku, type AiService } from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const [minute, hour] = [60_000, 3_600_000];

/** An API provider that is reached with a key of its own. */
async function savedKey(s: AiService) {
  const baseAddress = 'https://api.example.com/v1';
  const { id } = await s.change<{ id: string }>(
    {
      kind: 'api',
      id: 'keyed',
      credentialId: 'first-key',
      stage: true,
      value: { ...address, baseAddress, allowInsecureLoopback: false },
    },
    'made-up-key-for-tests-4f2a',
  );
  return id;
}

/** One Claude account or one API provider, used by every check. */
async function one(kind: 'claude' | 'api' | 'saved key') {
  const s = (service = aiService());
  const id =
    kind === 'claude'
      ? await s.signIn('a')
      : kind === 'api'
        ? await s.addKey()
        : await savedKey(s);
  const main = await s.profile(id, kind === 'claude' ? haiku! : 'api-model');
  await s.configure({ main, enabled: true });
  s.jobs.start();
  await s.turn();
  const { api, claude } = s.answers;
  return {
    s,
    id,
    main,
    /** How often this check was sent. */
    sends: (check: string) =>
      s.sent.filter((sent) => sent.check === check).length,
    /** From now on these checks meet a limit, and nothing else does. */
    limit(
      limited: (check: string) => boolean,
      headers: Record<string, string> = {},
      status = 429,
    ) {
      s.answers.api = async (check, call) => {
        if (!limited(check)) return api(check, call);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return Response.json({}, { status, headers });
      };
      s.answers.claude = (to, check, call) =>
        limited(check) ? { kind: 'quota' } : claude(to, check, call);
    },
  };
}
const bad = (check: string) => check.startsWith('bad');
const everything = () => true;
const nothing = () => false;
const goods = ['good-1', 'good-2', 'good-3', 'good-4', 'good-5'];

test.each([429, 402])(
  'a check that alone meets a %s is sent ever less often',
  async (status) => {
    const { s, limit, sends } = await one('api');
    limit(bad, {}, status);
    s.ask('summary', 'bad');
    // At once twice more, then after 1, 2, 4 and 8 hours.
    await s.turn(24 * hour);
    expect(sends('bad')).toBe(7);
    expect(s.probes).toHaveLength(7);
    // It is never dropped, and waits for a day at most.
    await s.turn(8 * hour);
    expect(sends('bad')).toBe(8);
    await s.turn(5 * 24 * hour);
    expect(sends('bad')).toBe(13);
    limit(nothing);
    await s.turn(24 * hour);
    expect(s.published).toEqual(['bad']);
    expect(s.retries()).toEqual([]);
  },
);

test('a check that fails at once does not keep the others waiting', async () => {
  const { s, limit, sends } = await one('api');
  limit(everything);
  s.ask('summary', 'bad');
  await s.turn(5000);
  for (const check of goods) s.ask('summary', check);
  await s.turn();
  limit(bad);
  await s.turn(2 * minute);
  expect(s.published.sort()).toEqual(goods);
  expect(sends('bad')).toBeLessThanOrEqual(4);
});

test('on an account, a check that others get past waits longer each time', async () => {
  const { s, limit, sends } = await one('claude');
  limit(bad);
  s.ask('summary', 'bad');
  for (let n = 0; n < 60; n++) {
    s.ask('summary', 'good-' + n);
    await s.turn(minute);
  }
  await s.turn(5 * minute);
  expect(s.published).toHaveLength(60);
  expect(sends('bad')).toBeLessThanOrEqual(7);
  const [waiting] = s.retries();
  expect(waiting!.dueAt! - waiting!.sentAt).toBeGreaterThanOrEqual(hour);
});

test.each(['api', 'claude'] as const)(
  'a limit on the whole provider holds no check back (%s)',
  async (kind) => {
    const { s, limit } = await one(kind);
    limit(everything);
    for (const check of goods) {
      s.ask('summary', check);
      await s.turn(100);
    }
    await s.turn(3 * hour);
    expect(s.retries()).toHaveLength(goods.length);
    for (const { phase, dueAt } of s.retries()) {
      expect(phase).toBe(0);
      expect(dueAt).toBeLessThanOrEqual(Date.now());
    }
    limit(nothing);
    await s.turn(5 * minute + 5000);
    expect(s.published.sort()).toEqual(goods);
    expect(s.retries()).toEqual([]);
  },
);

test('checks that a limit held back by mistake all return with the first', async () => {
  const { s, limit } = await one('api');
  // The small test gets through a limit that no real check does.
  limit((check) => check !== 'probe');
  for (const check of goods) s.ask('summary', check);
  await s.turn(4 * hour);
  const waits = s.retries().map(({ dueAt }) => dueAt! - Date.now());
  expect(Math.max(...waits)).toBeGreaterThan(hour);
  limit(nothing);
  await s.turn(Math.min(...waits) + minute);
  expect(s.published.sort()).toEqual(goods);
});

/** One check that waits for hours, on a connection that works. */
async function heldBack(kind: 'api' | 'saved key' = 'api') {
  const f = await one(kind);
  f.limit(bad);
  f.s.ask('summary', 'bad');
  await f.s.turn(4 * hour);
  const [row] = f.s.retries();
  expect(row).toMatchObject({ state: 'waiting', reason: 'rate-limited' });
  expect(row!.dueAt! - Date.now()).toBeGreaterThan(hour);
  expect(f.s.connection(f.id)).toMatchObject({ reason: null });
  f.limit(nothing);
  return f;
}

test('Try now asks a check that was held back', async () => {
  const { s, id } = await heldBack();
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.published).toEqual(['bad']);
});

test('another model asks a check that was held back', async () => {
  const { s, id } = await heldBack();
  await s.configure({ main: await s.profile(id, 'other-model') });
  await s.turn();
  expect(s.published).toEqual(['bad']);
});

test('another key asks a check that was held back', async () => {
  const { s, id } = await heldBack('saved key');
  await s.change(
    {
      kind: 'replace-key',
      id,
      expectedVersion: s.connection(id).version,
      credentialId: 'second-key',
      stage: true,
    },
    'another-made-up-key-9b1c',
  );
  await s.turn();
  expect(s.published).toEqual(['bad']);
  expect(s.sentWith.at(-1)).toContain('9b1c');
});

test('another provider asks a check that was held back', async () => {
  const { s } = await heldBack();
  const other = await s.signIn('b');
  await s.configure({ main: await s.profile(other, haiku!) });
  await s.turn();
  expect(s.published).toEqual(['bad']);
});

test('a changed question does not wait for the old one', async () => {
  const { s } = await heldBack();
  s.ask('summary', 'bad', 5);
  await s.turn();
  expect(s.published).toEqual(['bad']);
  expect(s.answered.get('bad')).toBe(5);
});

test('the time that the provider names is kept, also after Try now', async () => {
  const { s, id, limit, sends } = await one('api');
  limit(bad, { 'retry-after': '7200' });
  s.ask('summary', 'bad');
  await s.turn(2 * hour - minute);
  expect(sends('bad')).toBe(1);
  await s.act(id, 'recheck');
  await s.turn(30_000);
  expect(sends('bad')).toBe(1);
  await s.turn(minute);
  expect(sends('bad')).toBe(2);
  await s.turn(2 * hour - 2 * minute);
  expect(sends('bad')).toBe(2);
});
