import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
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

const hour = 3_600_000;
const noon = Date.parse('2026-07-01T12:00Z');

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
  const midnight = Date.parse('2026-07-02T00:00Z');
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
