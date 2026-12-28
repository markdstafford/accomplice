import { aiConnections, aiIncompleteChecks } from '@accomplice/contract';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
import { checksPerConversation } from './ai-daily-limit.js';
import { record } from './ai-daily-limit.test-support.js';
import { countWaiting, readIncompleteChecks } from './ai-incomplete-checks.js';
import { aiService, type AiService } from './ai-service.test-support.js';
import { chooseModel } from './ai-setup.test-support.js';
import {
  addMessage,
  address,
  referenceFixture,
  sourceId,
  viewer,
} from './reference-resolution.test-support.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';

const hour = 3_600_000;
const noon = Date.parse('2026-07-01T12:00Z');
const reset = noon + 12 * hour;

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

type Row = Partial<typeof aiCheckRetry.$inferInsert>;
type Wait = { row?: Row; job?: string };
const day = 'ai-daily-limit';
const firstTime: Wait = {
  row: { state: 'inline', reason: 'attempts-used-up', sentAt: 0, dueAt: null },
  job: day,
};

const list = (db: ApplicationDatabase, storage: string[] = [], at = noon) =>
  db.readCommitted((snapshot) =>
    aiIncompleteChecks.parse(
      readIncompleteChecks(
        snapshot,
        Buffer.alloc(32),
        25,
        undefined,
        at,
        storage,
      ).body,
    ),
  );

/** One conversation check and one grouping check, on a day that is full. */
function waiting({ row, job }: Wait, used = 1) {
  const db = new ApplicationDatabase(':memory:');
  open.push(() => db.close());
  db.migrate();
  referenceFixture(db);
  const setup = chooseModel(db);
  const destination = setup.connection('scripted').id;
  db.transaction((tx) => {
    const { key } = addMessage(tx, 1, 'Synthetic visible text');
    const materialRef = 'source-message:' + key;
    tx.db.run(sql`INSERT INTO material_state
      (material_ref, source_id, current_version, accessible, access_epoch)
      VALUES (${materialRef}, ${sourceId}, 1, 1, 0)`);
    tx.db.run(sql`UPDATE ai_language_settings SET daily_check_limit = 1`);
    for (const [index, value] of [
      { recipe: 'properties', checkKind: 'details', address },
      {
        recipe: 'grouping-pair',
        checkKind: 'grouping',
        ownerProof: [{ materialRef, observedVersion: 1, accessEpoch: 0 }],
      },
    ].entries()) {
      const id = index + 1;
      const name = value.checkKind;
      tx.db.run(sql`INSERT INTO jobs
        (id, type, key, payload, state, priority_class, base_priority, run_after,
          first_triggered_at, max_wait_until, last_trigger_seq, not_before,
          created_at, updated_at, execution_mode, blocked_reason)
        VALUES (${id}, 'fixture', ${'fixture:' + name}, '{}', 'blocked', 'background',
          0, 0, 0, 0, ${id}, 0, 0, 0, 'handler', ${job ?? 'ai-failed-input:' + name})`);
      tx.db
        .insert(aiCheckRetry)
        .values({
          logicalKey: name,
          input: 'input',
          basis: name,
          revision: 'revision',
          task: 'conversation-properties',
          viewer,
          source: sourceId,
          destination,
          binding: '1',
          generation: 1,
          jobId: id,
          jobKey: 'fixture:' + name,
          trigger: id,
          sentAt: 1,
          changedAt: 1,
          dueAt: noon,
          phase: 1,
          mode: 'initial',
          state: 'waiting',
          reason: 'timeout',
          ...(value as Row),
          ...row,
        })
        .run();
    }
  });
  record({ db }, used, { at: noon });
  const read = (storage: string[] = [], at = noon) => {
    const { items, other } = list(db, storage, at);
    // Both kinds follow one rule.
    expect(items).toHaveLength(1);
    expect(other).toHaveLength(1);
    const [{ reason, condition, retryAtMs }] = items as [
      (typeof items)[number],
    ];
    expect(other[0]).toMatchObject({ reason, condition, retryAtMs });
    return [reason, condition, retryAtMs];
  };
  const run = (statement: ReturnType<typeof sql>) =>
    db.transaction((tx) => tx.db.run(statement));
  return { db, setup, destination, read, run };
}

test('a check that was never asked waits for the day and has not failed', () => {
  const { read, db, destination, setup, run } = waiting(firstTime);
  expect(read()).toEqual([day.slice(3), 'daily-limit', null]);
  // One conversation waits, and no provider has work held for it.
  expect(db.read(countWaiting)).toEqual({
    checks: new Map(),
    conversations: 1,
    waitingForGrouping: false,
  });
  // Anything that has to be put right first is said instead.
  expect(read([destination])).toEqual(['storage', 'storage', null]);
  run(sql`UPDATE ai_connections SET pause = '{"reason":"key-rejected"}'`);
  expect(read()).toEqual(['daily-limit', 'provider', null]);
  run(sql`UPDATE ai_connections
    SET pause = '{"reason":"review-required","call":"one"}'`);
  expect(read()).toEqual(['daily-limit', 'review', null]);
  run(sql`UPDATE ai_connections SET pause = NULL`);
  setup.configure({ enabled: false });
  expect(read()).toEqual(['daily-limit', 'off', null]);
  setup.configure({ main: null });
  expect(read()).toEqual(['needs-setup', 'setup', null]);
});

test.each<[string, Wait]>([
  ['a first check', firstTime],
  [
    'a second try',
    {
      row: {
        state: 'inline',
        mode: 'repair',
        reason: 'unreadable',
        dueAt: null,
      },
      job: day,
    },
  ],
  ['a due retry', { job: day }],
  [
    'a retry of another day',
    { row: { dueAt: reset + 1, reason: 'rate-limited' }, job: day },
  ],
])(
  '%s that waits for the day still does after a new message, and its failure is not the new one',
  (_, wait) => {
    const { db, read, run } = waiting(wait);
    run(sql`UPDATE jobs SET last_trigger_seq = 99`);
    expect(read()).toEqual(['daily-limit', 'daily-limit', null]);
    // The new question was never asked, so no provider holds it.
    expect(db.read(countWaiting)).toEqual({
      checks: new Map(),
      conversations: 1,
      waitingForGrouping: false,
    });
    // Once its job is over, or waits for something else, this row says nothing.
    const gone = () => {
      expect(db.read(countWaiting).conversations).toBe(0);
      expect(list(db)).toEqual({ items: [], next: null, other: [] });
    };
    run(sql`UPDATE jobs SET blocked_reason = 'source-paused'`);
    gone();
    run(sql`UPDATE jobs SET state = 'done', blocked_reason = NULL`);
    gone();
    run(sql`UPDATE jobs SET state = 'blocked', blocked_reason = ${day}`);
    run(sql`UPDATE ai_check_retry SET state = 'stopped'`);
    gone();
  },
);

test.each<[string, Wait, unknown[]]>([
  [
    'a second try keeps its reason',
    {
      row: { state: 'inline', mode: 'repair', reason: 'unreadable' },
      job: day,
    },
    ['unreadable', 'daily-limit', null],
  ],
  [
    'a due retry waits for the day under its own wait',
    {},
    ['timeout', 'daily-limit', null],
  ],
  [
    'a retry that is due before the reset',
    { row: { dueAt: reset - 1 } },
    ['timeout', 'daily-limit', null],
  ],
  [
    'a retry that is due after the reset waits for its own time',
    { row: { dueAt: reset + 1 } },
    ['timeout', 'dated', reset + 1],
  ],
  [
    'a check saved while it had no model was never asked',
    { row: { reason: 'needs-setup', sentAt: 0, dueAt: null } },
    ['daily-limit', 'daily-limit', null],
  ],
  [
    'a stop is over and waits for nothing',
    { row: { state: 'stopped', reason: 'refusal' } },
    ['refusal', 'stopped', null],
  ],
  [
    'built-in search has no limit',
    { row: { recipe: null } },
    ['timeout', 'soon', null],
  ],
])('%s', (_, wait, expected) => {
  expect(waiting(wait).read()).toEqual(expected);
});

test('with room, or on the next day, a retry goes on soon', () => {
  expect(waiting({}, 0).read()).toEqual(['timeout', 'soon', null]);
  expect(waiting({}).read([], reset)).toEqual(['timeout', 'soon', null]);
});

test('a check behind the test of a timeout waits for the day only if the test does', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const { read, run, destination } = waiting({ row: { diagnostic: id } });
  run(sql`INSERT INTO ai_timeout_diagnostics
    (id, destination, due_at, binding, generation, revision, operation, task, state)
    VALUES (${id}, ${destination}, 0, '1', 1, 'revision', 'language', 'grouping-judge', 'pending')`);
  expect(read()).toEqual(['timeout', 'diagnostic', null]);
  run(sql`INSERT INTO jobs (id, type, key, payload, state, priority_class,
      base_priority, run_after, first_triggered_at, max_wait_until,
      last_trigger_seq, not_before, created_at, updated_at, execution_mode, blocked_reason)
    VALUES (9, 'fixture', ${'ai.timeout.diagnostic:' + id}, '{}', 'blocked',
      'background', 0, 0, 0, 0, 9, 0, 0, 0, 'handler', ${day})`);
  expect(read()).toEqual(['timeout', 'daily-limit', null]);
});

test("both reads of the providers carry today's count", async () => {
  const s = aiService({ random: () => 0.5 });
  open.push(() => s.close());
  vi.setSystemTime(noon);
  const id = await s.addKey();
  await s.configure({ main: await s.profile(id, 'api-model'), enabled: true });
  const read = async (detail: boolean) =>
    aiConnections.parse(
      (
        await (detail
          ? s.http.connectionsForSettings()
          : s.http.read({ kind: 'connections' }))
      ).body,
    );
  record(s, 3);
  await s.configure({ dailyCheckLimit: 4 });
  const dailyLimit = {
    enabled: true,
    used: 3,
    limit: 4,
    reached: false,
    resetAtMs: reset,
    localDate: '2026-07-01',
    timeZone: 'UTC',
    checksPerConversation: 6,
  };
  expect((await read(false)).dailyLimit).toEqual(dailyLimit);
  expect(await read(true)).toMatchObject({
    dailyLimit,
    waitingConversations: 0,
    waitingForGrouping: false,
  });
  record(s, 1);
  expect((await read(true)).dailyLimit).toMatchObject({
    used: 4,
    reached: true,
  });
});

/** Conversations whose details check worked, with this many other checks. */
function conversations(
  s: Pick<AiService, 'db'>,
  first: number,
  count: number,
  others = 0,
  at = noon - hour,
) {
  for (let n = first; n < first + count; n++) {
    s.db.transaction((tx) =>
      tx.db.run(sql`INSERT OR IGNORE INTO jobs (id, type, key, payload, state,
          priority_class, base_priority, run_after, first_triggered_at,
          max_wait_until, last_trigger_seq, not_before, created_at, updated_at, execution_mode)
        VALUES (${1000 + n}, 'fixture', ${'conversations.conversation-properties:address-' + n},
          '{}', 'done', 'background', 0, 0, 0, 0, ${1000 + n}, 0, 0, 0, 'handler')`),
    );
    record(s, 1, { task: 'conversation-properties', job: 1000 + n, at });
  }
  record(s, others, { at });
}

test('the average counts finished conversations of the last seven days', () => {
  const db = new ApplicationDatabase(':memory:');
  open.push(() => db.close());
  db.migrate();
  chooseModel(db);
  const average = (at = noon) => db.read((r) => checksPerConversation(r, at));
  expect(average()).toBe(6);
  conversations({ db }, 0, 49, 200);
  // The same conversation again, one without a job, and what never left.
  conversations({ db }, 0, 1);
  record({ db }, 5, { task: 'conversation-properties', at: noon - hour });
  record({ db }, 9, { handoff: 'not-sent', at: noon - hour });
  record({ db }, 9, { task: 'embedding', at: noon - hour });
  record({ db }, 9, { ledger: false, at: noon - hour });
  expect(average()).toBe(6);
  conversations({ db }, 49, 1);
  expect(average()).toBe((49 + 200 + 1 + 5 + 1) / 50);
  // Seven days later all of it is too old.
  expect(average(noon + 7 * 24 * hour)).toBe(6);
});

test('the average is worked out once an hour, away from the reads', async () => {
  const s = aiService();
  open.push(() => s.close());
  vi.setSystemTime(noon);
  const id = await s.addKey();
  await s.configure({ main: await s.profile(id, 'api-model') });
  const read = async () => {
    const { body } = await s.http.read({ kind: 'connections' });
    return (body as { dailyLimit: { checksPerConversation: number } })
      .dailyLimit.checksPerConversation;
  };
  s.http.start();
  await s.turn(0);
  conversations(s, 0, 50, 100);
  expect(await read()).toBe(6);
  await s.turn(hour - 1);
  await read();
  await s.turn(0);
  expect(await read()).toBe(6);
  await s.turn(1);
  // The read that starts the work does not wait for it.
  expect(await read()).toBe(6);
  await s.turn(0);
  expect(await read()).toBe(3);
  // A clock that is set back a week does not keep an average of the future.
  vi.setSystemTime(noon - 8 * 24 * hour);
  await read();
  await s.turn(0);
  expect(await read()).toBe(6);
});
