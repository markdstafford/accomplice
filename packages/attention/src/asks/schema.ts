import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import type { AskKind, AskHandledReason } from '@accomplice/contract';

export const attentionAsks = sqliteTable(
  'attention_asks',
  {
    viewerId: text('viewer_id').notNull(),
    askId: text('ask_id').notNull(),
    rowItemId: text('row_item_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    kind: text().$type<AskKind>().notNull(),
    asker: text().notNull(),
    since: integer().notNull(),
    firstArrival: integer('first_arrival').notNull(),
    text: text().notNull(),
    descriptionFormat: text('description_format').notNull().default('legacy'),
    descriptionRevision: integer('description_revision').notNull().default(0),
    introductionKind: text('introduction_kind')
      .$type<'message' | 'activity'>()
      .notNull(),
    introductionId: text('introduction_id').notNull(),
    status: text().$type<'outstanding' | 'handled'>().notNull(),
    rank: integer(),
    handlingOrdinal: integer('handling_ordinal'),
    rowRevision: integer('row_revision').notNull(),
    restored: integer({ mode: 'boolean' }).notNull(),
    mergeOrigin: integer('merge_origin', { mode: 'boolean' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.askId] }),
    index('attention_ask_row_status').on(t.viewerId, t.rowItemId, t.status),
    index('attention_ask_requester').on(t.viewerId, t.asker, t.rowItemId),
    index('attention_ask_introduction').on(t.viewerId, t.introductionId),
    check(
      'attention_ask_kind',
      sql`${t.kind} IN ('answer','decision','action')`,
    ),
    check(
      'attention_ask_record_kind',
      sql`${t.introductionKind} IN ('message','activity')`,
    ),
    check(
      'attention_ask_status_rank',
      sql`(${t.status} = 'outstanding' AND ${t.rank} >= 0 AND ${t.rank} IS NOT NULL AND ${t.handlingOrdinal} IS NULL) OR (${t.status} = 'handled' AND ${t.rank} IS NULL)`,
    ),
  ],
);

export const attentionAskTransitions = sqliteTable(
  'attention_ask_transitions',
  {
    viewerId: text('viewer_id').notNull(),
    askId: text('ask_id').notNull(),
    ordinal: integer().notNull(),
    kind: text()
      .$type<'introduced' | 'handled' | 'restored' | 'moved'>()
      .notNull(),
    at: integer().notNull(),
    handledReason: text('handled_reason').$type<AskHandledReason>(),
    operationRef: text('operation_ref'),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.askId, t.ordinal] }),
    foreignKey({
      columns: [t.viewerId, t.askId],
      foreignColumns: [attentionAsks.viewerId, attentionAsks.askId],
    }).onDelete('cascade'),
    check(
      'attention_ask_transition_kind',
      sql`(${t.kind} = 'handled' AND ${t.handledReason} IS NOT NULL AND ${t.handledReason} IN ('answered-by-user','answered-by-other','taken-on-by-other','moot')) OR (${t.kind} IN ('introduced','restored','moved') AND ${t.handledReason} IS NULL)`,
    ),
  ],
);

export const attentionAskSupport = sqliteTable(
  'attention_ask_support',
  {
    viewerId: text('viewer_id').notNull(),
    askId: text('ask_id').notNull(),
    ownerOrdinal: integer('owner_ordinal').notNull(),
    materialRef: text('material_ref').notNull(),
    role: text()
      .$type<'introducing' | 'supporting' | 'witness' | 'access'>()
      .notNull(),
    observedVersion: integer('observed_version').notNull(),
    accessEpoch: integer('access_epoch').notNull(),
    visibilityEpoch: integer('visibility_epoch'),
    semanticHash: text('semantic_hash'),
  },
  (t) => [
    primaryKey({
      columns: [t.viewerId, t.askId, t.ownerOrdinal, t.materialRef],
    }),
    foreignKey({
      columns: [t.viewerId, t.askId],
      foreignColumns: [attentionAsks.viewerId, attentionAsks.askId],
    }).onDelete('cascade'),
    index('attention_ask_reverse_support').on(t.viewerId, t.materialRef),
    index('attention_ask_material_owners').on(t.materialRef),
  ],
);

export const attentionAskRowState = sqliteTable(
  'attention_ask_row_state',
  {
    viewerId: text('viewer_id').notNull(),
    rowItemId: text('row_item_id').notNull(),
    address: text().notNull(),
    topology: integer().notNull().default(0),
    inputRevision: integer('input_revision').notNull().default(0),
    acceptedRevision: integer('accepted_revision').notNull().default(0),
    acceptedSequence: integer('accepted_sequence').notNull().default(0),
    generationFingerprint: text('generation_fingerprint'),
    replyGeneration: integer('reply_generation').notNull().default(0),
    pendingGeneration: integer('pending_generation'),
    triggerId: text('trigger_id'),
    triggerVersion: integer('trigger_version'),
    triggerPlaceRef: text('trigger_place_ref'),
    triggerJobId: integer('trigger_job_id'),
    handledIds: text('handled_ids', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.rowItemId] }),
    index('attention_ask_row_key').on(t.rowItemId),
    index('attention_ask_trigger').on(t.triggerId, t.viewerId),
    index('attention_ask_trigger_place').on(t.triggerPlaceRef),
    check(
      'attention_ask_reply_obligation',
      sql`(${t.pendingGeneration} IS NULL AND ${t.triggerId} IS NULL AND ${t.triggerVersion} IS NULL AND ${t.triggerPlaceRef} IS NULL AND ${t.triggerJobId} IS NULL) OR (${t.pendingGeneration} = ${t.replyGeneration} AND ${t.pendingGeneration} IS NOT NULL AND ${t.triggerId} IS NOT NULL AND ${t.triggerVersion} IS NOT NULL AND ${t.triggerPlaceRef} IS NOT NULL AND ${t.triggerJobId} IS NOT NULL)`,
    ),
  ],
);
