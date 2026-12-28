import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { countedSends, dailyCheckStatus } from './ai-daily-limit.js';
import {
  aiService,
  haiku,
  sendBarrier,
  type AiService,
} from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const [minute, hour] = [60_000, 3_600_000];
const noon = Date.parse('2026-07-01T12:00Z');
const midnight = noon + 12 * hour;

/** One API provider for every check, with AI on, at noon UTC. */
async function one(options: Parameters<typeof aiService>[0] = {}) {
  const s = (service = aiService({ random: () => 0.5, ...options }));
  vi.setSystemTime(noon);
  const id = await s.addKey();
  await s.configure({ main: await s.profile(id, 'api-model'), enabled: true });
  return { s, id };
}
/** What the database says about sends, without making any. */
function record(
  s: AiService,
  count: number,
  {
    at = Date.now(),
    task = 'grouping-judge',
    handoff = 'confirmed',
    ledger = true,
  }: {
    at?: number;
    task?: string;
    handoff?: 'confirmed' | 'not-sent' | 'indeterminate' | null;
    ledger?: boolean;
  } = {},
) {
  s.db.transaction((tx) => {
    for (let n = 0; n < count; n++) {
      const id = randomUUID();
      tx.db.run(sql`INSERT INTO ai_usage
        (id, attempt_kind, attempt_id, task, profile_revision_id, started_at_ms, outcome, cost_kind)
        SELECT ${id}, 'maintenance', 'made-up', ${task}, id, ${at}, 'success', 'unknown'
        FROM ai_profile_revisions LIMIT 1`);
      if (ledger)
        tx.db.run(sql`INSERT INTO ai_subscription_calls
          (id, connection_id, binding, generation, basis, input, recipe, handoff, status)
          SELECT ${id}, id, active_binding, 1, ${id}, ${id}, 'grouping-pair', ${handoff},
            ${handoff === null ? 'possible' : 'settled'}
          FROM ai_connections LIMIT 1`);
    }
  });
}
const status = (s: AiService, now = Date.now()) =>
  s.db.read((db) => dailyCheckStatus(db, now));
const saved = (s: AiService) =>
  s.writer.read({ kind: 'configuration' }).body as {
    version: number;
    dailyCheckLimit: number;
  };
function setZone(s: AiService, zone: string) {
  s.db.transaction((tx) =>
    tx.db.run(sql`INSERT OR REPLACE INTO config_records
      (namespace, key, value_json, revision, updated_at_ms)
      VALUES ('ui', 'timeZone', ${JSON.stringify(zone)}, 1, 1)`),
  );
}

test('the limit starts at 1,000 and only whole numbers in its range are saved', async () => {
  const { s } = await one();
  const first = saved(s);
  expect(first.dailyCheckLimit).toBe(1000);
  for (const bad of [0, -1, 1.5, 1_000_000_000, Number.NaN])
    await expect(s.configure({ dailyCheckLimit: bad })).rejects.toThrow();
  await expect(
    s.configure({ dailyCheckLimit: 5, main: 'no-such-profile' }),
  ).rejects.toThrow();
  const stale = await s.edit({
    kind: 'configuration',
    expectedVersion: first.version - 1,
    dailyCheckLimit: 5,
  });
  expect(stale.status).toBe(409);
  await s.configure({ enabled: true });
  expect(saved(s).dailyCheckLimit).toBe(1000);
  for (const good of [1, 999_999_999]) {
    await s.configure({ dailyCheckLimit: good });
    expect(saved(s).dailyCheckLimit).toBe(good);
  }
});

test('counts what may have left today, and nothing else', async () => {
  const { s } = await one();
  record(s, 1);
  record(s, 1, { handoff: 'indeterminate' });
  record(s, 1, { handoff: null });
  record(s, 1, { handoff: 'not-sent' });
  record(s, 1, { task: 'embedding' });
  record(s, 1, { ledger: false });
  const start = Date.parse('2026-07-01T00:00Z');
  record(s, 1, { at: start });
  record(s, 1, { at: start - 1 });
  record(s, 1, { at: start + 24 * hour - 1 });
  record(s, 1, { at: start + 24 * hour });
  expect(status(s)).toEqual({
    enabled: true,
    used: 5,
    limit: 1000,
    reached: false,
    resetAtMs: start + 24 * hour,
    localDate: '2026-07-01',
    timeZone: 'UTC',
  });
  await s.configure({ dailyCheckLimit: 5 });
  expect(status(s).reached).toBe(true);
});

test('a new time zone or clock changes the day, never when a send was made', async () => {
  const { s } = await one();
  // 11 PM on June 30 and 1 AM on July 1 in Los Angeles.
  record(s, 1, { at: Date.parse('2026-07-01T06:00Z') });
  record(s, 2, { at: Date.parse('2026-07-01T08:00Z') });
  expect(status(s).used).toBe(3);
  setZone(s, 'America/Los_Angeles');
  expect(status(s)).toMatchObject({
    used: 2,
    localDate: '2026-07-01',
    timeZone: 'America/Los_Angeles',
    resetAtMs: Date.parse('2026-07-02T07:00Z'),
  });
  // The clock goes back within the day, then a day, then forward again.
  expect(status(s, Date.parse('2026-07-01T07:30Z')).used).toBe(2);
  expect(status(s, Date.parse('2026-06-30T12:00Z')).used).toBe(1);
  expect(status(s).used).toBe(2);
  setZone(s, 'Asia/Tokyo');
  expect(status(s)).toMatchObject({ used: 3, localDate: '2026-07-01' });
  setZone(s, 'UTC');
  expect(status(s).used).toBe(3);
});

test('the count reads only the day, from the index', async () => {
  const { s } = await one();
  const plan = s.db
    .read((db) =>
      db.all<{ detail: string }>(
        sql`EXPLAIN QUERY PLAN SELECT count(*) FROM ${countedSends(1, 2)}`,
      ),
    )
    .map(({ detail }) => detail);
  expect(plan).toEqual([
    'SEARCH u USING INDEX ai_usage_time_task (started_at_ms>? AND started_at_ms<?)',
    'SEARCH c USING INDEX sqlite_autoindex_ai_subscription_calls_1 (id=?)',
  ]);
});

const waiting = (s: AiService) =>
  s.db.read((db) =>
    db.all<{ key: string; attempts: number }>(
      sql`SELECT key, attempts FROM jobs
        WHERE state = 'blocked' AND blocked_reason = 'ai-daily-limit' ORDER BY id`,
    ),
  );

test('two providers cannot both take the last place', async () => {
  const gate = sendBarrier('prepare');
  const { s } = await one({ adapters: gate.hold });
  const account = await s.signIn('a');
  await s.configure({
    checks: { summary: await s.profile(account, haiku!) },
    dailyCheckLimit: 1,
  });
  s.jobs.start();
  gate.close();
  s.ask('summary', 'one');
  s.ask('grouping-pair', 'two');
  await s.turn();
  // Both have come as far as they can without a place.
  expect(s.ledger()).toEqual([]);
  gate.open();
  await s.turn();
  expect(s.sent).toHaveLength(1);
  expect(s.published).toEqual([s.sent[0]!.check]);
  expect(s.ledger()).toHaveLength(1);
  expect(s.usage()).toHaveLength(1);
  // The other one waits, with every try it had before.
  expect(waiting(s)).toMatchObject([{ attempts: 0 }]);
  expect(s.retries()).toMatchObject([{ state: 'inline', sentAt: 0 }]);
  await s.turn(hour);
  expect(s.sent).toHaveLength(1);
});

test('a send counts whatever comes of it, unless it never left', async () => {
  const { s } = await one();
  await s.configure({ dailyCheckLimit: 2 });
  s.jobs.start();
  s.answers.api = () => Response.json({}, { status: 503 });
  s.ask('summary', 'unanswered');
  await s.turn();
  expect(s.ledger()).toMatchObject([{ status: 'settled' }]);
  expect(status(s).used).toBe(1);
  // Cut off after the permission was saved, so nobody knows what happened.
  record(s, 1, { handoff: null });
  s.db.transaction((tx) => s.dispatch.runtime.settleUnowned(tx));
  expect(s.ledger().at(-1)).toMatchObject({ handoff: 'indeterminate' });
  expect(status(s)).toMatchObject({ used: 2, reached: true });
});

test('a lower limit does not cancel a check that has left', async () => {
  const { s } = await one();
  s.jobs.start();
  const answer = Promise.withResolvers<Response>();
  const { api } = s.answers;
  s.answers.api = () => answer.promise;
  record(s, 5);
  s.ask('summary', 'left');
  await s.turn();
  expect(s.sent).toHaveLength(1);
  await s.configure({ dailyCheckLimit: 1 });
  s.ask('summary', 'late');
  await s.turn();
  answer.resolve(await api('left', { extra: 0 }));
  await s.turn();
  expect(s.published).toEqual(['left']);
  expect(s.sent).toHaveLength(1);
  expect(waiting(s)).toHaveLength(1);
});

test('a lower limit takes back a place that was given and not used', async () => {
  const gate = sendBarrier();
  const { s } = await one({ adapters: gate.hold });
  s.jobs.start();
  gate.close();
  s.ask('summary', 'held');
  await s.turn(100);
  await gate.arrived();
  expect(status(s).used).toBe(1);
  await s.configure({ dailyCheckLimit: 1 });
  gate.open();
  await s.turn(5000);
  // It never left, so its place was free for asking again.
  expect(s.ledger().map(({ handoff }) => handoff)).toEqual([
    'not-sent',
    'confirmed',
  ]);
  expect(s.published).toEqual(['held']);
  expect(status(s)).toMatchObject({ used: 1, reached: true });
});

test('a permit saved before midnight and used after it counts once, on its first day', async () => {
  const gate = sendBarrier();
  const { s } = await one({ adapters: gate.hold });
  await s.configure({ dailyCheckLimit: 1 });
  s.jobs.start();
  vi.setSystemTime(midnight - 2000);
  gate.close();
  s.ask('summary', 'across');
  await s.turn(100);
  await gate.arrived();
  await s.turn(4000);
  gate.open();
  await s.turn(100);
  expect(s.published).toEqual(['across']);
  expect(status(s, midnight - 1).used).toBe(1);
  expect(status(s)).toMatchObject({ used: 0, localDate: '2026-07-02' });
  s.ask('summary', 'next-day');
  await s.turn();
  expect(s.published).toEqual(['across', 'next-day']);
});

/** One provider with a limit that is used up, and these checks waiting. */
async function full(checks: string[], limit = 1, path = ':memory:') {
  const { s, id } = await one({ path });
  await s.configure({ dailyCheckLimit: limit });
  s.jobs.start();
  await s.turn();
  record(s, limit);
  for (const check of checks) s.ask('summary', check);
  await s.turn();
  expect(s.sent).toEqual([]);
  expect(waiting(s)).toHaveLength(checks.length);
  return { s, id };
}
/** How often the work that waits for the day was woken. */
const wakes = (s: AiService) =>
  s.db.read((db) =>
    db.get<{ seq: number }>(
      sql`SELECT seq FROM job_wakes WHERE reason = 'ai-daily-limit'`,
    ),
  )?.seq;
/** Rows this connection has written since it opened. */
const writes = (s: AiService) =>
  s.db.read((db) => db.get<{ n: number }>(sql`SELECT total_changes() AS n`))!.n;

test('a new day lets waiting checks go on, and nothing is written before', async () => {
  const { s } = await full(['a', 'b'], 2);
  await s.turn(20_000);
  const before = writes(s);
  await s.turn(midnight - Date.now() - 1);
  expect(writes(s)).toBe(before);
  expect(s.sent).toEqual([]);
  await s.turn(2000);
  expect(s.published.sort()).toEqual(['a', 'b']);
  expect(status(s)).toMatchObject({ used: 2, localDate: '2026-07-02' });
  expect(s.retries()).toEqual([]);
  const events = s.logged.filter(({ type }) => type === 'ai.daily-limit');
  expect(events.map(({ outcome }) => outcome)).toEqual([
    'reached',
    'open',
    'reached',
  ]);
});

test('a Mac that slept past midnight goes on within half a minute', async () => {
  const { s } = await full(['a']);
  vi.setSystemTime(midnight + 8 * hour);
  await s.turn(30_000);
  expect(s.published).toEqual(['a']);
});

test('a check asked after midnight does not wait for a late timer', async () => {
  const { s } = await full(['a']);
  vi.setSystemTime(midnight + 1);
  s.ask('summary', 'b');
  await s.turn(500);
  expect(s.published).toEqual(['b']);
  // The new day had one place, so the first check waits for another day.
  await s.turn(minute);
  expect(s.published).toEqual(['b']);
  expect(waiting(s)).toHaveLength(1);
});

test('a clock that goes back a day finds that day as it was', async () => {
  const { s } = await full(['a', 'b']);
  await s.turn(midnight - Date.now() + 2000);
  expect(s.published).toEqual(['a']);
  vi.setSystemTime(noon);
  await s.turn(minute);
  expect(s.sent).toHaveLength(1);
  vi.setSystemTime(noon - 24 * hour);
  await s.turn(minute);
  // Nothing was sent that day, so nothing waits for it to end. The queue's own
  // times are still in the future, so when the check goes on is up to those.
  expect(status(s)).toMatchObject({ used: 0, localDate: '2026-06-30' });
  expect(waiting(s)).toEqual([]);
});

test('a restart keeps the count and the waiting checks', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-daily-'));
  try {
    const path = join(folder, 'one.db');
    const first = await one({ path });
    await first.s.configure({ dailyCheckLimit: 2 });
    first.s.jobs.start();
    first.s.answers.api = () => new Promise(() => {});
    first.s.ask('summary', 'cut-off');
    await first.s.turn();
    record(first.s, 1);
    first.s.ask('summary', 'later');
    await first.s.turn();
    expect(waiting(first.s)).toHaveLength(1);
    // The process ends here. What it had sent is still marked as possible.
    expect(first.s.ledger()[0]).toMatchObject({ status: 'possible' });
    const copy = join(folder, 'two.db');
    copyFileSync(path, copy);
    copyFileSync(path + '-wal', copy + '-wal');
    const outside = first.s.outside();
    await first.s.close();

    const s = (service = aiService({ path: copy, outside }));
    s.jobs.start();
    await s.turn(5 * minute);
    expect(s.sent).toEqual([]);
    expect(status(s)).toMatchObject({ used: 2, reached: true });
    expect(s.ledger()[0]).toMatchObject({ handoff: 'indeterminate' });
    await s.configure({ dailyCheckLimit: 3 });
    await s.turn(5 * minute);
    expect(s.sent).toHaveLength(1);
    await s.turn(midnight - Date.now() + 2 * minute);
    expect(s.published.sort()).toEqual(['cut-off', 'later']);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('a start after midnight wakes what the last process left waiting', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-daily-'));
  try {
    const path = join(folder, 'one.db');
    const { s: first } = await full(['a', 'b'], 1, path);
    const outside = { ...first.outside(), now: midnight + hour };
    await first.close();
    const s = (service = aiService({ path, outside }));
    s.jobs.start();
    await s.turn(2000);
    expect(s.published).toHaveLength(1);
    expect(waiting(s)).toHaveLength(1);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('a raise lets as many go on as it makes room for', async () => {
  const { s } = await full(['a', 'b', 'c'], 5);
  const before = wakes(s);
  record(s, 5);
  await s.configure({ dailyCheckLimit: 10 });
  await s.turn(minute);
  expect(wakes(s)).toBe(before);
  expect(s.sent).toEqual([]);
  await s.configure({ dailyCheckLimit: 11 });
  await s.turn(minute);
  expect(s.sent).toHaveLength(1);
  expect(waiting(s)).toHaveLength(2);
  expect(wakes(s)).toBeGreaterThan(before ?? 0);
  await s.configure({ dailyCheckLimit: 13 });
  await s.turn(minute);
  expect(s.published.sort()).toEqual(['a', 'b', 'c']);
});

test('AI that is off through midnight goes on when it is turned on', async () => {
  const { s } = await full(['a']);
  await s.configure({ enabled: false });
  const before = wakes(s);
  await s.turn(midnight - Date.now() + hour);
  expect(s.sent).toEqual([]);
  expect(wakes(s)).toBe(before);
  await s.configure({ enabled: true });
  await s.turn();
  expect(s.published).toEqual(['a']);
});

test('a new time zone that starts a new day wakes what waits', async () => {
  const { s } = await full(['a']);
  setZone(s, 'Pacific/Kiritimati');
  // It is already July 2 there, but today's send was made on that day too.
  s.db.transaction((tx) => s.dispatch.runtime.daily.reconcile(tx));
  await s.turn(minute);
  expect(s.sent).toEqual([]);
  // At 2 AM on July 3 there, it is still noon on July 2 in UTC.
  setZone(s, 'UTC');
  vi.setSystemTime(noon + 11 * hour);
  await s.turn(minute);
  expect(s.sent).toEqual([]);
  setZone(s, 'Asia/Tokyo');
  s.db.transaction((tx) => s.dispatch.runtime.daily.reconcile(tx));
  await s.turn();
  // It is 8 AM on July 2 in Tokyo, and the send was at 9 PM on July 1.
  expect(s.published).toEqual(['a']);
});

test('proof that a send never left gives its place back, once', async () => {
  const { s } = await full(['a', 'b']);
  const [send] = s.db.read((db) =>
    db.all<{ id: string }>(sql`SELECT id FROM ai_subscription_calls`),
  );
  const close = (handoff: 'not-sent' | 'indeterminate') =>
    s.db.transaction((tx) =>
      s.dispatch.runtime.closeSend(tx, send!.id, { handoff }),
    );
  s.db.transaction((tx) =>
    tx.db.run(sql`UPDATE ai_subscription_calls SET handoff = 'indeterminate'`),
  );
  close('indeterminate');
  await s.turn(minute);
  expect(s.sent).toEqual([]);
  close('not-sent');
  await s.turn(minute);
  expect(s.published).toHaveLength(1);
  const before = wakes(s);
  close('not-sent');
  await s.turn(minute);
  expect(wakes(s)).toBe(before);
  expect(s.sent).toHaveLength(1);
});

test('a wake that lands before the check has parked is not lost', async () => {
  const gate = sendBarrier('prepare');
  const { s } = await one({ adapters: gate.hold });
  await s.configure({ dailyCheckLimit: 1 });
  s.jobs.start();
  gate.close();
  s.ask('summary', 'a');
  await s.turn();
  record(s, 1);
  const { begin } = s.dispatch;
  let refused = 0;
  s.dispatch.begin = (call) => {
    const result = begin.call(s.dispatch, call);
    if (result.status === 'blocked' && !refused++)
      s.db.transaction((tx) =>
        s.dispatch.runtime.edit(tx, () =>
          tx.db.run(sql`UPDATE ai_language_settings SET daily_check_limit = 2`),
        ),
      );
    return result;
  };
  gate.open();
  await s.turn();
  expect(refused).toBe(1);
  expect(s.published).toEqual(['a']);
});

/** Sends and tests that may have left on this day. */
const counted = (s: AiService) => status(s).used;
/** The day is full from here on, whatever it had left. */
const fill = (s: AiService) =>
  s.configure({ dailyCheckLimit: Math.max(1, counted(s)) });
const limitCheck = () => Response.json({}, { status: 429 });
const many = (n: number) => Array.from({ length: n }, (_, i) => 'check-' + i);

/** One Claude account or one API provider that every check uses. */
async function using(kind: 'claude' | 'api') {
  const { s, id } = await one();
  if (kind === 'api') {
    s.jobs.start();
    await s.turn();
    return { s, id };
  }
  const account = await s.signIn('a');
  await s.configure({ main: await s.profile(account, haiku!) });
  s.jobs.start();
  await s.turn();
  return { s, id: account };
}

test.each(['claude', 'api'] as const)(
  'new checks and due retries all finish after the day is over (%s)',
  async (kind) => {
    const { s, id } = await using(kind);
    const { api, claude } = s.answers;
    s.answers.api = limitCheck;
    s.answers.claude = () => ({ kind: 'quota' });
    for (const check of many(4)) {
      s.ask('summary', check);
      await s.turn(100);
    }
    await s.turn(minute);
    await fill(s);
    expect(status(s).reached).toBe(true);
    for (const check of many(9).slice(4)) s.ask('summary', check);
    Object.assign(s.answers, { api, claude });
    const before = counted(s);
    // Everything becomes due, and nothing goes.
    await s.turn(8 * hour);
    expect(counted(s)).toBe(before);
    expect(s.published).toEqual([]);
    expect(s.retries().filter(({ batch }) => batch)).toEqual([]);
    await s.configure({ dailyCheckLimit: 1000 });
    await s.turn(minute);
    // The provider's own pause may be what is left.
    await s.turn(hour);
    expect(s.published.sort()).toEqual(many(9));
    expect(s.retries()).toEqual([]);
    expect(s.connection(id)).toMatchObject({ health: null });
  },
);

test('a due retry keeps its reason, its place and its time while the day is full', async () => {
  const { s } = await using('api');
  const { api } = s.answers;
  s.answers.api = (check, call) =>
    check === 'bad' ? limitCheck() : api(check, call);
  s.ask('summary', 'bad');
  // Sent alone with a limit each time, so its delay grows.
  await s.turn(2 * hour);
  const [before] = s.retries();
  expect(before).toMatchObject({ state: 'waiting', reason: 'rate-limited' });
  expect(before!.phase).toBeGreaterThan(0);
  await fill(s);
  const sends = s.sent.length;
  await s.turn(before!.dueAt! - Date.now() + hour);
  expect(s.sent).toHaveLength(sends);
  expect(s.retries()).toMatchObject([
    {
      state: 'waiting',
      phase: before!.phase,
      dueAt: before!.dueAt,
      reason: before!.reason,
      sentAt: before!.sentAt,
      batch: false,
    },
  ]);
  s.answers.api = api;
  await s.configure({ dailyCheckLimit: 1000 });
  await s.turn(5 * minute);
  expect(s.published).toEqual(['bad']);
});

test('a second try after an unreadable answer waits without losing it', async () => {
  const { s } = await using('api');
  const { api } = s.answers;
  await s.configure({ dailyCheckLimit: 1 });
  s.answers.api = () =>
    Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'no' } }],
    });
  s.ask('summary', 'one');
  await s.turn(hour);
  expect(s.sent).toHaveLength(1);
  expect(waiting(s)).toHaveLength(1);
  expect(s.retries()).toMatchObject([
    { state: 'inline', mode: 'repair', reason: 'unreadable', batch: false },
  ]);
  s.answers.api = api;
  await s.configure({ dailyCheckLimit: 2 });
  await s.turn();
  expect(s.sent).toHaveLength(2);
  expect(s.published).toEqual(['one']);
});

test('the test of a provider that is down waits for the day, unchanged', async () => {
  const { s, id } = await using('api');
  const { api } = s.answers;
  s.answers.api = () => Response.json({}, { status: 503 });
  s.ask('summary', 'one');
  await s.turn();
  await fill(s);
  const probes = s.probes.length;
  const before = s.connection(id);
  const runtime = () =>
    s.db.read((db) => db.all(sql`SELECT * FROM ai_endpoint_runtime`));
  const health = runtime();
  s.answers.api = api;
  await s.turn(6 * hour);
  expect(s.probes).toHaveLength(probes);
  expect(runtime()).toEqual(health);
  expect(s.connection(id)).toEqual(before);
  const tries = () =>
    s.db.read(
      (db) =>
        db.get<{ n: number }>(sql`SELECT count(*) AS n FROM job_attempts`)!.n,
    );
  const settled = tries();
  await s.turn(3 * hour);
  expect(tries()).toBe(settled);
  await s.turn(midnight - Date.now() + minute);
  expect(s.probes).toHaveLength(probes + 1);
  // The test took the one place. It proved the provider, so the check is next.
  await s.configure({ dailyCheckLimit: 2 });
  await s.turn(minute);
  expect(s.published).toEqual(['one']);
});

test('the test after a check timed out waits for the day, unchanged', async () => {
  const { s } = await using('api');
  const { api } = s.answers;
  s.answers.api = () => {
    throw Object.assign(new Error('synthetic timeout'), {
      name: 'TimeoutError',
    });
  };
  // The check itself takes the last place.
  await s.configure({ dailyCheckLimit: 1 });
  s.ask('summary', 'one');
  await s.turn();
  const rounds = () =>
    s.db.read((db) =>
      db.all<{ state: string; due_at: number }>(
        sql`SELECT state, due_at FROM ai_timeout_diagnostics`,
      ),
    );
  const before = rounds();
  expect(before).toMatchObject([{ state: 'pending' }]);
  s.answers.api = api;
  const used = counted(s);
  await s.turn(6 * hour);
  expect(counted(s)).toBe(used);
  expect(rounds()).toEqual(before);
  await s.configure({ dailyCheckLimit: 1000 });
  await s.turn(10 * minute);
  expect(rounds()).toMatchObject([{ state: 'completed' }]);
  expect(s.published).toEqual(['one']);
});

test.each([
  ['claude', 'day'],
  ['claude', 'provider'],
  ['api', 'day'],
  ['api', 'provider'],
] as const)(
  'on %s, checks go on after both waits when the %s ends first',
  async (kind, first) => {
    const { s, id } = await using(kind);
    const { api, claude } = s.answers;
    s.answers.api = () => Response.json({}, { status: 503 });
    s.answers.claude = () => ({ kind: 'quota' });
    const provider = async () => {
      Object.assign(s.answers, { api, claude });
      if (kind === 'claude') s.matches(id, 'a');
      expect((await s.act(id, 'recheck')).status).toBe(200);
      await s.turn(minute);
    };
    const day = async () => {
      await s.configure({ dailyCheckLimit: 1000 });
      await s.turn(minute);
    };
    s.ask('summary', 'check-0');
    await s.turn();
    await fill(s);
    for (const check of many(8).slice(1)) s.ask('summary', check);
    await s.turn(minute);
    const used = counted(s);
    await (first === 'day' ? day() : provider());
    expect(s.published).toEqual([]);
    if (first === 'provider') expect(counted(s)).toBe(used);
    await (first === 'day' ? provider() : day());
    await s.turn(hour);
    expect(s.published.sort()).toEqual(many(8));
    expect(s.retries()).toEqual([]);
  },
);

test('a retry that is due when a new day starts needs nothing else to wake it', async () => {
  const { s } = await using('api');
  const { api } = s.answers;
  s.answers.api = (check, call) =>
    check === 'bad' ? limitCheck() : api(check, call);
  s.ask('summary', 'bad');
  await s.turn(2 * hour);
  await fill(s);
  s.answers.api = api;
  const [{ dueAt } = { dueAt: 0 }] = s.retries();
  expect(dueAt).toBeLessThan(midnight);
  await s.turn(midnight - Date.now() - 1);
  expect(s.published).toEqual([]);
  await s.turn(minute);
  expect(s.published).toEqual(['bad']);
});

test('a retry that was let go as the day filled up is back in its place', async () => {
  const gate = sendBarrier('prepare');
  const { s } = await one({ adapters: gate.hold });
  const { api } = s.answers;
  s.jobs.start();
  s.answers.api = (check, call) =>
    check === 'bad' ? limitCheck() : api(check, call);
  s.ask('summary', 'bad');
  await s.turn(2 * hour);
  const [before] = s.retries();
  gate.close();
  await s.turn(before!.dueAt! - Date.now() + 1000);
  expect(s.retries()).toMatchObject([{ state: 'released', batch: true }]);
  await fill(s);
  gate.open();
  await s.turn(100);
  expect(waiting(s)).toHaveLength(1);
  expect(s.retries()).toEqual([
    { ...before, changedAt: expect.any(Number) as number },
  ]);
});
