import type { MaterialEvidence } from '@accomplice/properties';
import { sql } from 'drizzle-orm';
import { sourceMessages } from '@accomplice/sources';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import type { Neighborhood, UnitKind } from '../units/partition.js';
import type {
  Delta,
  Proof,
  ProofMaterial,
  ReplayBasis,
} from '../visibility/facts.js';
import type {
  DeltaCursor,
  DeltaPartValue,
} from '../visibility/operation-parts.js';

export const conversationHistory = sqliteTable('conversation_history', {
  sequence: integer().primaryKey({ autoIncrement: true }),
  id: text().notNull().unique(),
  time: integer().notNull(),
  logPosition: integer('log_position').notNull().unique(),
  kind: text()
    .$type<'placement' | 'merge' | 'split' | 'link' | 'visibility'>()
    .notNull(),
  reason: text().notNull(),
  affected: text({ mode: 'json' }).$type<string[]>().notNull(),
  support: text({ mode: 'json' }).$type<MaterialEvidence[]>().notNull(),
  judgment: text(),
  delta: text({ mode: 'json' }).$type<Delta>().notNull(),
});

export const conversationOperationParts = sqliteTable(
  'conversation_operation_parts',
  {
    sequence: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
    kind: text().notNull(),
    // Stable byte key in the immutable operation payload. The path names the
    // logical array element, edge/proof witness or cohort member it contains.
    offset: integer().notNull(),
    path: text({ mode: 'json' }).$type<(number | string)[]>().notNull(),
    value: text({ mode: 'json' }).$type<DeltaPartValue>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sequence, t.kind, t.offset] }),
    index('conversation_operation_part_order').on(t.sequence, t.offset),
  ],
);

export const conversationOperationConversion = sqliteTable(
  'conversation_operation_conversion',
  {
    key: integer().primaryKey(),
    completed: integer().notNull(),
    operation: integer(),
    cursor: text({ mode: 'json' }).$type<DeltaCursor>().notNull(),
  },
);

export const conversations = sqliteTable('conversations', {
  id: text().primaryKey().notNull(),
  created: integer().notNull(),
  creation: integer()
    .notNull()
    .references(() => conversationHistory.sequence),
  creationOrder: integer('creation_order').notNull().unique(),
  retired: integer().references(() => conversationHistory.sequence),
  mergedInto: text('merged_into'),
  splitFrom: text('split_from'),
});

export const conversationUnits = sqliteTable(
  'conversation_units',
  {
    id: text().primaryKey().notNull(),
    sourceId: text('source_id').notNull(),
    placeId: text('place_id').notNull(),
    kind: text().$type<UnitKind>().notNull(),
    key: text('structural_key').notNull(),
    start: text().notNull(),
    end: text().notNull(),
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
  },
  (t) => [
    unique().on(t.sourceId, t.placeId, t.kind, t.key),
    index('conversation_units_source_page').on(t.sourceId, t.id),
    index('conversation_units_place_page').on(t.sourceId, t.placeId, t.id),
    index('conversation_units_place_start').on(
      t.sourceId,
      t.placeId,
      t.kind,
      t.startMs,
    ),
    index('conversation_units_place_end').on(
      t.sourceId,
      t.placeId,
      t.kind,
      t.endMs,
    ),
  ],
);

export const conversationMembership = sqliteTable(
  'conversation_membership',
  {
    messageId: text('message_id')
      .primaryKey()
      .notNull()
      .references(() => sourceMessages.id),
    unitId: text('unit_id')
      .notNull()
      .references(() => conversationUnits.id),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    part: text(),
  },
  (t) => [
    index('conversation_membership_unit').on(t.unitId),
    index('conversation_membership_conversation').on(t.conversationId),
  ],
);

export const conversationHistoryMembers = sqliteTable(
  'conversation_history_members',
  {
    sequence: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
    messageId: text('message_id').notNull(),
    beforeUnit: text('before_unit'),
    afterUnit: text('after_unit').notNull(),
    beforeConversation: text('before_conversation'),
    afterConversation: text('after_conversation').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sequence, t.messageId] }),
    index('conversation_history_member').on(t.messageId, t.sequence),
    index('conversation_history_lineage_before').on(
      t.beforeConversation,
      t.sequence,
    ),
    index('conversation_history_lineage_after').on(
      t.afterConversation,
      t.sequence,
    ),
  ],
);

export const conversationMergeEdges = sqliteTable(
  'conversation_merge_edges',
  {
    id: text().primaryKey().notNull(),
    opened: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
    closed: integer().references(() => conversationHistory.sequence),
    left: text({ mode: 'json' }).$type<string[]>().notNull(),
    right: text({ mode: 'json' }).$type<string[]>().notNull(),
  },
  (t) => [
    index('conversation_open_edge')
      .on(t.id)
      .where(sql`${t.closed} IS NULL`),
  ],
);

export const conversationMergeEdgeAnchors = sqliteTable(
  'conversation_merge_edge_anchors',
  {
    edgeId: text('edge_id')
      .notNull()
      .references(() => conversationMergeEdges.id),
    messageId: text('message_id')
      .notNull()
      .references(() => sourceMessages.id),
  },
  (t) => [
    primaryKey({ columns: [t.edgeId, t.messageId] }),
    index('conversation_edge_anchor').on(t.messageId),
  ],
);

export const conversationMergeEdgeSupport = sqliteTable(
  'conversation_merge_edge_support',
  {
    edgeId: text('edge_id')
      .notNull()
      .references(() => conversationMergeEdges.id),
    bundle: integer().notNull(),
    ref: text().notNull(),
    evidence: text({ mode: 'json' }).$type<ProofMaterial>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.edgeId, t.bundle, t.ref] }),
    index('conversation_edge_support_ref').on(t.ref),
  ],
);

export const conversationLinks = sqliteTable(
  'conversation_links',
  {
    id: text().primaryKey().notNull(),
    kind: text().$type<'related' | 'mentioned_in'>().notNull(),
    from: text('from_message')
      .notNull()
      .references(() => sourceMessages.id),
    to: text('to_message')
      .notNull()
      .references(() => sourceMessages.id),
    opened: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
    closed: integer().references(() => conversationHistory.sequence),
    citation: text(),
  },
  (t) => [
    index('conversation_link_forward').on(t.from),
    index('conversation_link_reverse').on(t.to),
    unique().on(t.kind, t.from, t.to),
  ],
);

export const conversationLinkEvidence = sqliteTable(
  'conversation_link_evidence',
  {
    linkId: text('link_id')
      .notNull()
      .references(() => conversationLinks.id),
    bundle: integer().notNull(),
    ref: text().notNull(),
    exact: integer({ mode: 'boolean' }).notNull().default(false),
    evidence: text({ mode: 'json' }).$type<ProofMaterial>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.linkId, t.bundle, t.ref] }),
    index('conversation_link_support_ref').on(t.ref),
  ],
);

export const conversationNeighborhoods = sqliteTable(
  'conversation_neighborhoods',
  {
    sourceId: text('source_id').notNull(),
    placeId: text('place_id').notNull(),
    tuning: text({ mode: 'json' }).$type<Neighborhood>().notNull(),
    revision: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.placeId] })],
);

export const conversationMaintenance = sqliteTable('conversation_maintenance', {
  key: text().primaryKey().notNull(),
  revision: integer().notNull(),
  seedStarted: integer('seed_started').notNull(),
  seedFinished: integer('seed_finished'),
  cursorSource: text('cursor_source').notNull(),
  cursorPlace: text('cursor_place').notNull(),
  complete: integer({ mode: 'boolean' }).notNull(),
  seeded: integer({ mode: 'boolean' }).notNull(),
});

export const conversationReplay = sqliteTable('conversation_replay', {
  viewer: text().primaryKey().notNull(),
  position: integer().notNull(),
  basis: text({ mode: 'json' }).$type<ReplayBasis>(),
  rows: text({ mode: 'json' })
    .$type<
      {
        id: string;
        born: number;
        members: string[];
        mergeOrigins?: Record<string, string>;
      }[]
    >()
    .notNull(),
});

export const conversationAddresses = sqliteTable(
  'conversation_addresses',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    retired: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.address] })],
);

export const conversationAddressMembers = sqliteTable(
  'conversation_address_members',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    position: integer()
      .notNull()
      .references(() => conversationHistory.sequence),
    messageId: text('message_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.address, t.position, t.messageId] }),
  ],
);

export const conversationPropertyRows = sqliteTable(
  'conversation_property_rows',
  {
    itemId: text('item_id').primaryKey().notNull(),
    signature: text().notNull(),
    version: integer().notNull(),
    dirty: integer({ mode: 'boolean' }).notNull(),
  },
);

export const conversationPropertyInputs = sqliteTable(
  'conversation_property_inputs',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => conversationPropertyRows.itemId),
    dependency: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.dependency] }),
    index('conversation_property_dependency').on(t.dependency),
  ],
);

export const conversationProjectionGeneration = sqliteTable(
  'conversation_projection_generation',
  {
    viewer: text().primaryKey().notNull(),
    position: integer().notNull(),
    actionPosition: integer('action_position').notNull().default(0),
    permission: text().notNull(),
  },
);

// Latest known invalidation per reference. A wildcard covers pre-index
// history and operations whose dependency closure is not certified.
export const conversationScopeMarks = sqliteTable('conversation_scope_marks', {
  reference: text().primaryKey().notNull(),
  sequence: integer().notNull(),
});

export const conversationCutScope = sqliteTable(
  'conversation_cut_scope',
  {
    cut: text().notNull(),
    role: text({ enum: ['anchor', 'proof'] }).notNull(),
    reference: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cut, t.role, t.reference] }),
    index('conversation_cut_scope_anchor').on(t.role, t.reference, t.cut),
  ],
);

export const conversationLiveReplies = sqliteTable(
  'conversation_live_replies',
  {
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    messageId: text('message_id').notNull(),
    sequence: integer().notNull(),
    change: text({ enum: ['new', 'edited', 'access-changed'] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.sourceId, t.messageId] }),
    index('conversation_reply_order').on(t.sequence, t.messageId),
  ],
);

export const conversationRefreshCuts = sqliteTable(
  'conversation_refresh_cuts',
  {
    viewer: text().primaryKey().notNull(),
    sourceId: text('source_id').notNull(),
    target: integer(),
    queuedThrough: integer('queued_through').notNull(),
    closeAt: integer('close_at').notNull(),
    releaseModels: integer('release_models', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
);

export const conversationModelBacklog = sqliteTable(
  'conversation_model_backlog',
  {
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    address: text().notNull(),
    retired: integer({ mode: 'boolean' }).notNull(),
    reshaped: integer({ mode: 'boolean' }).notNull(),
    consumerAfter: text('consumer_after').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.sourceId, t.address] })],
);

export const conversationStructuralCheckpoint = sqliteTable(
  'conversation_structural_checkpoint',
  {
    viewer: text().notNull(),
    sourceId: text('source_id').notNull(),
    consumer: text().notNull(),
    through: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.sourceId, t.consumer] })],
);

export const conversationProjectedRows = sqliteTable(
  'conversation_projected_rows',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    born: integer().notNull(),
    explanations: text({ mode: 'json' }).$type<Proof>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.address] })],
);

export const conversationProjectedMembers = sqliteTable(
  'conversation_projected_members',
  {
    viewer: text().notNull(),
    messageId: text('message_id').notNull(),
    address: text().notNull(),
    ordinal: integer().notNull(),
    mergeOrigin: text('merge_origin'),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.messageId] }),
    index('conversation_projected_member_order').on(
      t.viewer,
      t.address,
      t.ordinal,
    ),
  ],
);
