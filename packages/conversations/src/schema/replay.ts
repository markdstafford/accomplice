import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  sqliteView,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { Proof } from '../visibility/facts.js';
import {
  conversationAddressMembers,
  conversationAddresses,
  conversationProjectedMembers,
  conversationProjectedRows,
} from './conversations.js';

export const conversationReplayAuthority = sqliteTable(
  'conversation_replay_authority',
  {
    sourceId: text('source_id').primaryKey().notNull(),
    revision: integer().notNull(),
  },
);

export const conversationViewerHead = sqliteTable('conversation_viewer_head', {
  viewer: text().primaryKey().notNull(),
  sourceId: text('source_id').notNull(),
  authority: integer().notNull(),
  serving: integer().notNull(),
  origin: integer().notNull(),
  retainsLegacy: integer('retains_legacy', { mode: 'boolean' }).notNull(),
  position: integer().notNull(),
  actionPosition: integer('action_position').notNull(),
  actionCredits: integer('action_credits').default(0).notNull(),
  activeBuild: integer('active_build'),
});

/** Accepted message page still owed to the action frontier. */
export const conversationHistoryPageDebt = sqliteTable(
  'conversation_history_page_debt',
  {
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    pageId: text('page_id').notNull(),
    through: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.sourceId] })],
);

export const replayPhases = [
  'scan',
  'historical-prefix',
  'reduce',
  'retire',
  'stage',
  'ready',
  'abandon',
  'published',
] as const;
export const conversationReplayBuild = sqliteTable(
  'conversation_replay_build',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    authority: integer().notNull(),
    base: integer().notNull(),
    basePosition: integer('base_position').notNull(),
    cold: integer({ mode: 'boolean' }).notNull(),
    target: integer().notNull(),
    phase: text({ enum: replayPhases }).notNull(),
    completed: integer().notNull(),
    operation: integer(),
    historicalCutoff: integer('historical_cutoff'),
    substep: text().notNull(),
    after: text().notNull(),
    revision: integer().notNull(),
  },
  (t) => [index('conversation_replay_build_phase').on(t.phase, t.id)],
);

/** Private reducer state, never consulted by serving or action views. */
export const conversationReplayWorkspace = sqliteTable(
  'conversation_replay_workspace',
  {
    viewer: text().notNull(),
    build: integer().notNull(),
    lane: integer().notNull(),
    key: text().notNull(),
    start: integer('from_sequence').notNull(),
    end: integer('until_sequence'),
    value: text({ mode: 'json' }).$type<object>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.build, t.lane, t.key, t.start] }),
    uniqueIndex('conversation_replay_workspace_open')
      .on(t.build, t.lane, t.key)
      .where(sql`${t.end} IS NULL`),
    index('conversation_replay_workspace_cleanup').on(t.viewer, t.build),
  ],
);

const interval = () => ({
  viewer: text().notNull(),
  start: integer('from_generation').notNull(),
  end: integer('until_generation'),
  removed: integer({ mode: 'boolean' }).default(false).notNull(),
});

export const conversationVersionedRows = sqliteTable(
  'conversation_versioned_rows',
  {
    ...interval(),
    address: text().notNull(),
    born: integer().notNull(),
    explanations: text({ mode: 'json' }).$type<Proof>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.address, t.start] }),
    uniqueIndex('conversation_versioned_row_open')
      .on(t.viewer, t.address)
      .where(sql`${t.end} IS NULL`),
    index('conversation_versioned_row_end').on(t.viewer, t.end, t.address),
    index('conversation_versioned_row_start').on(t.viewer, t.start, t.address),
  ],
);

export const conversationVersionedMembers = sqliteTable(
  'conversation_versioned_members',
  {
    ...interval(),
    messageId: text('message_id').notNull(),
    address: text().notNull(),
    ordinal: integer().notNull(),
    mergeOrigin: text('merge_origin'),
    sourceId: text('source_id').notNull(),
    placeId: text('place_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.messageId, t.start] }),
    uniqueIndex('conversation_versioned_member_open')
      .on(t.viewer, t.messageId)
      .where(sql`${t.end} IS NULL`),
    index('conversation_versioned_member_address').on(
      t.viewer,
      t.address,
      t.ordinal,
      t.start,
    ),
    index('conversation_versioned_member_place').on(
      t.viewer,
      t.sourceId,
      t.placeId,
      t.messageId,
      t.start,
    ),
    index('conversation_versioned_member_end').on(t.viewer, t.end, t.messageId),
    index('conversation_versioned_member_start').on(
      t.viewer,
      t.start,
      t.messageId,
    ),
  ],
);

// Individually addressable facts, vertices, anchors and proof witnesses.
export const conversationVersionedFacts = sqliteTable(
  'conversation_versioned_facts',
  {
    ...interval(),
    kind: text().notNull(),
    key: text().notNull(),
    place: text(),
    proof: text(),
    value: text({ mode: 'json' }).$type<unknown>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.kind, t.key, t.start] }),
    uniqueIndex('conversation_versioned_fact_open')
      .on(t.viewer, t.kind, t.key)
      .where(sql`${t.end} IS NULL`),
    index('conversation_versioned_fact_place').on(
      t.viewer,
      t.place,
      t.kind,
      t.key,
      t.start,
    ),
    index('conversation_versioned_fact_proof').on(
      t.viewer,
      t.proof,
      t.kind,
      t.key,
      t.start,
    ),
    index('conversation_versioned_fact_end').on(t.viewer, t.end, t.kind, t.key),
    index('conversation_versioned_fact_start').on(
      t.viewer,
      t.start,
      t.kind,
      t.key,
    ),
  ],
);

export const conversationVersionedRetirements = sqliteTable(
  'conversation_versioned_retirements',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    sequence: integer().notNull(),
    generation: integer().notNull(),
    messageId: text('message_id').notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.viewer, t.address, t.sequence, t.generation, t.messageId],
    }),
    index('conversation_versioned_retirement_generation').on(
      t.viewer,
      t.generation,
      t.address,
      t.sequence,
      t.messageId,
    ),
  ],
);

export const conversationReplayTransitions = sqliteTable(
  'conversation_replay_transitions',
  {
    viewer: text().notNull(),
    generation: integer().notNull(),
    consumer: text().notNull(),
    address: text().notNull(),
    sequence: integer().notNull(),
    key: text().notNull(),
    kind: text({
      enum: ['placement', 'transfer', 'retirement', 'growth', 'model'],
    }).notNull(),
    // Identifier-only input; never a copy of a rendered row or prompt.
    members: text({ mode: 'json' }).$type<string[]>().notNull(),
    fingerprint: text(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.viewer,
        t.generation,
        t.consumer,
        t.address,
        t.sequence,
        t.key,
      ],
    }),
    index('conversation_replay_transition_order').on(
      t.viewer,
      t.consumer,
      t.generation,
      t.sequence,
      t.key,
      t.address,
    ),
  ],
);

const legacyRows = conversationProjectedRows;
const legacyMembers = conversationProjectedMembers;
const rows = conversationVersionedRows;
const members = conversationVersionedMembers;
const head = conversationViewerHead;

// The installed #86 rows remain in place as generation zero. A natural key
// gets a positive interval only when changed. A tombstone shadows the zero
// entry like a replacement. Readers resolve intervals, not parent chains.
export const conversationServingRows = sqliteView('conversation_serving_rows', {
  viewer: text().notNull(),
  address: text().notNull(),
  born: integer().notNull(),
  explanations: text({ mode: 'json' }).$type<Proof>().notNull(),
}).as(sql`
  SELECT l.viewer, l.address, l.born, l.explanations
  FROM ${legacyRows} l LEFT JOIN ${head} h ON h.viewer = l.viewer
  WHERE coalesce(h.retains_legacy, 1) = 1 AND NOT EXISTS (
    SELECT 1 FROM ${rows} v WHERE v.viewer = l.viewer AND v.address = l.address
      AND v.from_generation <= h.serving
      AND (v.until_generation IS NULL OR v.until_generation > h.serving)
  )
  UNION ALL
  SELECT v.viewer, v.address, v.born, v.explanations
  FROM ${rows} v JOIN ${head} h ON h.viewer = v.viewer
  WHERE v.from_generation BETWEEN h.origin AND h.serving AND v.removed = 0
    AND (v.until_generation IS NULL OR v.until_generation > h.serving)
`);

export const conversationServingMembers = sqliteView(
  'conversation_serving_members',
  {
    viewer: text().notNull(),
    messageId: text('message_id').notNull(),
    address: text().notNull(),
    ordinal: integer().notNull(),
    mergeOrigin: text('merge_origin'),
  },
).as(sql`
  SELECT l.viewer, l.message_id, l.address, l.ordinal, l.merge_origin
  FROM ${legacyMembers} l LEFT JOIN ${head} h ON h.viewer = l.viewer
  WHERE coalesce(h.retains_legacy, 1) = 1 AND NOT EXISTS (
    SELECT 1 FROM ${members} v WHERE v.viewer = l.viewer AND v.message_id = l.message_id
      AND v.from_generation <= h.serving
      AND (v.until_generation IS NULL OR v.until_generation > h.serving)
  )
  UNION ALL
  SELECT v.viewer, v.message_id, v.address, v.ordinal, v.merge_origin
  FROM ${members} v JOIN ${head} h ON h.viewer = v.viewer
  WHERE v.from_generation BETWEEN h.origin AND h.serving AND v.removed = 0
    AND (v.until_generation IS NULL OR v.until_generation > h.serving)
`);

const retirements = conversationVersionedRetirements;

// An old saved address continues to resolve after a rebuild. Retain its
// immutable cohorts, including cohorts from earlier promoted generations.
// Discarded builds are cleaned before a later generation can be published.
export const conversationServingRetirements = sqliteView(
  'conversation_serving_retirements',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    retired: integer().notNull(),
  },
).as(sql`
  SELECT l.viewer, l.address, max(l.retired, coalesce((
    SELECT v.sequence FROM ${retirements} v JOIN ${head} h ON h.viewer = v.viewer
    WHERE v.viewer = l.viewer AND v.address = l.address AND v.generation <= h.serving
    ORDER BY v.sequence DESC, v.generation DESC LIMIT 1
  ), l.retired)) AS retired
  FROM ${conversationAddresses} l
  UNION ALL
  SELECT v.viewer, v.address, max(v.sequence) AS retired
  FROM ${retirements} v JOIN ${head} h ON h.viewer = v.viewer AND v.generation <= h.serving
  WHERE NOT EXISTS (
    SELECT 1 FROM ${conversationAddresses} l WHERE l.viewer = v.viewer AND l.address = v.address
  )
  GROUP BY v.viewer, v.address
`);

export const conversationServingRetiredMembers = sqliteView(
  'conversation_serving_retired_members',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    position: integer().notNull(),
    messageId: text('message_id').notNull(),
  },
).as(sql`
  SELECT l.viewer, l.address, l.position, l.message_id
  FROM ${conversationAddressMembers} l
  WHERE NOT EXISTS (
    SELECT 1 FROM ${retirements} v JOIN ${head} h ON h.viewer = v.viewer
    WHERE v.viewer = l.viewer AND v.address = l.address AND v.sequence = l.position
      AND v.generation <= h.serving
  )
  UNION ALL
  SELECT v.viewer, v.address, v.sequence AS position, v.message_id
  FROM ${retirements} v JOIN ${head} h ON h.viewer = v.viewer
  WHERE v.generation = (
    SELECT w.generation FROM ${retirements} w
    WHERE w.viewer = v.viewer AND w.address = v.address AND w.sequence = v.sequence
      AND w.generation <= h.serving
    ORDER BY w.generation DESC LIMIT 1
  )
`);
