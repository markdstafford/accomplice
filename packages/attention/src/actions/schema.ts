import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type {
  AttentionChoiceKind,
  AttentionValue,
  ExtendedItemAttention,
} from '@accomplice/contract';
import type { MaterialEvidence } from '@accomplice/properties';

const viewer = () => text('viewer_id').notNull();
const source = () => text('source_binding').notNull();
const action = () => text('action_id').notNull();
const item = () => text('item_id').notNull();
type ActionKind = AttentionChoiceKind | 'open' | 'undo' | 'reply';
type Via = 'keyboard' | 'preview' | 'row_menu' | 'direct';
export type ActionMethod = Via | 'opened' | 'dwell' | 'source' | 'companion';
export type End = 'undone' | 'reopened' | 'superseded';
export interface Snapshot {
  itemId: string;
  members: string[];
  detail: ExtendedItemAttention;
  support: MaterialEvidence[];
}
export interface ReplySnapshot {
  detail: ExtendedItemAttention;
  rules: string[];
  importanceRules: string[];
}
export const attentionActions = sqliteTable(
  'attention_actions',
  {
    viewerId: viewer(),
    actionId: action(),
    sourceId: source(),
    itemId: item(),
    kind: text().$type<ActionKind>().notNull(),
    method: text().$type<ActionMethod>().notNull(),
    occurredAt: integer('occurred_at').notNull(),
    recordedAt: integer('recorded_at').notNull(),
    sequence: integer().notNull(),
    snapshots: text({ mode: 'json' })
      .$type<Snapshot[] | ReplySnapshot>()
      .notNull(),
    replyScopeSequence: integer('reply_scope_sequence'),
    target: text('target_action_id'),
    dwellMs: integer('dwell_ms'),
    sourceMessage: text('source_message_id'),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.actionId] }),
    index('attention_action_item_time').on(
      t.viewerId,
      t.sourceId,
      t.itemId,
      t.occurredAt,
    ),
    uniqueIndex('attention_reply_identity').on(
      t.viewerId,
      t.sourceId,
      t.sourceMessage,
    ),
    index('attention_compact_reply_time')
      .on(t.viewerId, t.sourceId, t.itemId, t.occurredAt, t.replyScopeSequence)
      .where(sql`${t.replyScopeSequence} IS NOT NULL`),
    check(
      'attention_action_method',
      sql`
      (${t.kind} IN ('done', 'mute', 'undo') AND ${t.method} IN ('direct', 'keyboard', 'preview', 'row_menu'))
      OR (${t.kind} = 'open' AND ${t.method} IN ('opened', 'dwell', 'companion'))
      OR (${t.kind} = 'reply' AND ${t.method} = 'source')`,
    ),
    check(
      'attention_action_arguments',
      sql`
      (${t.kind} = 'undo') = (${t.target} IS NOT NULL)
      AND (${t.kind} = 'reply') = (${t.sourceMessage} IS NOT NULL)
      AND (${t.method} = 'dwell') = (${t.dwellMs} IS NOT NULL)
      AND (${t.dwellMs} IS NULL OR ${t.dwellMs} >= 0)`,
    ),
  ],
);

/** Half-open intervals over reply batches for a viewer/source/item. */
export const attentionReplySpans = sqliteTable(
  'attention_reply_spans',
  {
    id: integer().primaryKey(),
    viewerId: viewer(),
    sourceId: source(),
    itemId: item(),
    kind: text()
      .$type<
        | 'member'
        | 'support'
        | 'match'
        | 'importance'
        | 'evidence'
        | 'importance-evidence'
      >()
      .notNull(),
    value: text().notNull(),
    from: integer('from_sequence').notNull(),
    until: integer('until_sequence'),
  },
  (t) => [
    index('attention_reply_spans_item').on(
      t.viewerId,
      t.sourceId,
      t.itemId,
      t.from,
    ),
    index('attention_reply_spans_open')
      .on(t.viewerId, t.sourceId, t.itemId, t.kind)
      .where(sql`${t.until} IS NULL`),
    index('attention_reply_spans_member')
      .on(t.viewerId, t.sourceId, t.value, t.itemId, t.until, t.from)
      .where(sql`${t.kind} = 'member'`),
    check('attention_reply_span_nonempty', sql`${t.until} > ${t.from}`),
  ],
);
export const attentionActionMembers = sqliteTable(
  'attention_action_members',
  {
    viewerId: viewer(),
    actionId: action(),
    sourceId: source(),
    itemId: item(),
    messageId: text('message_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.actionId, t.itemId, t.messageId] }),
    index('attention_action_message').on(
      t.viewerId,
      t.sourceId,
      t.messageId,
      t.actionId,
    ),
    foreignKey({
      columns: [t.viewerId, t.actionId],
      foreignColumns: [attentionActions.viewerId, attentionActions.actionId],
    }),
  ],
);
export const attentionChoices = sqliteTable(
  'attention_choices',
  {
    viewerId: viewer(),
    actionId: action(),
    sourceId: source(),
    itemId: item(),
    kind: text().$type<AttentionChoiceKind>().notNull(),
    occurredAt: integer('occurred_at').notNull(),
    sequence: integer().notNull(),
    historyPosition: integer('history_position').notNull(),
    status: text().$type<'active' | End>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.actionId] }),
    index('attention_choice_order').on(
      t.viewerId,
      t.sourceId,
      t.status,
      t.sequence,
    ),
    check('attention_choice_kind', sql`${t.kind} IN ('done', 'mute')`),
    check(
      'attention_choice_status',
      sql`${t.status} IN ('active', 'undone', 'reopened', 'superseded')`,
    ),
    foreignKey({
      columns: [t.viewerId, t.actionId],
      foreignColumns: [attentionActions.viewerId, attentionActions.actionId],
    }),
  ],
);
export const attentionCoverage = sqliteTable(
  'attention_choice_coverage',
  {
    viewerId: viewer(),
    actionId: action(),
    sourceId: source(),
    messageId: text('message_id').notNull(),
    parentId: text('parent_message_id'),
    status: text().$type<'active' | End>().notNull(),
    cause: text('causing_action_id'),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.actionId, t.messageId] }),
    index('attention_choice_message').on(
      t.viewerId,
      t.sourceId,
      t.messageId,
      t.status,
      t.actionId,
    ),
    index('attention_choice_cause').on(t.viewerId, t.sourceId, t.cause),
    check(
      'attention_coverage_status',
      sql`${t.status} IN ('active', 'undone', 'reopened', 'superseded') AND (${t.status} = 'superseded') = (${t.cause} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [t.viewerId, t.actionId],
      foreignColumns: [attentionChoices.viewerId, attentionChoices.actionId],
    }),
  ],
);
export const attentionChoiceTransitions = sqliteTable(
  'attention_choice_transitions',
  {
    viewerId: viewer(),
    actionId: action(),
    sequence: integer().notNull(),
    historyPosition: integer('history_position').notNull(),
    kind: text().$type<End | 'restored'>().notNull(),
    cause: text('causing_action_id'),
    members: text({ mode: 'json' }).$type<string[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.actionId, t.sequence] }),
    check(
      'attention_transition_kind',
      sql`${t.kind} IN ('undone', 'reopened', 'superseded', 'restored')`,
    ),
    foreignKey({
      columns: [t.viewerId, t.actionId],
      foreignColumns: [attentionChoices.viewerId, attentionChoices.actionId],
    }),
  ],
);
const rowKey = () => ({
  viewerId: viewer(),
  sourceId: source(),
  itemId: item(),
});
export const attentionScopeState = sqliteTable(
  'attention_scope_state',
  {
    ...rowKey(),
    generation: integer().notNull(),
    members: text({ mode: 'json' }).$type<string[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewerId, t.sourceId, t.itemId] })],
);
export const attentionEffective = sqliteTable(
  'attention_effective',
  {
    ...rowKey(),
    revision: integer().notNull(),
    routeGeneration: integer('route_generation').notNull(),
    eligibleAskIds: text('eligible_ask_ids', { mode: 'json' })
      .$type<string[]>()
      .notNull(),
    attention: text().$type<AttentionValue>(),
    detail: text({ mode: 'json' }).$type<ExtendedItemAttention>().notNull(),
    oldestAskSince: integer('oldest_ask_since'),
    support: text({ mode: 'json' }).$type<MaterialEvidence[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.sourceId, t.itemId] }),
    index('attention_effective_todo').on(
      t.viewerId,
      t.sourceId,
      t.attention,
      t.itemId,
    ),
  ],
);

export const attentionEffectiveSupport = sqliteTable(
  'attention_effective_support',
  {
    ...rowKey(),
    materialRef: text('material_ref').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.sourceId, t.itemId, t.materialRef] }),
    index('attention_effective_material').on(
      t.materialRef,
      t.viewerId,
      t.sourceId,
    ),
    foreignKey({
      columns: [t.viewerId, t.sourceId, t.itemId],
      foreignColumns: [
        attentionEffective.viewerId,
        attentionEffective.sourceId,
        attentionEffective.itemId,
      ],
    }).onDelete('cascade'),
  ],
);

// CommonRecords can accept an own message before a row is projected.
export const attentionPendingReplies = sqliteTable(
  'attention_pending_replies',
  {
    viewerId: viewer(),
    sourceId: source(),
    messageId: text('message_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewerId, t.sourceId, t.messageId] })],
);
