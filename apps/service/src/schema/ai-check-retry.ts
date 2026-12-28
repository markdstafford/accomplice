import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { Recipe } from '@accomplice/ai';

/** Writer-owned schedule, separate from the Jobs carrier and usage ledger. */
export const aiCheckRetry = sqliteTable(
  'ai_check_retry',
  {
    logicalKey: text('logical_key').primaryKey(),
    input: text().notNull(),
    basis: text().notNull(),
    revision: text().notNull(),
    task: text().notNull(),
    checkKind: text('check_kind'),
    /** The language step. Null for Search. */
    recipe: text().$type<Recipe>(),
    viewer: text(),
    source: text(),
    address: text(),
    ownerProof: text('owner_proof', { mode: 'json' }).$type<
      ReadonlyArray<{
        materialRef: string;
        observedVersion: number;
        accessEpoch: number;
      }>
    >(),
    /** The connection this waits for, or `needsSetup` while it has none. */
    destination: text().notNull(),
    binding: text().notNull(),
    generation: integer().notNull(),
    jobId: integer('job_id').notNull(),
    jobKey: text('job_key').notNull(),
    trigger: integer().notNull(),
    callId: text('call_id'),
    attempt: text(),
    sentAt: integer('sent_at').notNull(),
    changedAt: integer('changed_at').notNull(),
    dueAt: integer('due_at'),
    batch: integer({ mode: 'boolean' }).default(false).notNull(),
    lengthRecheck: integer('length_recheck', { mode: 'boolean' })
      .notNull()
      .default(false),
    diagnostic: text(),
    phase: integer().notNull(),
    mode: text({ enum: ['initial', 'repair', 'next-day'] }).notNull(),
    state: text({
      enum: ['sending', 'inline', 'waiting', 'released', 'stopped'],
    }).notNull(),
    reason: text({
      enum: [
        'connection',
        'timeout',
        'interrupted',
        'service-stopped',
        'needs-setup',
        'storage',
        'rate-limited',
        'quota',
        'key',
        'settings',
        'rejected',
        'unreadable',
        'refusal',
        'input-too-long',
        'truncated',
        'attempts-used-up',
        'session',
        'send-unknown',
      ],
    }),
  },
  (t) => [
    index('ai_retry_due').on(t.destination, t.state, t.dueAt, t.jobId),
    index('ai_retry_batch')
      .on(t.destination)
      .where(sql`${t.batch} = 1`),
    index('ai_retry_active')
      .on(t.jobId)
      .where(sql`${t.state} = 'sending'`),
    index('ai_retry_status').on(t.state, t.changedAt, t.logicalKey),
    index('ai_retry_owner').on(t.viewer, t.source, t.address),
    index('ai_retry_revision').on(t.revision),
    index('ai_retry_length_recheck')
      .on(t.logicalKey)
      .where(sql`${t.lengthRecheck} = 1`),
  ],
);

export const aiTimeoutDiagnostics = sqliteTable(
  'ai_timeout_diagnostics',
  {
    id: text().primaryKey(),
    destination: text().notNull(),
    binding: text().notNull(),
    generation: integer().notNull(),
    revision: text().notNull(),
    operation: text({ enum: ['language', 'embedding'] }).notNull(),
    task: text().notNull(),
    dueAt: integer('due_at').notNull(),
    state: text({ enum: ['pending', 'admitted', 'completed'] }).notNull(),
    callId: text('call_id'),
    result: text({
      enum: [
        'usable',
        'inconclusive',
        'provider-unavailable',
        'interrupted',
        'retired',
      ],
    }),
  },
  (t) => [
    index('ai_timeout_binding').on(
      t.binding,
      t.operation,
      t.generation,
      t.state,
    ),
  ],
);
