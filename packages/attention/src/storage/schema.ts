import {
  attentionCoverage,
  attentionMessagesRead,
} from '@accomplice/properties';
import type {
  AttentionImportance,
  AttentionValue,
  AttentionWhy,
} from '@accomplice/contract';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import type { Decisions } from '../policy/unstructured/schema.js';

const rowKey = () => ({
  viewerId: text('viewer_id').notNull(),
  itemId: text('item_id').notNull(),
});
export const attentionUserPolicies = sqliteTable(
  'attention_user_policies',
  {
    viewerId: text('viewer_id').primaryKey(),
    policyKey: text('policy_key').notNull(),
    policyVersion: integer('policy_version').notNull(),
  },
  (t) => [
    check(
      'attention_default_policy',
      sql`${t.policyKey} = 'default' AND ${t.policyVersion} > 0`,
    ),
  ],
);
export const attentionImportantPlaces = sqliteTable(
  'attention_important_places',
  {
    viewerId: text('viewer_id').notNull(),
    placeId: text('place_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewerId, t.placeId] })],
);

const revision = z.int().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const inputManifest = z.strictObject({
  support: z.array(
    z.strictObject({
      materialRef: z.string().min(1),
      observedVersion: revision,
      accessEpoch: revision,
      sourceGateGeneration: revision.optional(),
      visibilityEpoch: revision.optional(),
    }),
  ),
  revisions: z.record(z.string(), revision.nullable()),
  semantic: hash,
  coverage: attentionCoverage.optional(),
  messagesRead: attentionMessagesRead.optional(),
  normalizedInputsChanged: z.boolean().optional(),
  witnessContinuity: z.record(z.string(), hash).optional(),
  askStamp: z
    .strictObject({ fingerprint: hash, checking: z.boolean() })
    .optional(),
  citations: z
    .record(
      z.string(),
      z.strictObject({
        sensitivity: z.enum(['author', 'mentions', 'content']),
        digest: hash,
      }),
    )
    .optional(),
});
export type InputManifest = z.input<typeof inputManifest>;
export const attentionJudgments = sqliteTable(
  'attention_judgments',
  {
    ...rowKey(),
    topology: integer().notNull(),
    acceptedTrigger: integer('accepted_trigger').notNull(),
    revision: integer().notNull(),
    policyVersion: integer('policy_version').notNull(),
    routeGeneration: integer('route_generation').notNull(),
    state: text().$type<'pending' | 'set' | 'stale'>().notNull(),
    attention: text().$type<AttentionValue>(),
    importance: text().$type<AttentionImportance>(),
    headline: text(),
    why: text({ mode: 'json' }).$type<AttentionWhy>(),
    manifest: text({ mode: 'json' }).$type<InputManifest>(),
    modelRevision: integer('model_revision'),
    computedAt: integer('computed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.itemId] }),
    index('attention_todo_candidates').on(
      t.viewerId,
      t.attention,
      t.state,
      t.itemId,
    ),
    check(
      'attention_judgment_payload',
      sql`(
    ${t.state} = 'pending' AND ${t.attention} IS NULL AND ${t.importance} IS NULL AND
    ${t.headline} IS NULL AND ${t.why} IS NULL AND ${t.manifest} IS NULL AND
    ${t.modelRevision} IS NULL AND ${t.computedAt} IS NULL
  ) OR (
    ${t.state} IN ('set', 'stale') AND ${t.attention} IS NOT NULL AND ${t.importance} IS NOT NULL AND
    ${t.attention} IN ('none', 'watch', 'input') AND ${t.importance} IN ('low', 'medium', 'high') AND
    ${t.headline} IS NOT NULL AND ${t.why} IS NOT NULL AND ${t.manifest} IS NOT NULL AND ${t.computedAt} IS NOT NULL
  )`,
    ),
  ],
);
export const attentionUnstructuredResults = sqliteTable(
  'attention_unstructured_results',
  {
    ...rowKey(),
    topology: integer().notNull(),
    policyVersion: integer('policy_version').notNull(),
    acceptedSequence: integer('accepted_sequence').notNull(),
    revision: integer().notNull(),
    recipeVersion: integer('recipe_version').notNull(),
    fingerprint: text().notNull(),
    askSet: text('ask_set').notNull(),
    askBases: text('ask_bases', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull(),
    witnesses: text({ mode: 'json' }).$type<Record<string, string>>().notNull(),
    manifest: text({ mode: 'json' }).$type<InputManifest>().notNull(),
    decisions: text({ mode: 'json' }).$type<Decisions>().notNull(),
    stale: integer({ mode: 'boolean' }).notNull(),
    routeGeneration: integer('route_generation').notNull(),
    routeIdentity: text('route_identity').notNull(),
    provider: text().notNull(),
    profileId: text('profile_id').notNull(),
    profileRevision: integer('profile_revision').notNull(),
    model: text().notNull(),
    completedAt: integer('completed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewerId, t.itemId] })],
);

export const attentionSupport = sqliteTable(
  'attention_judgment_support',
  {
    ...rowKey(),
    materialRef: text('material_ref').notNull(),
    payload: text().$type<'judgment' | 'model'>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewerId, t.itemId, t.payload, t.materialRef] }),
    index('attention_support_material').on(t.materialRef, t.viewerId),
  ],
);
export const attentionRefresh = sqliteTable('attention_refresh', {
  viewerId: text('viewer_id').primaryKey(),
  recipeVersion: integer('recipe_version').notNull(),
  routeIdentity: text('route_identity').notNull(),
  routeGeneration: integer('route_generation').notNull(),
  after: text().notNull(),
  sweeping: integer({ mode: 'boolean' }).notNull(),
});
// Rows waiting for a background judgment. The drain job queues them a few at
// a time, so a change that touches every row neither fills the job queue at
// once nor pays for a job per row inside the transaction that caused it.
export const attentionProfileDiscovery = sqliteTable(
  'attention_profile_discovery',
  {
    sourceId: text('source_id').notNull(),
    viewerId: text('viewer_id').notNull(),
    kind: text({
      enum: ['author', 'place', 'manager-author', 'activity', 'requester'],
    }).notNull(),
    identifier: text().notNull(),
    after: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.viewerId, t.kind, t.identifier] }),
  ],
);

export const attentionJudgeBacklog = sqliteTable('attention_judge_backlog', {
  address: text().primaryKey().notNull(),
  acceptedAt: integer('accepted_at').notNull(),
  profileAsks: integer('profile_asks', { mode: 'boolean' })
    .notNull()
    .default(false),
});
