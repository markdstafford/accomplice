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
import { sources } from './sources.js';

const sourceId = () =>
  text('source_id')
    .notNull()
    .references(() => sources.id, { onDelete: 'cascade' });
const number = (name: string) => integer(name).notNull().default(0);
const flag = (name: string) =>
  integer(name, { mode: 'boolean' }).notNull().default(false);
export const slackEventReceipts = sqliteTable(
  'slack_event_receipt',
  {
    sourceId: sourceId(),
    eventId: text('event_id').notNull(),
    committedAt: integer('committed_at_ms').notNull(),
    expiresAt: integer('expires_at_ms').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.eventId] }),
    index('slack_receipt_expiry').on(t.expiresAt),
    check('slack_receipt_interval', sql`${t.committedAt} <= ${t.expiresAt}`),
  ],
);
export const slackLiveState = sqliteTable('slack_live_state', {
  sourceId: sourceId().primaryKey(),
  binding: text().notNull(),
  lastAcceptedAt: integer('last_accepted_at_ms'),
  connectionGeneration: number('connection_generation'),
  accessGeneration: number('access_generation'),
  membershipFence: number('membership_fence'),
  held: flag('held'),
  stopped: flag('stopped'),
  opening: integer('opening_ms'),
  confirmed: integer('confirmed_ms'),
  confirmedMono: integer('confirmed_monotonic_ms'),
  gapStart: integer('gap_start_ms'),
  accessJob: integer('access_job'),
  gapRunId: text('gap_run_id').references(() => slackCatchUpRuns.id),
});
export const slackCatchUpRuns = sqliteTable(
  'slack_catch_up_run',
  {
    id: text().primaryKey().notNull(),
    sourceId: sourceId(),
    kind: text({
      enum: [
        'gap',
        'initial-thread-discovery',
        'setup-bridge',
        'added-place',
        'live-thread',
      ],
    }).notNull(),
    reason: text().notNull(),
    from: integer('from_ms').notNull(),
    to: integer('to_ms').notNull(),
    scanFrom: integer('scan_from_ms').notNull(),
    scanTo: integer('scan_to_ms').notNull(),
    overlap: integer('overlap_ms').notNull(),
    lookback: integer('lookback_ms').notNull(),
    generation: integer().notNull(),
    state: text({
      enum: ['waiting', 'active', 'complete', 'obsolete'],
    }).notNull(),
    limited: flag('limited'),
  },
  (t) => [
    index('slack_catch_up_open').on(t.sourceId, t.state, t.kind),
    check(
      'slack_catch_up_bounds',
      sql`0 <= ${t.scanFrom} AND ${t.scanFrom} <= ${t.from} AND ${t.from} <= ${t.to} AND ${t.to} <= ${t.scanTo}`,
    ),
  ],
);
export const slackPendingEvents = sqliteTable(
  'slack_live_pending_event',
  {
    sourceId: sourceId(),
    eventId: text('event_id').notNull(),
    binding: text().notNull(),
    place: text().notNull(),
    payload: text({ mode: 'json' }).$type<unknown>().notNull(),
    size: integer().notNull(),
    receivedAt: integer('received_at_ms').notNull(),
    gapRunId: text('gap_run_id').references(() => slackCatchUpRuns.id),
    sequence: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.eventId] }),
    index('slack_pending_places').on(t.sourceId, t.place),
  ],
);
export const slackCatchUpSteps = sqliteTable(
  'slack_catch_up_step',
  {
    id: text().primaryKey().notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => slackCatchUpRuns.id, { onDelete: 'cascade' }),
    kind: text({
      enum: ['history', 'replies', 'search', 'seed', 'finish'],
    }).notNull(),
    place: text().notNull().default(''),
    root: text().notNull().default(''),
    cursor: text().notNull().default(''),
    generation: number('generation'),
    resets: number('resets'),
    retryCount: number('retry_count'),
    retryAtMs: number('retry_at_ms'),
    jobId: integer('job_id'),
    state: text({ enum: ['pending', 'complete', 'limited'] })
      .notNull()
      .default('pending'),
    admitted: integer(),
    accessEpoch: integer('place_access_epoch'),
    absenceCursor: text('absence_cursor'),
    limited: flag('limited'),
  },
  (t) => [
    unique('slack_catch_up_obligation').on(t.runId, t.kind, t.place, t.root),
    index('slack_catch_up_pending').on(t.runId, t.state),
  ],
);
export const slackScanEvidence = sqliteTable(
  'slack_scan_evidence',
  {
    stepId: text('step_id')
      .notNull()
      .references(() => slackCatchUpSteps.id, { onDelete: 'cascade' }),
    generation: integer().notNull(),
    nativeId: text('native_id').notNull(),
    version: integer(),
    observation: integer(),
    seen: flag('seen'),
  },
  (t) => [primaryKey({ columns: [t.stepId, t.generation, t.nativeId] })],
);
export const slackAccessScans = sqliteTable('slack_access_scan', {
  sourceId: sourceId().primaryKey(),
  fence: integer().notNull(),
  generation: integer().notNull(),
  cursor: text().notNull().default(''),
  processed: text().notNull().default(''),
  admission: integer().notNull(),
  startedAt: integer('started_at_ms').notNull(),
  retryCount: number('retry_count'),
  retryAtMs: number('retry_at_ms'),
  phase: text({ enum: ['list', 'reconcile', 'drain'] })
    .notNull()
    .default('list'),
});
export const slackAccessEvidence = sqliteTable(
  'slack_access_evidence',
  {
    sourceId: sourceId(),
    nativeId: text('native_id').notNull(),
    data: text({ mode: 'json' }).$type<unknown>(),
    sequence: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.nativeId] })],
);
export const slackPlaceOrder = sqliteTable(
  'slack_place_order',
  {
    sourceId: sourceId(),
    place: text().notNull(),
    membership: text(),
    checkedAt: integer('checked_at_ms'),
    sequence: number('sequence'),
    denied: flag('denied'),
    initialExcluded: flag('initial_excluded'),
    deleted: flag('deleted'),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.place] })],
);
export const slackCoverageLimits = sqliteTable(
  'slack_coverage_limit',
  {
    sourceId: sourceId(),
    kind: text().notNull(),
    from: integer('from_ms').notNull(),
    to: integer('to_ms').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.kind, t.from] }),
    check(
      'slack_coverage_interval',
      sql`0 <= ${t.from} AND ${t.from} <= ${t.to}`,
    ),
  ],
);

export const slackAccessCursors = sqliteTable(
  'slack_access_cursor',
  {
    sourceId: sourceId(),
    digest: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.digest] })],
);
