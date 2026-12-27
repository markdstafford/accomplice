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
import { modelInputKey, modelInputWait } from '@accomplice/jobs';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  aiService,
  expectNothingOpen,
  haiku,
  type AiService,
} from './ai-service.test-support.js';

let folder: string;
let service: AiService | undefined;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'accomplice-upgrade-'));
});
afterEach(async () => {
  await service?.close();
  service = undefined;
  rmSync(folder, { recursive: true });
});

/** A database as the release before provider connections left it. */
function earlier(seed: (tx: DatabaseTransaction) => void) {
  const migrations = new URL(
    '../../../packages/store/migrations/',
    import.meta.url,
  );
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as { entries: { idx: number; tag: string }[] };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 48);
  mkdirSync(join(folder, 'meta'));
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  for (const { tag } of journal.entries)
    copyFileSync(new URL(tag + '.sql', migrations), join(folder, tag + '.sql'));
  const path = join(folder, 'test.db');
  const db = new ApplicationDatabase(path);
  db.migrate(folder);
  db.transaction(seed);
  db.close();
  return path;
}

const keyOf = (check: string) => modelInputKey('fixture.check:' + check);
const budget = (check: string, stop: string | null = null) =>
  sql`INSERT INTO ai_input_budgets
    (id,logical_key,job_key,task,revision_id,reservations,stop)
    VALUES (${check}, ${keyOf(check)}, ${'fixture.check:' + check},
      'conversation-summary', 'old:1', 2, ${stop})`;
const retry = (check: string, state: string, reason: string) =>
  sql`INSERT INTO ai_check_retry
    (logical_key,input,basis,revision,task,check_kind,destination,binding,generation,
      job_id,job_key,trigger,sent_at,changed_at,due_at,batch,phase,mode,state,reason)
    SELECT ${keyOf(check)}, ${check}, ${check}, 'old:1', 'conversation-summary',
      'summary', 'anthropic-default', '1', 0, id, key, last_trigger_seq, 5, 5,
      ${state === 'waiting' ? 5 : null}, 0, 0, 'initial', ${state}, ${reason}
    FROM jobs WHERE key = ${'fixture.check:' + check}`;
const failed = (check: string) => modelInputWait(keyOf(check));

/** Every wait for AI that the earlier release could save, and its records. */
const waits: Record<string, [reason: string, ...ReturnType<typeof budget>[]]> =
  {
    setup: ['needs-setup:route:conversation-summary'],
    review: ['ai-subscription-hold:' + keyOf('review')],
    paused: ['ai-endpoint-paused:anthropic-default'],
    'paused-and-waiting': [
      'ai-endpoint-paused:anthropic-default',
      retry('paused-and-waiting', 'waiting', 'connection'),
    ],
    refusals: ['ai-rejection-capacity:anthropic-default:language'],
    duplicate: ['ai-input-in-flight:gone'],
    'legacy-spend': [failed('legacy-spend')],
    budget: [failed('budget'), budget('budget', 'request-rejected')],
    waiting: [failed('waiting'), retry('waiting', 'waiting', 'timeout')],
    stopped: [
      failed('stopped'),
      budget('stopped', 'truncated'),
      retry('stopped', 'stopped', 'truncated'),
    ],
    observed: [
      failed('observed'),
      budget('observed', 'request-rejected'),
      retry('observed', 'inline', 'attempts-used-up'),
    ],
  };

test('every check that waited in the earlier release runs once AI is set up', async () => {
  const path = earlier((tx) => {
    let id = 0;
    for (const [check, [reason, ...records]] of Object.entries(waits)) {
      const payload = JSON.stringify({ recipe: 'summary', check, extra: 0 });
      tx.db
        .run(sql`INSERT INTO jobs (id, type, key, payload, state, blocked_reason,
          priority_class, base_priority, run_after, first_triggered_at, max_wait_until,
          last_trigger_seq, not_before, created_at, updated_at, execution_mode)
        VALUES (${++id}, 'fixture.check', ${'fixture.check:' + check}, ${payload},
          'blocked', ${reason}, 'normal', 0, 0, 0, 0, 0, 0, 0, 0, 'handler')`);
      for (const record of records) tx.db.run(record);
    }
  });
  const s = (service = aiService({ path }));
  s.jobs.start();
  await s.turn(60_000);
  expect(s.published).toEqual([]);
  const id = await s.signIn('seat');
  await s.configure({ main: await s.profile(id, haiku!), enabled: true });
  await s.turn(60_000);
  expect(s.published.sort()).toEqual(Object.keys(waits).sort());
  expect(s.sent).toHaveLength(Object.keys(waits).length);
  expectNothingOpen(s);
});
