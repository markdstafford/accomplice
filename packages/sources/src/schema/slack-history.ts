import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { sources } from './sources.js';
type ReadMethod =
  | 'team.profile.get'
  | 'users.profile.get'
  | 'users.conversations'
  | 'users.list'
  | 'search.messages'
  | 'bots.info'
  | 'conversations.history'
  | 'conversations.replies';

const runPhase = ['discovery', 'history', 'threads', 'done'] as const;
export const slackHistoryRuns = sqliteTable('slack_history_run', {
  id: text().primaryKey().notNull(),
  sourceId: text('source_id')
    .notNull()
    .unique()
    .references(() => sources.id),
  from: integer('from_ms').notNull(),
  to: integer('to_ms').notNull(),
  depth: integer().notNull(),
  phase: text({ enum: runPhase }).notNull(),
  admission: text({ enum: ['active', 'paused', 'cancelled'] })
    .notNull()
    .default('active'),
  admissionRevision: integer('admission_revision').notNull().default(0),
  accessBlocked: integer('access_blocked', { mode: 'boolean' })
    .notNull()
    .default(false),
  window: integer('window_ms').notNull(),
  windowTo: integer('window_to_ms').notNull(),
  discoveryComplete: integer('discovery_complete', {
    mode: 'boolean',
  }).notNull(),
});
export const slackHistoryPlaces = sqliteTable(
  'slack_history_place',
  {
    runId: text('run_id')
      .notNull()
      .references(() => slackHistoryRuns.id),
    place: text('place_id').notNull(),
    oldest: integer('oldest_ms').notNull(),
    contiguous: integer({ mode: 'boolean' }).notNull().default(true),
    state: text({ enum: ['pending', 'covered', 'limited'] })
      .notNull()
      .default('pending'),
  },
  (t) => [primaryKey({ columns: [t.runId, t.place] })],
);
export const slackHistoryPages = sqliteTable(
  'slack_history_page',
  {
    id: text().primaryKey().notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => slackHistoryRuns.id),
    phase: text({
      enum: ['discovery', 'history', 'thread', 'directory', 'bot'],
    }).notNull(),
    place: text('place_id').notNull().default(''),
    window: integer('window_ms').notNull().default(0),
    // For a thread the unique traversal has window=0 and the barrier lives in ownerWindow.
    root: text('thread_root').notNull().default(''),
    ownerWindow: integer('owner_window_ms').notNull().default(0),
    cursor: text().notNull().default(''),
    generation: integer().notNull().default(0),
    resets: integer().notNull().default(0),
    jobId: integer('job_id'),
    createdAt: integer('created_at_ms').notNull(),
    state: text({ enum: ['pending', 'covered', 'limited', 'cancelled'] })
      .notNull()
      .default('pending'),
    rootSeen: integer('root_seen', { mode: 'boolean' })
      .notNull()
      .default(false),
    limited: integer({ mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    unique().on(t.runId, t.phase, t.place, t.window, t.root),
    index('slack_history_page_pending')
      .on(t.runId, t.phase, t.ownerWindow, t.jobId)
      .where(sql`${t.state} = 'pending'`),
  ],
);
/** One privately fetched message page per run. A staged response neither
 * updates history coverage nor exposes source records. */
export const slackHistoryStagedPages = sqliteTable(
  'slack_history_staged_page',
  {
    runId: text('run_id')
      .primaryKey()
      .notNull()
      .references(() => slackHistoryRuns.id),
    pageId: text('page_id')
      .notNull()
      .references(() => slackHistoryPages.id),
    generation: integer().notNull(),
    cursor: text().notNull(),
    admissionRevision: integer('admission_revision').notNull(),
    binding: text().notNull(),
    accessEpoch: integer('access_epoch'),
    observation: integer().notNull(),
    response: text({ mode: 'json' }).$type<object>().notNull(),
    fetchedAt: integer('fetched_at').notNull(),
  },
);

export const slackCursorHistory = sqliteTable(
  'slack_history_cursor',
  {
    pageId: text('page_id')
      .notNull()
      .references(() => slackHistoryPages.id),
    generation: integer().notNull(),
    digest: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.generation, t.digest] })],
);
export const slackHistoryLimits = sqliteTable(
  'slack_history_limit',
  {
    pageId: text('page_id')
      .primaryKey()
      .notNull()
      .references(() => slackHistoryPages.id),
    runId: text('run_id')
      .notNull()
      .references(() => slackHistoryRuns.id),
    place: text('place_id'),
    root: text('thread_root'),
    from: integer('from_ms').notNull(),
    to: integer('to_ms').notNull(),
    reason: text({ enum: ['source-restriction', 'import-failed'] }).notNull(),
  },
  (t) => [index('slack_history_limit_period').on(t.runId, t.from, t.to)],
);
export const slackMethodDelays = sqliteTable(
  'slack_method_delay',
  {
    workspace: text().notNull(),
    app: text().notNull(),
    method: text().$type<ReadMethod>().notNull(),
    retryAt: integer('retry_at_ms').notNull(),
    failures: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.app, t.method] })],
);
export const slackObservations = sqliteTable('slack_observation', {
  sourceId: text('source_id')
    .primaryKey()
    .notNull()
    .references(() => sources.id),
  sequence: integer().notNull(),
});
