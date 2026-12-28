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
  const s = (service = aiService({ random: () => 0.5 }));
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
      limited: (check: string, size: number) => boolean,
      headers: Record<string, string> = {},
      status = 429,
    ) {
      s.answers.api = async (check, call) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (!limited(check, call.extra)) return api(check, call);
        return Response.json({}, { status, headers });
      };
      s.answers.claude = (to, check, call) =>
        limited(check, call.extra)
          ? { kind: 'quota' }
          : claude(to, check, call);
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
    s.ask('properties', 'bad');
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
  s.ask('properties', 'bad');
  await s.turn(5000);
  for (const check of goods) s.ask('properties', check);
  await s.turn();
  limit(bad);
  await s.turn(2 * minute);
  expect(s.published.sort()).toEqual(goods);
  expect(sends('bad')).toBeLessThanOrEqual(4);
});

test('on an account, a check that others get past waits longer each time', async () => {
  const { s, limit, sends } = await one('claude');
  limit(bad);
  s.ask('properties', 'bad');
  for (let n = 0; n < 60; n++) {
    s.ask('properties', 'good-' + n);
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
      s.ask('properties', check);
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
  for (const check of goods) s.ask('properties', check);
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
  f.s.ask('properties', 'bad');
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
  s.ask('properties', 'bad', 5);
  await s.turn();
  expect(s.published).toEqual(['bad']);
  expect(s.answered.get('bad')).toBe(5);
});

test('the time that the provider names is kept, also after Try now', async () => {
  const { s, id, limit, sends } = await one('api');
  limit(bad, { 'retry-after': '7200' });
  s.ask('properties', 'bad');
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

/** As many made-up checks, from 'good-0' on. */
const many = (count: number) => Array.from({ length: count }, (_, n) => n);

test('good checks that share a limit on tokens per minute all finish that day', async () => {
  const { s, limit } = await one('api');
  const most = 30_000;
  let [tokens, at] = [most, Date.now()];
  limit((check, size) => {
    if (check === 'probe') return false;
    tokens = Math.min(most, tokens + (most * (Date.now() - at)) / minute);
    at = Date.now();
    if (size > tokens) return true;
    tokens -= size;
    return false;
  });
  const sizes = [1000, 2000, 3000, 5000, 8000, 12_000, 20_000];
  for (const n of many(200))
    s.ask('properties', 'good-' + n, sizes[(n * 5 + (n >> 3)) % sizes.length]);
  await s.turn(8 * hour);
  expect(s.published).toHaveLength(200);
}, 60_000);

/** After five hours of refusals, one real check a minute gets through. */
function trickle(never: (check: string) => boolean) {
  const start = Date.now();
  let last = 0;
  return (check: string) => {
    if (check === 'probe') return false;
    if (
      never(check) ||
      Date.now() - start < 5 * hour ||
      Date.now() - last < minute
    )
      return true;
    last = Date.now();
    return false;
  };
}

test('checks that are released and refused again do not wait twice as long', async () => {
  const { s, limit } = await one('api');
  limit(trickle(nothing));
  for (const n of many(20)) s.ask('properties', 'good-' + n);
  await s.turn(12 * hour);
  expect(s.published).toHaveLength(20);
}, 60_000);

test('others that are released do not let a bad check repeat without end', async () => {
  const { s, limit, sends } = await one('api');
  limit(trickle(bad));
  s.ask('properties', 'bad');
  for (const n of many(20)) s.ask('properties', 'good-' + n);
  await s.turn(24 * hour);
  expect(s.published).toHaveLength(20);
  expect(sends('bad')).toBeLessThanOrEqual(20);
}, 60_000);

test.each(['Try now', 'another model'])(
  'after %s the schedule starts over',
  async (how) => {
    const { s, id, limit } = await heldBack();
    limit(bad);
    if (how === 'Try now') await s.act(id, 'recheck');
    else await s.configure({ main: await s.profile(id, 'other-model') });
    await s.turn(5 * minute);
    const [row] = s.retries();
    expect(row!.dueAt! - row!.sentAt).toBeLessThanOrEqual(hour);
  },
);

test('a check that was parked before any send has not met a limit', async () => {
  const { s, limit, sends } = await one('api');
  limit((check) => check !== 'probe');
  s.ask('properties', 'first');
  await s.turn(2000);
  s.ask('properties', 'bad');
  await s.turn(2000);
  expect(sends('bad')).toBe(0);
  limit(bad);
  while (!sends('bad')) await s.turn(1000);
  await s.turn(500);
  const saved = s.retries().filter(({ jobKey }) => jobKey.endsWith(':bad'));
  expect(saved).toMatchObject([{ phase: 0, reason: 'rate-limited' }]);
  // The one that was refused goes after it, and is not lost.
  await s.turn(5 * minute);
  expect(s.published).toEqual(['first']);
});

test('Try now keeps the place of a check that waits for want of an answer', async () => {
  const { s, id, limit, sends } = await one('api');
  const { api } = s.answers;
  s.answers.api = (check, call) =>
    check === 'bad' ? Response.json({}, { status: 503 }) : api(check, call);
  s.ask('properties', 'bad');
  await s.turn(4 * hour);
  const [before] = s.retries();
  expect(before).toMatchObject({ state: 'waiting', reason: 'connection' });
  expect(before!.phase).toBeGreaterThan(2);
  const sent = sends('bad');
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.retries()).toMatchObject([
    { phase: before!.phase, dueAt: before!.dueAt },
  ]);
  expect(sends('bad')).toBe(sent);

  // One limit after that delays nothing, and wipes nothing either.
  limit(bad);
  await s.turn(before!.dueAt! - Date.now() + 5000);
  expect(sends('bad')).toBe(sent + 1);
  await s.act(id, 'recheck');
  expect(s.retries()).toMatchObject([
    { phase: before!.phase, reason: 'rate-limited' },
  ]);
});

test.each([1, 3])(
  'on a quiet account, %i bad checks do not keep a good one waiting for good',
  async (count) => {
    const { s, limit } = await one('claude');
    limit((check) => check === 'good');
    // Others are answered meanwhile, so the good check is held back.
    s.ask('properties', 'good');
    for (const n of many(90)) {
      s.ask('properties', 'other-' + n);
      await s.turn(minute);
    }
    const [held] = s.retries();
    expect(held!.dueAt! - held!.sentAt).toBeGreaterThanOrEqual(hour);
    // Its limit ends. Bad checks arrive, and then nothing new does.
    limit(bad);
    for (const n of many(count)) s.ask('properties', 'bad-' + n);
    await s.turn(48 * hour);
    expect(s.published).toContain('good');
  },
  60_000,
);
