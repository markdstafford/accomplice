import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  index,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const storageRelease = sqliteTable(
  'storage_release',
  {
    id: integer().primaryKey(),
    minimumWriterVersion: text('minimum_writer_version').notNull(),
  },
  (table) => [check('storage_release_singleton', sql`${table.id} = 1`)],
);

export const meta = sqliteTable(
  'meta',
  {
    id: integer().primaryKey(),
    databaseId: text('database_id').notNull().unique(),
    changeLogHead: integer('change_log_head').notNull().default(0),
    changeLogOldestRetained: integer('change_log_oldest_retained')
      .notNull()
      .default(1),
    changeLogLastCommittedAt: integer('change_log_last_committed_at')
      .notNull()
      .default(0),
    jobTriggerSeq: integer('job_trigger_seq').notNull().default(0),
    jobUnblockSeq: integer('job_unblock_seq').notNull().default(0),
  },
  (table) => [
    check('meta_singleton', sql`${table.id} = 1`),
    check(
      'meta_log_head',
      sql`typeof(${table.changeLogHead}) = 'integer' AND ${table.changeLogHead} >= 0`,
    ),
    check(
      'meta_log_oldest',
      sql`typeof(${table.changeLogOldestRetained}) = 'integer' AND ${table.changeLogOldestRetained} >= 1`,
    ),
    check(
      'meta_log_timestamp',
      sql`typeof(${table.changeLogLastCommittedAt}) = 'integer' AND ${table.changeLogLastCommittedAt} >= 0`,
    ),
    check(
      'meta_job_trigger',
      sql`typeof(${table.jobTriggerSeq}) = 'integer' AND ${table.jobTriggerSeq} >= 0`,
    ),
    check(
      'meta_job_unblock',
      sql`typeof(${table.jobUnblockSeq}) = 'integer' AND ${table.jobUnblockSeq} >= 0`,
    ),
  ],
);

export const configRecords = sqliteTable(
  'config_records',
  {
    namespace: text().notNull(),
    key: text().notNull(),
    valueJson: text('value_json').notNull(),
    revision: integer().notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.namespace, table.key] }),
    check('config_valid_json', sql`json_valid(${table.valueJson})`),
    check('config_positive_revision', sql`${table.revision} >= 1`),
  ],
);

export const viewReadFence = sqliteTable(
  'view_read_fence',
  {
    id: integer().primaryKey(),
    revision: integer().notNull(),
  },
  (table) => [
    check('view_read_singleton', sql`${table.id} = 1`),
    check(
      'view_read_monotonic',
      sql`typeof(${table.revision}) = 'integer' AND ${table.revision} >= 0`,
    ),
  ],
);

export const changeLogRows = sqliteTable(
  'change_log',
  {
    position: integer().primaryKey(),
    committedAt: integer('committed_at').notNull(),
    kind: text().notNull(),
    subjectKind: text('subject_kind').notNull(),
    subjectId: text('subject_id').notNull(),
    viewHints: text('view_hints', { mode: 'json' }).$type<string[]>(),
    withdrawal: integer({ mode: 'boolean' }).notNull(),
    requiresResnapshot: integer('requires_resnapshot', {
      mode: 'boolean',
    }).notNull(),
    data: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    index('change_log_resnapshot_position').on(
      t.requiresResnapshot,
      t.position,
    ),
    check('change_log_positive_position', sql`${t.position} > 0`),
    check('change_log_withdrawal_bool', sql`${t.withdrawal} IN (0, 1)`),
    check('change_log_resnapshot_bool', sql`${t.requiresResnapshot} IN (0, 1)`),
    check('change_log_data_object', sql`json_type(${t.data}) = 'object'`),
    check(
      'change_log_view_hints_array',
      sql`${t.viewHints} IS NULL OR json_type(${t.viewHints}) = 'array'`,
    ),
  ],
);

export const browseInputRevisionRow = sqliteTable(
  'browse_input_revision',
  {
    id: integer().primaryKey(),
    revision: integer().notNull(),
  },
  (t) => [
    check('browse_input_singleton', sql`${t.id} = 1`),
    check(
      'browse_input_monotonic',
      sql`typeof(${t.revision}) = 'integer' AND ${t.revision} >= 0`,
    ),
  ],
);

export const browseInputChanges = sqliteTable(
  'browse_input_changes',
  {
    slot: integer().primaryKey(),
    sequence: integer().notNull(),
    kind: text().notNull(),
    key: text().notNull(),
  },
  (t) => [
    uniqueIndex('browse_input_sequence').on(t.sequence),
    check(
      'browse_input_slot',
      sql`${t.sequence} > 0 AND ${t.slot} = ${t.sequence} % 8192`,
    ),
  ],
);
