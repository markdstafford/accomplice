import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import type { MissingReason } from '../fidelity/disposition.js';

export const lifecycleRows = sqliteTable(
  'lifecycle_rows',
  {
    address: text().primaryKey().notNull(),
    topology: integer().notNull(),
    statusEvent: text('status_event'),
    stateEvent: text('state_event'),
    // Retained migration column; no current writer reads the old timer.
    evidenceGate: text('evidence_gate', { mode: 'json' }).$type<unknown>(),
  },
  (t) => [check('lifecycle_topology_nonnegative', sql`${t.topology} >= 0`)],
);

export const missingOriginals = sqliteTable(
  'lifecycle_missing_originals',
  {
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    nativeId: text('native_id').notNull(),
    placeId: text('place_id').notNull(),
    key: text('job_key').notNull(),
    reason: text().$type<MissingReason>().notNull(),
    attempts: integer().notNull(),
    epoch: integer(),
    retryAt: integer('retry_at'),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.sourceId, t.nativeId] }),
    unique().on(t.key),
    index('lifecycle_missing_place').on(t.sourceId, t.placeId),
    index('lifecycle_missing_retry').on(t.retryAt),
    check('lifecycle_missing_attempts_nonnegative', sql`${t.attempts} >= 0`),
    check(
      'lifecycle_missing_reason',
      sql`${t.reason} IN ('deleted','not_visible','unknown')`,
    ),
  ],
);
