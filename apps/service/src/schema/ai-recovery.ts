import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const deadAuditReasons = [
  'superseded',
  'projection-recovery',
  'slack-checkpoint-owner',
  'unknown-type',
  'invalid-payload',
  'unproven-replay',
  'unproven-model-billing',
] as const;

export const aiDeadAudit = sqliteTable('ai_dead_audit', {
  version: integer().primaryKey(),
  through: integer().notNull(),
  cursor: integer().notNull().default(0),
  population: integer().notNull().default(0),
  complete: integer({ mode: 'boolean' }).notNull().default(false),
  legacyCursor: integer('legacy_cursor').notNull().default(0),
});
export const aiDeadDispositions = sqliteTable(
  'ai_dead_dispositions',
  {
    jobId: integer('job_id').primaryKey(),
    type: text().notNull(),
    outcome: text({
      enum: [
        'no-replacement',
        'domain-recovery',
        'review-needed',
        'budget-held',
      ],
    }).notNull(),
    reason: text({ enum: deadAuditReasons }).notNull(),
  },
  () => [
    check(
      'ai_dead_dispositions_outcome',
      sql`outcome IN ('no-replacement', 'domain-recovery', 'review-needed', 'budget-held')`,
    ),
  ],
);
