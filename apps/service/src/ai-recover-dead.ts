import { eq, sql } from 'drizzle-orm';
import {
  continueWith,
  modelInputKey,
  modelInputWait,
  type DomainGuards,
  type JobEvent,
  type Jobs,
} from '@accomplice/jobs';
import { aiLegacyHolds, tasks, type Task } from '@accomplice/ai';
import type {
  ApplicationDatabase,
  ReadDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import { z } from 'zod';
import { aiDeadAudit, aiDeadDispositions } from './schema/ai-recovery.js';

const version = 1;
const type = 'ai.recover-dead';
const key = type + ':v1';
const page = 100;

type Dead = { id: number; type: string; key: string; payload: string };
const guards: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: (db) => {
    const state = checkpoint(db);
    return !!state && (!state.complete || state.legacyCursor < state.through);
  },
  inputsUnchanged: () => true,
};
const checkpoint = (db: ReadDatabase) =>
  db.select().from(aiDeadAudit).where(eq(aiDeadAudit.version, version)).get();
export const legacyIndexReady = 'ai-legacy-hold-index';
const uncertain = sql`(
  outcome IN ('started', 'indeterminate', 'success', 'invalid-output')
  OR cost_kind <> 'reported' OR amount_millionths IS NULL OR amount_millionths <> 0
)`;
const logical = (key: string) =>
  modelInputKey(
    key.replace(
      /^attention\.unstructured\.background:/,
      'attention.unstructured:',
    ),
  );

function indexHolds(
  tx: DatabaseTransaction,
  state: NonNullable<ReturnType<typeof checkpoint>>,
) {
  const rows = tx.db.all<{ id: number; key: string }>(sql`
    SELECT id, key FROM jobs WHERE state = 'dead'
      AND id > ${state.legacyCursor} AND id <= ${state.through}
    ORDER BY id LIMIT ${page}
  `);
  for (const row of rows) {
    const inputs = tx.db.all<{ task: Task; revisionId: string }>(sql`
      SELECT DISTINCT task, profile_revision_id AS revisionId
      FROM ai_usage WHERE job_id = ${row.id} AND ${uncertain}
    `);
    for (const input of inputs) {
      if (!tasks.includes(input.task)) continue;
      const values = {
        ...input,
        logicalKey: logical(row.key),
        jobKey: row.key,
        jobId: row.id,
      };
      tx.db
        .insert(aiLegacyHolds)
        .values(values)
        .onConflictDoUpdate({
          target: [
            aiLegacyHolds.revisionId,
            aiLegacyHolds.task,
            aiLegacyHolds.logicalKey,
            aiLegacyHolds.jobKey,
          ],
          set: { jobId: row.id },
        })
        .run();
    }
  }
  const legacyCursor = rows.length < page ? state.through : rows.at(-1)!.id;
  tx.db
    .update(aiDeadAudit)
    .set({ legacyCursor })
    .where(eq(aiDeadAudit.version, version))
    .run();
  return legacyCursor === state.through;
}

export function legacyIndexComplete(db: ReadDatabase) {
  const state = checkpoint(db);
  return !state || state.legacyCursor >= state.through;
}

// The old usage ledger does not identify an exact recipe basis or prove that
// a missing usage counter meant zero cost. Do not replay a saved job payload.
function classify(
  db: ReadDatabase,
  jobs: Jobs,
  dead: Dead,
): Pick<typeof aiDeadDispositions.$inferInsert, 'outcome' | 'reason'> {
  const identity = jobs.historicalType(dead);
  if (identity !== 'known')
    return { outcome: 'review-needed', reason: identity };
  if (
    db.get(sql`
    SELECT 1 FROM jobs WHERE key = ${dead.key} AND id > ${dead.id}
      AND state IN ('pending', 'running', 'blocked', 'done') LIMIT 1
  `)
  )
    return { outcome: 'no-replacement', reason: 'superseded' };
  if (dead.type === 'conversations.refresh' || dead.type === 'views.reconcile')
    return { outcome: 'domain-recovery', reason: 'projection-recovery' };
  if (
    dead.type === 'slack.catch-up' &&
    db.get(sql`
    SELECT 1 FROM slack_catch_up_step s
      JOIN slack_catch_up_run r ON r.id = s.run_id
      WHERE s.job_id = ${dead.id} AND s.state = 'pending' AND r.state = 'active'
  `)
  )
    return { outcome: 'domain-recovery', reason: 'slack-checkpoint-owner' };
  if (
    db.get(sql`
    SELECT 1 FROM ai_usage WHERE job_id = ${dead.id} AND ${uncertain} LIMIT 1
  `)
  )
    return { outcome: 'budget-held', reason: 'unproven-model-billing' };
  return { outcome: 'review-needed', reason: 'unproven-replay' };
}

export function registerDeadAudit(
  database: ApplicationDatabase,
  jobs: Jobs,
  recoverProjection: (tx: DatabaseTransaction) => void,
  log?: (event: JobEvent) => void,
) {
  const obligation = { type, key, payload: {} };
  jobs.defineJobType({
    type,
    keyFor: () => key,
    payload: z.strictObject({}),
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
    retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
    onLeaseExpired: 'reclaim',
    handler(ctx) {
      ctx.commitIfCurrent(guards, (tx) => {
        const state = checkpoint(tx.db);
        if (!state) return;
        if (state.legacyCursor < state.through) {
          if (!indexHolds(tx, state)) return continueWith({});
          jobs.unblock(tx, legacyIndexReady);
          if (!state.complete) return continueWith({});
          return;
        }
        const rows = tx.db.all<Dead>(sql`
          SELECT id, type, key, payload FROM jobs
          WHERE state = 'dead' AND id > ${state.cursor} AND id <= ${state.through}
          ORDER BY id LIMIT ${page}
        `);
        const totals = {
          'no-replacement': 0,
          'domain-recovery': 0,
          'review-needed': 0,
          'budget-held': 0,
        };
        let projection = false;
        for (const row of rows) {
          const decision = classify(tx.db, jobs, row);
          totals[decision.outcome]++;
          projection ||= decision.reason === 'projection-recovery';
          tx.db
            .insert(aiDeadDispositions)
            .values({
              jobId: row.id,
              type: decision.reason === 'unknown-type' ? 'unknown' : row.type,
              ...decision,
            })
            .run();
        }
        if (projection) recoverProjection(tx);
        const complete = rows.length < page;
        tx.db
          .update(aiDeadAudit)
          .set({
            cursor: rows.at(-1)?.id ?? state.cursor,
            population: state.population + rows.length,
            complete,
          })
          .where(eq(aiDeadAudit.version, version))
          .run();
        database.afterCommit(tx, () => {
          for (const [outcome, count] of Object.entries(totals))
            if (count) log?.({ event: 'worker', type, outcome, count });
          if (complete)
            log?.({
              event: 'worker',
              type,
              outcome: 'complete',
              count: state.population + rows.length,
            });
        });
        if (!complete) return continueWith({});
      });
    },
  });
  jobs.registerRecovery((tx) => {
    const state = checkpoint(tx.db);
    if (
      state &&
      (!state.complete || state.legacyCursor < state.through) &&
      !jobs.hasObligation(tx, key)
    )
      jobs.enqueue(tx, obligation);
  });
}

/** Until a basis can be established, never turn an old unknown charge into a
 * fresh budget on the same obligation and revision. This also applies while
 * the paced audit is still scanning, so new seeds cannot race it. */
export function legacyModelSpendUncertain(
  db: ReadDatabase,
  jobKey: string,
  revisionId: string,
): boolean {
  const state = checkpoint(db);
  if (!state?.through) return false;
  if (state.legacyCursor >= state.through)
    return !!db.get(sql`
      SELECT 1 FROM ai_legacy_holds WHERE job_key = ${jobKey}
      AND revision_id = ${revisionId} LIMIT 1
    `);
  return !!db.get(sql`
    SELECT 1 FROM jobs j JOIN ai_usage u ON u.job_id = j.id
      WHERE j.key = ${jobKey} AND j.id <= ${state.through} AND j.state = 'dead'
      AND u.profile_revision_id = ${revisionId} AND ${uncertain}
      LIMIT 1
  `);
}

export function pruneAiState(
  tx: DatabaseTransaction,
  limit: number,
  jobs?: Jobs,
): boolean {
  // Only a permanently inactive embedding space is proof that no future
  // dispatch can revive its exact budget. An orphaned profile revision is not.
  const terminal = tx.db.all<{
    id: string;
    jobKey: string;
    logicalKey: string;
  }>(sql`
      SELECT b.id, b.job_key AS jobKey, b.logical_key AS logicalKey FROM embedding_spaces s
        JOIN ai_input_budgets b ON b.space_id = s.id
      WHERE s.status IN ('discarded', 'retired')
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.key = b.job_key
          AND (j.state = 'running' OR (${jobs ? 0 : 1} = 1 AND j.state IN ('pending', 'blocked'))))
        AND NOT EXISTS (
          SELECT 1 FROM jobs j JOIN ai_usage u ON u.job_id = j.id
          WHERE j.key = b.job_key AND u.outcome = 'started'
        )
      LIMIT ${limit}
  `);
  for (const { id, jobKey, logicalKey } of terminal) {
    jobs?.retireUnclaimed(tx, jobKey);
    jobs?.retireWake(tx, modelInputWait(logicalKey));
    tx.db.run(sql`DELETE FROM ai_input_budgets WHERE id = ${id}`);
  }
  const markers = tx.db.all<{ id: string }>(sql`
    SELECT b.id FROM ai_input_budgets b WHERE b.recovery_binding IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ai_endpoint_runtime r WHERE r.binding = b.recovery_binding)
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.key = b.job_key AND j.state = 'running')
    LIMIT ${limit}
  `);
  for (const { id } of markers) {
    tx.db.run(
      sql`DELETE FROM ai_input_budgets WHERE id = ${id} AND reservations = 0 AND stop IS NULL`,
    );
    tx.db.run(
      sql`UPDATE ai_input_budgets SET recovery_binding = NULL, recovery_generation = NULL WHERE id = ${id}`,
    );
  }
  return terminal.length === limit || markers.length === limit;
}
