import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { countedSends, dailyCheckStatus } from './ai-daily-limit.js';
import { aiService, type AiService } from './ai-service.test-support.js';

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
