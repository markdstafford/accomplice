import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { priorityClasses } from '../tuning.js';

export const jobRows = sqliteTable(
  'jobs',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    type: text().notNull(),
    key: text().notNull(),
    payload: text().notNull(),
    state: text({
      enum: ['pending', 'running', 'blocked', 'done', 'dead'],
    }).notNull(),
    priorityClass: text('priority_class', { enum: priorityClasses }).notNull(),
    basePriority: integer('base_priority').notNull(),
    runAfter: integer('run_after').notNull(),
    firstTriggeredAt: integer('first_triggered_at').notNull(),
    maxWaitUntil: integer('max_wait_until').notNull(),
    lastTriggerSeq: integer('last_trigger_seq').notNull(),
    notBefore: integer('not_before').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    attempts: integer().notNull().default(0),
    currentAttemptId: text('current_attempt_id'),
    leaseExpiresAt: integer('lease_expires_at'),
    claimWakeSeq: integer('claim_wake_seq'),
    blockedReason: text('blocked_reason'),
    lastError: text('last_error'),
    executionMode: text('execution_mode', {
      enum: ['handler', 'reconcile'],
    }).notNull(),
  },
  (t) => [
    check('jobs_payload_json', sql`json_valid(${t.payload})`),
    check(
      'jobs_state',
      sql`${t.state} IN ('pending', 'running', 'blocked', 'done', 'dead')`,
    ),
    check(
      'jobs_class',
      sql`${t.priorityClass} IN ('live', 'user-visible', 'normal', 'background')`,
    ),
    check('jobs_attempt_count', sql`${t.attempts} >= 0`),
    check(
      'jobs_claim_fields',
      sql`(${t.state} = 'running') = (${t.currentAttemptId} IS NOT NULL)
    AND (${t.state} = 'running') = (${t.leaseExpiresAt} IS NOT NULL)`,
    ),
    check(
      'jobs_block_field',
      sql`(${t.state} = 'blocked') = (${t.blockedReason} IS NOT NULL)`,
    ),
    check('jobs_mode', sql`${t.executionMode} IN ('handler', 'reconcile')`),
    uniqueIndex('jobs_pending_key')
      .on(t.key)
      .where(sql`${t.state} = 'pending'`),
    uniqueIndex('jobs_waiting_handler_key')
      .on(t.key)
      .where(
        sql`${t.executionMode} = 'handler' AND ${t.state} IN ('pending', 'blocked')`,
      ),
    uniqueIndex('jobs_running_key')
      .on(t.key)
      .where(sql`${t.state} = 'running'`),
    index('jobs_pending_due')
      .on(sql`max(run_after, not_before)`)
      .where(sql`${t.state} = 'pending'`),
    index('jobs_running_expiry')
      .on(t.leaseExpiresAt)
      .where(sql`${t.state} = 'running'`),
    index('jobs_running_wake_seq')
      .on(t.claimWakeSeq)
      .where(sql`${t.state} = 'running'`),
    index('jobs_block_reason')
      .on(t.blockedReason)
      .where(sql`${t.state} = 'blocked'`),
    index('jobs_history_key').on(t.key, t.id),
    index('jobs_dead_audit')
      .on(t.id)
      .where(sql`${t.state} = 'dead'`),
  ],
);

export const attemptRows = sqliteTable(
  'job_attempts',
  {
    id: text().primaryKey(),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobRows.id),
    started: integer().notNull(),
    finished: integer(),
    outcome: text(),
    error: text(),
  },
  (t) => [
    check(
      'job_attempts_finished_outcome',
      sql`(${t.finished} IS NULL) = (${t.outcome} IS NULL)`,
    ),
    index('job_attempts_job_history').on(t.jobId, t.started),
  ],
);

// A claim's sequence is only a watermark; only this reason's transition wakes it.
export const jobWakeRows = sqliteTable(
  'job_wakes',
  {
    reason: text().primaryKey(),
    seq: integer().notNull(),
    readyAt: integer('ready_at').notNull(),
    retired: integer({ mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    index('job_wakes_retired_seq')
      .on(t.seq)
      .where(sql`${t.retired} = 1`),
  ],
);
