import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ApplicationDatabase } from './database.js';

let dir: string;
let db: ApplicationDatabase;
// Seeds rows as the earlier release left them, outside the writer's scope.
let file: Sqlite.Database;
function migrateThrough(index: number) {
  const migrations = new URL('../migrations/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as { entries: { idx: number; tag: string }[] };
  journal.entries = journal.entries.filter(({ idx }) => idx <= index);
  mkdirSync(join(dir, 'meta'), { recursive: true });
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  for (const { tag } of journal.entries)
    copyFileSync(new URL(tag + '.sql', migrations), join(dir, tag + '.sql'));
  db.migrate(dir);
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'accomplice-connections-'));
  db = new ApplicationDatabase(join(dir, 'db.sqlite'));
  migrateThrough(48);
  file = new Sqlite(join(dir, 'db.sqlite'));
});
afterEach(() => {
  file.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const all = (query: SQL) => drizzle(file).all(query);
const run = (...queries: SQL[]) =>
  drizzle(file).transaction((tx) =>
    queries.forEach((query) => void tx.run(query)),
  );
const refused = (message: string) =>
  expect.objectContaining({ cause: expect.objectContaining({ message }) });

const teamTarget =
  '{"kind":"subscription","connectionId":"claude-team","bindingRevision":2}';
const job = (
  id: number,
  state: 'blocked' | 'running' | 'dead',
  reason: string | null,
  payload = '{}',
  type = 'fixture',
) => sql`INSERT INTO jobs (id,type,key,payload,state,priority_class,base_priority,
    run_after,first_triggered_at,max_wait_until,last_trigger_seq,not_before,created_at,
    updated_at,execution_mode,blocked_reason,current_attempt_id,lease_expires_at)
  VALUES (${id}, ${type}, ${'key:' + id}, ${payload}, ${state}, 'normal', 0,
    0, 0, 0, 1, 0, 0, 0, 'handler', ${reason},
    ${state === 'running' ? 'attempt' : null}, ${state === 'running' ? 9e12 : null})`;
const budget = (id: string) => sql`INSERT INTO ai_input_budgets
  (id,logical_key,job_key,task,revision_id,reservations)
  VALUES (${id}, ${'logical:' + id}, 'key', 'conversation-summary', 'team:1', 1)`;
const call = (
  id: string,
  status: string,
) => sql`INSERT INTO ai_subscription_calls
  (id,binding,generation,basis,input,recipe,status)
  VALUES (${id}, 2, 1, ${id}, ${'input:' + id}, 'summary', ${status})`;
const usage = (id: string, outcome: string) => sql`INSERT INTO ai_usage
  (id,job_id,attempt_id,task,profile_revision_id,started_at_ms,outcome,cost_kind)
  VALUES (${id}, 1, 'attempt', 'conversation-summary', 'team:1', 5000, ${outcome}, 'unknown')`;
const retry = (
  id: string,
  jobId: number,
  row: {
    state: string;
    phase: number;
    due?: number | null;
    reason?: string | null;
    task?: string;
    check?: string;
  },
) => sql`INSERT INTO ai_check_retry
  (logical_key,input,basis,revision,task,check_kind,destination,binding,generation,job_id,
   job_key,trigger,call_id,attempt,sent_at,changed_at,due_at,batch,diagnostic,phase,mode,state,reason)
  VALUES (${'logical:' + id}, ${'input:' + id}, ${id}, 'team:1',
    ${row.task ?? 'conversation-summary'}, ${row.check ?? 'summary'},
    'subscription:claude-team', '2', 1, ${jobId}, ${'key:' + jobId}, 1,
    ${row.state === 'sending' ? id : null}, null, 5000, 6000, ${row.due ?? null}, 1, 'old',
    ${row.phase}, 'initial', ${row.state}, ${row.reason ?? null})`;

test('an earlier installation opens with AI off, no models, and its history and waiting work', () => {
  run(
    sql`PRAGMA defer_foreign_keys = ON`,
    sql`INSERT INTO ai_credentials (id,name,secret_ref,version,key_present,status)
      VALUES ('key','Key','ai:key',4,1,'valid')`,
    sql`INSERT INTO ai_profiles VALUES ('team','language','team:1')`,
    sql`INSERT INTO ai_profile_revisions
      VALUES ('team:1','team',1,'Team',1,'model','{}',${teamTarget},NULL)`,
    sql`UPDATE ai_routes SET profile_id = 'team', version = 3 WHERE task <> 'embedding'`,
    sql`INSERT INTO ai_target_checks (revision_id,status) VALUES ('fast:1','valid')`,
    sql`INSERT INTO ai_subscription VALUES ('claude-team','{"version":9}')`,
    sql`INSERT INTO ai_subscription_bindings
      VALUES (1,'{"plan":"team","label":"first"}'), (2,'{"plan":"team","label":"second"}')`,
    budget('held'),
    budget('sending'),
    budget('done'),
    call('held', 'held'),
    call('sending', 'possible'),
    call('done', 'settled'),
    usage('held', 'started'),
    usage('sending', 'started'),
    usage('done', 'success'),
    job(1, 'blocked', 'needs-setup:route:conversation-summary'),
    job(2, 'blocked', 'ai-failed-input:logical:held'),
    job(3, 'running', null),
    job(4, 'blocked', 'ai-failed-input:logical:permission'),
    job(5, 'blocked', 'ai-failed-input:logical:review'),
    job(6, 'dead', null),
    job(7, 'blocked', 'needs-setup:space:space'),
    job(
      8,
      'blocked',
      'ai-failed-input:logical:cut',
      '{"kind":"split","cut":3}',
    ),
    job(9, 'blocked', 'ai-endpoint-paused:anthropic-default'),
    job(10, 'blocked', 'ai-failed-input:logical:done'),
    job(11, 'blocked', 'ai-failed-input:logical:without-a-budget'),
    // Search follows its own model, and none of this touches it.
    job(12, 'blocked', 'ai-endpoint-paused:anthropic-default', '{}', 'embed'),
    job(13, 'blocked', 'ai-failed-input:logical:search', '{}', 'embed'),
    sql`INSERT INTO job_wakes (reason,seq,ready_at)
      VALUES ('ai-endpoint-paused:anthropic-default',1,0), ('ai-failed-input:logical:done',2,0)`,
    retry('sending', 3, { state: 'sending', phase: 3 }),
    retry('permission', 4, {
      state: 'waiting',
      phase: 0,
      due: 7000,
      reason: 'team-permission',
    }),
    retry('review', 5, {
      state: 'waiting',
      phase: 2,
      due: 8000,
      reason: 'team-review',
    }),
    retry('stopped', 6, { state: 'stopped', phase: 0, reason: 'refusal' }),
    retry('cut', 8, {
      state: 'released',
      phase: 1,
      due: 9000,
      reason: 'timeout',
      task: 'grouping-judge',
      check: 'grouping',
    }),
    sql`INSERT INTO ai_job_resolutions VALUES
      (3,1,'conversation-summary','team:1','attempt',1), (6,1,'conversation-summary','team:1','attempt',1)`,
  );
  const revisions = all(sql`SELECT * FROM ai_profile_revisions ORDER BY id`);
  const search = all(
    sql`SELECT * FROM ai_embedding_space_members ORDER BY revision_id`,
  );

  // Freeze the provider transition independently of later recipe retirement.
  migrateThrough(50);

  // Off, with nothing chosen and every step following the main model.
  expect(all(sql`SELECT * FROM ai_language_settings`)).toEqual([
    {
      id: 1,
      main_profile_id: null,
      enabled: 0,
      version: 1,
      daily_check_limit: 1000,
    },
  ]);
  const routes = all(
    sql`SELECT count(*) AS n, sum(follows_main) AS following, count(profile_id) AS chosen FROM ai_check_routes`,
  );
  expect(routes).toEqual([{ n: 10, following: 10, chosen: 0 }]);
  expect(all(sql`SELECT task FROM ai_routes`)).toEqual([{ task: 'embedding' }]);
  expect(
    all(
      sql`SELECT revision_id FROM ai_target_checks WHERE revision_id = 'fast:1'`,
    ),
  ).toEqual([]);

  // History keeps its rows and links.
  expect(all(sql`SELECT * FROM ai_profile_revisions ORDER BY id`)).toEqual(
    revisions,
  );
  expect(
    all(sql`SELECT * FROM ai_embedding_space_members ORDER BY revision_id`),
  ).toEqual(search);
  expect(
    all(sql`SELECT id, state, active_binding FROM ai_connections`),
  ).toEqual([
    { id: 'claude-team-history', state: 'disconnected', active_binding: null },
  ]);
  expect(
    all(
      sql`SELECT revision, connection_id, ordinal FROM ai_subscription_bindings`,
    ),
  ).toEqual([
    { revision: 1, connection_id: 'claude-team-history', ordinal: 1 },
    { revision: 2, connection_id: 'claude-team-history', ordinal: 2 },
  ]);
  expect(all(sql`SELECT key_version, status FROM ai_credentials`)).toEqual([
    { key_version: 4, status: 'valid' },
  ]);

  // Unanswered sends are settled as unknown, once.
  expect(
    all(
      sql`SELECT id, connection_id, status, handoff FROM ai_subscription_calls ORDER BY id`,
    ),
  ).toEqual(
    [
      { id: 'done', status: 'settled', handoff: null },
      { id: 'held', status: 'settled', handoff: 'indeterminate' },
      { id: 'sending', status: 'settled', handoff: 'indeterminate' },
    ].map((row) => ({ ...row, connection_id: 'claude-team-history' })),
  );
  expect(
    all(sql`SELECT id, reservations FROM ai_input_budgets ORDER BY id`),
  ).toEqual([
    { id: 'done', reservations: 1 },
    { id: 'held', reservations: 0 },
    { id: 'sending', reservations: 0 },
  ]);
  expect(all(sql`SELECT id, outcome FROM ai_usage ORDER BY id`)).toEqual([
    { id: 'done', outcome: 'success' },
    { id: 'held', outcome: 'indeterminate' },
    { id: 'sending', outcome: 'indeterminate' },
  ]);

  // Waiting work keeps its retry time and has no review left to answer.
  const waiting = { state: 'waiting', destination: 'needs-setup', batch: 0 };
  expect(
    all(sql`SELECT basis, recipe, state, destination, batch, reason, phase, due_at AS due
      FROM ai_check_retry ORDER BY basis`),
  ).toEqual([
    {
      ...waiting,
      basis: 'cut',
      recipe: 'grouping-cut-recheck',
      reason: 'timeout',
      phase: 1,
      due: 9000,
    },
    {
      ...waiting,
      basis: 'permission',
      recipe: 'summary',
      reason: 'needs-setup',
      phase: 0,
      due: 7000,
    },
    {
      ...waiting,
      basis: 'review',
      recipe: 'summary',
      reason: 'send-unknown',
      phase: 2,
      due: 8000,
    },
    {
      ...waiting,
      basis: 'sending',
      recipe: 'summary',
      reason: 'send-unknown',
      phase: 4,
      due: 5000 + 4 * 3_600_000,
    },
    {
      ...waiting,
      basis: 'stopped',
      recipe: 'summary',
      state: 'stopped',
      reason: 'refusal',
      phase: 0,
      due: null,
    },
  ]);
  expect(
    all(
      sql`SELECT id, state, blocked_reason AS reason, lease_expires_at AS lease FROM jobs ORDER BY id`,
    ),
  ).toEqual([
    { id: 1, state: 'pending', reason: null, lease: null },
    { id: 2, state: 'pending', reason: null, lease: null },
    { id: 3, state: 'running', reason: null, lease: 0 },
    {
      id: 4,
      state: 'blocked',
      reason: 'ai-failed-input:logical:permission',
      lease: null,
    },
    {
      id: 5,
      state: 'blocked',
      reason: 'ai-failed-input:logical:review',
      lease: null,
    },
    { id: 6, state: 'dead', reason: null, lease: null },
    { id: 7, state: 'blocked', reason: 'needs-setup:space:space', lease: null },
    {
      id: 8,
      state: 'blocked',
      reason: 'ai-failed-input:logical:cut',
      lease: null,
    },
    { id: 9, state: 'pending', reason: null, lease: null },
    { id: 10, state: 'pending', reason: null, lease: null },
    { id: 11, state: 'pending', reason: null, lease: null },
    {
      id: 12,
      state: 'blocked',
      reason: 'ai-endpoint-paused:anthropic-default',
      lease: null,
    },
    {
      id: 13,
      state: 'blocked',
      reason: 'ai-failed-input:logical:search',
      lease: null,
    },
  ]);
  expect(all(sql`SELECT reason FROM job_wakes`)).toEqual([
    { reason: 'ai-failed-input:logical:done' },
  ]);
  expect(all(sql`SELECT job_id FROM ai_job_resolutions`)).toEqual([
    { job_id: 6 },
  ]);
  expect(all(sql`PRAGMA foreign_key_check`)).toEqual([]);
});

test('a new installation has no history connection, and saved rows stay consistent', () => {
  db.migrate();
  expect(all(sql`SELECT * FROM ai_connections`)).toEqual([]);
  const insert = (target: string, endpoint: string | null) => () =>
    run(
      sql`PRAGMA defer_foreign_keys = ON`,
      sql`INSERT INTO ai_profiles VALUES ('new','language','new:1')`,
      sql`INSERT INTO ai_profile_revisions
        VALUES ('new:1','new',1,'New',1,'model','{}',${target},${endpoint})`,
    );
  expect(insert('{"kind":"remote"}', null)).toThrow();
  expect(
    insert('{"kind":"remote","connectionId":"c"}', 'anthropic-default'),
  ).toThrow();
  expect(insert('{"kind":"remote","connectionId":"c"}', null)).not.toThrow();
  expect(() =>
    run(sql`UPDATE ai_profile_revisions SET name = 'Changed'`),
  ).toThrow(refused('AI revisions are immutable'));
  expect(() => run(sql`UPDATE ai_language_settings SET enabled = 1`)).toThrow();

  run(
    sql`INSERT INTO ai_connections (id,kind,label,state,billing)
      VALUES ('one','api','One','setup','unknown'), ('two','api','Two','setup','unknown')`,
    sql`INSERT INTO ai_subscription_bindings VALUES (1,'one',1,'{}')`,
  );
  expect(() => run(sql`UPDATE ai_connections SET state = 'active'`)).toThrow();
  expect(() =>
    run(sql`UPDATE ai_connections SET active_binding = 1 WHERE id = 'two'`),
  ).toThrow();
  expect(() =>
    run(sql`INSERT INTO ai_subscription_calls
      (id,connection_id,binding,generation,basis,input,recipe,status)
      VALUES ('call','two',1,1,'basis','input','summary','possible')`),
  ).toThrow();
  expect(() =>
    run(sql`UPDATE ai_subscription_bindings SET ordinal = 2`),
  ).toThrow(refused('Subscription bindings are immutable'));
});
