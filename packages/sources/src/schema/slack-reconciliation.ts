import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import type { SlackReconciliationStatus } from '@accomplice/contract';
import { sources } from './sources.js';

const sourceId = () =>
  text('source_id')
    .notNull()
    .references(() => sources.id, { onDelete: 'cascade' });
const n = (name: string) => integer(name).notNull().default(0);
const flag = (name: string) =>
  integer(name, { mode: 'boolean' }).notNull().default(false);

export const slackReconciliation = sqliteTable('slack_reconciliation', {
  sourceId: sourceId().primaryKey(),
  binding: text().notNull(),
  started: integer('started_ms').notNull(),
  recovered: n('recovered'),
  hourly: integer('hourly_ms').notNull(),
  daily: integer('daily_ms'),
  target: integer('target_ms'),
  frozen: flag('frozen'),
  successor: integer('successor_ms'),
  recentId: n('recent_id'),
  lastTarget: integer('last_target_ms'),
  seedAfter: text('seed_after'),
  recentChecked: text('recent_checked', { mode: 'json' }).$type<
    SlackReconciliationStatus['recent']['checked']
  >(),
  recentPartial: flag('recent_partial'),
  discoveryTurn: n('discovery_turn'),
  discoveryFloor: n('discovery_floor'),
  historyFloor: n('history_floor'),
  repliesFloor: n('replies_floor'),
  deepFloor: n('deep_floor'),
  historyTurn: n('history_turn'),
  placeTurn: n('place_turn'),
  preferredAfter: text('preferred_after').notNull().default(''),
  ordinaryAfter: text('ordinary_after').notNull().default(''),
  deepAfter: text('deep_after').notNull().default(''),
  repliesAfter: text('replies_after').notNull().default(''),
  deepId: n('deep_id'),
  deepTarget: integer('deep_target_ms'),
  deepAdmitted: integer('deep_admitted_ms'),
  deepSuccessor: integer('deep_successor_ms'),
  deepSeedAfter: text('deep_seed_after'),
  deepChecked: text('deep_checked', { mode: 'json' }).$type<
    SlackReconciliationStatus['older']
  >(),
});

export const slackReconciliationPlaces = sqliteTable(
  'slack_reconciliation_place',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => slackReconciliation.sourceId, { onDelete: 'cascade' }),
    place: text().notNull(),
    epoch: integer().notNull(),
    floor: integer('floor_ms').notNull(),
    frontier: integer('frontier_ms').notNull(),
    start: integer('start_ms').notNull(),
    through: integer('through_ms').notNull(),
    next: integer('next_ms'),
    recentId: n('recent_id'),
    deepId: n('deep_id'),
    preferred: flag('preferred'),
    retryTurn: flag('retry_turn'),
    bucket: integer('bucket_ms'),
    root: text(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.place] }),
    index('slack_reconciliation_place_ready').on(
      t.sourceId,
      t.preferred,
      t.place,
      t.next,
    ),
  ],
);

export const slackReconciliationUnits = sqliteTable(
  'slack_reconciliation_unit',
  {
    id: text().primaryKey().notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => slackReconciliation.sourceId, { onDelete: 'cascade' }),
    lane: text({ enum: ['discovery', 'recent', 'edits', 'replies'] }).notNull(),
    place: text().notNull().default(''),
    root: text().notNull().default(''),
    from: n('from_ms'),
    to: n('to_ms'),
    inclusive: flag('inclusive'),
    cycle: n('cycle'),
    epoch: n('epoch'),
    access: integer('access_generation'),
    membership: integer('membership_fence'),
    cursor: text().notNull().default(''),
    generation: n('generation'),
    resets: n('resets'),
    failures: n('failures'),
    attempts: n('attempts'),
    sliceAttempts: n('slice_attempts'),
    deadline: n('deadline_ms'),
    observed: integer('observed_ms'),
    due: n('due_ms'),
    state: text({ enum: ['pending', 'checked', 'limited', 'sampled-limit'] })
      .notNull()
      .default('pending'),
    reason: text({
      enum: [
        'access',
        'provider-limit',
        'pagination',
        'retry',
        'sample-budget',
        'shared-history',
      ],
    }),
    limited: flag('limited'),
    rootSeen: flag('root_seen'),
    owner: text(),
  },
  (t) => [
    unique().on(
      t.sourceId,
      t.lane,
      t.place,
      t.root,
      t.from,
      t.to,
      t.epoch,
      t.cycle,
    ),
    index('slack_reconciliation_unit_ready').on(
      t.sourceId,
      t.lane,
      t.state,
      t.due,
      t.place,
    ),
    index('slack_reconciliation_unit_proof').on(
      t.sourceId,
      t.place,
      t.epoch,
      t.from,
      t.to,
    ),
  ],
);

export const slackReconciliationCursors = sqliteTable(
  'slack_reconciliation_cursor',
  {
    unit: text()
      .notNull()
      .references(() => slackReconciliationUnits.id, { onDelete: 'cascade' }),
    generation: integer().notNull(),
    digest: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.unit, t.generation, t.digest] })],
);
