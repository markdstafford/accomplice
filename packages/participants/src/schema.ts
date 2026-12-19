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
import { sourceAccounts, sourceEvidence, sources } from '@accomplice/sources';
import { importanceLevels, relationshipLabels } from './importance.js';
import type { Proof } from './joins.js';

const kinds = ['person', 'bot', 'agent'] as const;
const account = (name: string) =>
  text(name).references(() => sourceAccounts.id);
const id = () => text().primaryKey().notNull();
export const participants = sqliteTable(
  'participants',
  {
    id: id(),
    kind: text({ enum: kinds }).notNull(),
    kindUnknown: integer('kind_unknown', { mode: 'boolean' })
      .notNull()
      .default(false),
    nameAccount: account('name_account'),
    inactive: integer({ mode: 'boolean' }).notNull(),
    createdAt: integer('created_at').notNull(),
    retiredAt: integer('retired_at'),
    accountSet: text('account_set').notNull(),
  },
  (t) => [
    check('participant_kind', sql`${t.kind} in ('person','bot','agent')`),
    check('participant_inactive_boolean', sql`${t.inactive} in (0,1)`),
    index('participant_retired_set').on(t.accountSet, t.retiredAt),
  ],
);
export const participantAccounts = sqliteTable(
  'participant_accounts',
  {
    accountId: account('account_id').primaryKey().notNull(),
    participantId: text('participant_id')
      .notNull()
      .references(() => participants.id),
  },
  (t) => [index('participant_accounts_participant').on(t.participantId)],
);
export const participantKindOverrides = sqliteTable(
  'participant_kind_overrides',
  {
    accountId: account('account_id').primaryKey().notNull(),
    kind: text({ enum: ['agent'] }).notNull(),
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => sourceEvidence.id),
  },
  (t) => [
    check('participant_override_kind', sql`${t.kind} = 'agent'`),
    index('participant_override_evidence').on(t.evidenceId),
  ],
);
export const participantJoins = sqliteTable(
  'participant_joins',
  {
    id: id(),
    operation: text({ enum: ['join', 'split', 'unresolved'] }).notNull(),
    at: integer().notNull(),
    signature: text().notNull(),
    before: text({ mode: 'json' }).$type<string[]>().notNull(),
    after: text({ mode: 'json' }).$type<string[]>().notNull(),
    proofs: text({ mode: 'json' }).$type<Proof[]>().notNull(),
  },
  (t) => [
    check(
      'participant_join_operation',
      sql`${t.operation} in ('join','split','unresolved')`,
    ),
  ],
);
export const participantJoinAccounts = sqliteTable(
  'participant_join_accounts',
  {
    joinId: text('join_id')
      .notNull()
      .references(() => participantJoins.id),
    accountId: account('account_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.joinId, t.accountId] }),
    index('participant_join_account_reverse').on(t.accountId, t.joinId),
  ],
);
export const participantJoinEvidence = sqliteTable(
  'participant_join_evidence',
  {
    joinId: text('join_id')
      .notNull()
      .references(() => participantJoins.id),
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => sourceEvidence.id),
  },
  (t) => [
    primaryKey({ columns: [t.joinId, t.evidenceId] }),
    index('participant_join_evidence_reverse').on(t.evidenceId, t.joinId),
  ],
);
export const participantJoinParticipants = sqliteTable(
  'participant_join_participants',
  {
    joinId: text('join_id')
      .notNull()
      .references(() => participantJoins.id),
    participantId: text('participant_id')
      .notNull()
      .references(() => participants.id),
  },
  (t) => [
    primaryKey({ columns: [t.joinId, t.participantId] }),
    index('participant_join_participant_reverse').on(t.participantId, t.joinId),
  ],
);
export const participantViews = sqliteTable(
  'participant_views',
  {
    id: id(),
    seedAccount: account('seed_account'),
    viewer: text().notNull(),
    revision: text().notNull(),
    retiredAt: integer('retired_at'),
    accountSet: text('account_set').notNull(),
    nameAccount: account('name_account'),
  },
  (t) => [
    index('participant_views_viewer').on(t.viewer, t.retiredAt, t.id),
    index('participant_view_retired_set').on(
      t.viewer,
      t.accountSet,
      t.retiredAt,
    ),
  ],
);
export const participantViewAccounts = sqliteTable(
  'participant_view_accounts',
  {
    viewer: text().notNull(),
    accountId: account('account_id').notNull(),
    viewId: text('view_id')
      .notNull()
      .references(() => participantViews.id),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.accountId] }),
    index('participant_view_accounts_view').on(t.viewId, t.accountId),
    index('participant_view_accounts_account').on(t.accountId, t.viewer),
  ],
);
export const participantViewProofs = sqliteTable(
  'participant_view_proofs',
  {
    viewId: text('view_id')
      .notNull()
      .references(() => participantViews.id),
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => sourceEvidence.id),
  },
  (t) => [
    primaryKey({ columns: [t.viewId, t.evidenceId] }),
    index('participant_proof_evidence').on(t.evidenceId, t.viewId),
  ],
);

export const participantChoices = sqliteTable(
  'participant_choices',
  {
    id: id(),
    viewer: text().notNull(),
    order: integer('writer_order').notNull(),
    at: integer().notNull(),
    operation: text({
      enum: ['label-add', 'label-remove', 'importance-set', 'importance-clear'],
    }).notNull(),
    label: text({ enum: relationshipLabels }),
    value: text({ enum: importanceLevels }),
  },
  (t) => [
    uniqueIndex('participant_choice_order').on(t.viewer, t.order),
    check(
      'participant_choice_payload',
      sql`CASE ${t.operation}
    WHEN 'label-add' THEN ${t.label} IS NOT NULL AND ${t.label} IN ('manager','report','peer','team','vip','external') AND ${t.value} IS NULL
    WHEN 'label-remove' THEN ${t.label} IS NOT NULL AND ${t.label} IN ('manager','report','peer','team','vip','external') AND ${t.value} IS NULL
    WHEN 'importance-set' THEN ${t.label} IS NULL AND ${t.value} IS NOT NULL AND ${t.value} IN ('low','medium','high')
    WHEN 'importance-clear' THEN ${t.label} IS NULL AND ${t.value} IS NULL
    ELSE 0 END`,
    ),
  ],
);
export const participantChoiceAccounts = sqliteTable(
  'participant_choice_accounts',
  {
    choiceId: text('choice_id')
      .notNull()
      .references(() => participantChoices.id),
    accountId: account('account_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.choiceId, t.accountId] }),
    index('participant_choice_account_reverse').on(t.accountId, t.choiceId),
  ],
);
export const participantAssignments = sqliteTable(
  'participant_assignments',
  {
    id: id(),
    choiceId: text('choice_id')
      .notNull()
      .references(() => participantChoices.id),
    at: integer().notNull(),
    current: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [
    index('participant_assignment_choice').on(t.choiceId),
    uniqueIndex('participant_assignment_current')
      .on(t.choiceId)
      .where(sql`${t.current} = 1`),
  ],
);
export const participantAssignmentAccounts = sqliteTable(
  'participant_assignment_accounts',
  {
    assignmentId: text('assignment_id')
      .notNull()
      .references(() => participantAssignments.id),
    accountId: account('account_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.assignmentId, t.accountId] }),
    index('participant_assignment_account_reverse').on(
      t.accountId,
      t.assignmentId,
    ),
  ],
);
export const participantLabelValues = sqliteTable(
  'participant_label_values',
  {
    viewer: text().notNull(),
    viewId: text('view_id')
      .notNull()
      .references(() => participantViews.id),
    label: text({ enum: relationshipLabels }).notNull(),
    origin: text({ enum: ['source', 'inference'] }).notNull(),
    supportKey: text('support_key').notNull(),
    support: text({ mode: 'json' }).notNull(),
    at: integer().notNull(),
    slotRevision: integer('slot_revision').notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.viewer, t.viewId, t.label, t.origin, t.supportKey],
    }),
    check(
      'participant_label_origin',
      sql`${t.origin} IN ('source','inference')`,
    ),
    check(
      'participant_label_value',
      sql`${t.label} IN ('manager','report','peer','team','vip','external')`,
    ),
    index('participant_label_support_reverse').on(t.supportKey, t.viewId),
  ],
);
export const participantImportance = sqliteTable(
  'participant_importance',
  {
    viewer: text().notNull(),
    viewId: text('view_id')
      .notNull()
      .references(() => participantViews.id),
    value: text({ enum: importanceLevels }).notNull(),
    at: integer().notNull(),
    ruleRevision: text('rule_revision').notNull(),
    slotRevision: integer('slot_revision').notNull(),
    reason: text({ mode: 'json' })
      .$type<ReturnType<typeof import('./importance.js').importanceRule>>()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.viewId] }),
    check(
      'participant_importance_value',
      sql`${t.value} IN ('low','medium','high')`,
    ),
  ],
);
export const participantSeed = sqliteTable('participant_seed', {
  viewer: text().primaryKey().notNull(),
  after: integer().notNull(),
});

export const participantBindingAccess = sqliteTable(
  'participant_binding_access',
  {
    sourceId: text('source_id')
      .primaryKey()
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    visible: integer({ mode: 'boolean' }).notNull(),
  },
);

export const participantDirtyAccounts = sqliteTable(
  'participant_dirty_accounts',
  {
    accountId: account('account_id').primaryKey().notNull(),
  },
);
export const participantDirtyScores = sqliteTable('participant_dirty_scores', {
  viewId: text('view_id')
    .primaryKey()
    .notNull()
    .references(() => participantViews.id),
});
export const participantReplyPlaces = sqliteTable(
  'participant_reply_places',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    place: text().notNull(),
    dueAt: integer('due_at'),
    // Supporting messages and thread signals from the captured collection, not public data.
    evidence: text({ mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.place] }),
    index('participant_reply_due').on(t.dueAt),
  ],
);
export const participantReplySamples = sqliteTable(
  'participant_reply_samples',
  {
    sourceId: text('source_id').notNull(),
    place: text().notNull(),
    viewId: text('view_id')
      .notNull()
      .references(() => participantViews.id),
    eligible: integer().notNull(),
    delays: text({ mode: 'json' }).$type<number[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.place, t.viewId] }),
    foreignKey({
      columns: [t.sourceId, t.place],
      foreignColumns: [
        participantReplyPlaces.sourceId,
        participantReplyPlaces.place,
      ],
    }).onDelete('cascade'),
    index('participant_reply_sample_view').on(t.viewId),
  ],
);
