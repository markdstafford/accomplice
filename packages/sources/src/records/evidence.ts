import { sql } from 'drizzle-orm';
import { sourceAccounts } from './tables.js';
import {
  index,
  primaryKey,
  integer,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { sources } from '../schema/sources.js';
import { identity, nativeId, sourceVersion } from './types.js';
export const evidenceValue = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('directory-email'),
    email: z.email().max(320),
  }),
  z.strictObject({ kind: z.literal('membership'), place: identity }),
  z.strictObject({ kind: z.literal('source-account-link'), account: identity }),
  z.strictObject({ kind: z.literal('actor-key'), key: nativeId }),
  z.strictObject({
    kind: z.literal('email-verified'),
    email: z.email().max(320),
    assignment: nativeId,
  }),
  z.strictObject({
    kind: z.literal('email-exclusive'),
    email: z.email().max(320),
    assignment: nativeId,
  }),
  z.strictObject({ kind: z.literal('different-actor'), account: identity }),
  z.strictObject({ kind: z.literal('relay'), account: identity }),
  z.strictObject({ kind: z.literal('agent-kind') }),
  z.strictObject({
    kind: z.literal('slack-manager-field'),
    field: nativeId.nullable(),
    at: z.int(),
  }),
  z.strictObject({
    kind: z.literal('slack-manager'),
    field: nativeId,
    manager: nativeId.nullable(),
    at: z.int(),
  }),
  z.strictObject({ kind: z.literal('slack-vip'), at: z.int() }),
  z.strictObject({ kind: z.literal('grouping'), identifier: nativeId }),
  z.strictObject({
    kind: z.literal('topic-grouping'),
    name: z.string().min(1).max(500),
  }),
  z.strictObject({ kind: z.literal('work-item-discussion'), place: identity }),
  z.strictObject({
    kind: z.literal('resolved-work-item-reference'),
    message: identity,
    position: z.int().nonnegative(),
    reference: z.strictObject({
      namespace: z.enum(['slack', 'linear', 'github', 'amp', 'pylon']),
      identifier: nativeId,
    }),
  }),
  z.strictObject({
    kind: z.literal('work-item-topic-link'),
    targetKind: z.enum(['work_item', 'grouping']),
    target: identity,
    throughTicket: identity.optional(),
  }),
  z.strictObject({
    kind: z.literal('conversation-about-work-item'),
    message: identity,
  }),
  z.strictObject({
    kind: z.literal('expected-original'),
    message: identity,
    place: identity,
    nativeId,
  }),
]);
export const evidenceInput = z.strictObject({
  sourceId: nativeId,
  subject: identity,
  subjectKind: z.enum(['account', 'work-item', 'message', 'grouping']),
  factKey: nativeId,
  visibility: z.strictObject({ viewer: nativeId, place: identity.optional() }),
  sourceVersion,
  assertion: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('asserted'), value: evidenceValue }),
    z.strictObject({ state: z.literal('withdrawn') }),
  ]),
});
export const evidenceRecord = evidenceInput.extend({
  id: z.uuid(),
  current: z.boolean(),
});
type Evidence = z.infer<typeof evidenceInput>;
export const sourceEvidence = sqliteTable(
  'source_evidence',
  {
    id: text().primaryKey().notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    subjectSourceId: text('subject_source_id')
      .notNull()
      .references(() => sources.id),
    subjectIdentifier: text('subject_identifier').notNull(),
    subjectKind: text('subject_kind')
      .$type<Evidence['subjectKind']>()
      .notNull(),
    factKey: text('fact_key').notNull(),
    visibility: text({ mode: 'json' })
      .$type<Evidence['visibility']>()
      .notNull(),
    sourceVersion: text('source_version', { mode: 'json' })
      .$type<Evidence['sourceVersion']>()
      .notNull(),
    assertion: text({ mode: 'json' }).$type<Evidence['assertion']>().notNull(),
    current: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [
    unique().on(
      t.sourceId,
      t.subjectSourceId,
      t.subjectIdentifier,
      t.subjectKind,
      t.factKey,
      t.sourceVersion,
    ),
    index('source_evidence_conversation_anchor').on(
      sql`json_extract(assertion, '$.value.message.sourceId')`,
      sql`json_extract(assertion, '$.value.message.identifier')`,
      t.current,
    ),
    index('source_evidence_topic_discussion').on(
      sql`json_extract(assertion, '$.value.place.sourceId')`,
      sql`json_extract(assertion, '$.value.place.identifier')`,
      t.current,
    ),
    index('source_evidence_topic_target').on(
      sql`json_extract(assertion, '$.value.target.sourceId')`,
      sql`json_extract(assertion, '$.value.target.identifier')`,
      t.current,
    ),
    index('source_evidence_topic_ticket').on(
      sql`json_extract(assertion, '$.value.throughTicket.sourceId')`,
      sql`json_extract(assertion, '$.value.throughTicket.identifier')`,
      t.current,
    ),
    index('source_evidence_expected_original').on(
      sql`json_extract(assertion, '$.value.place.sourceId')`,
      sql`json_extract(assertion, '$.value.nativeId')`,
      t.current,
    ),
    index('source_evidence_scope').on(
      sql`json_extract(visibility, '$.place.sourceId')`,
      sql`json_extract(visibility, '$.place.identifier')`,
      sql`json_extract(visibility, '$.viewer')`,
      t.current,
    ),
    index('source_evidence_authority').on(
      t.sourceId,
      t.current,
      t.subjectSourceId,
      t.factKey,
    ),
    index('source_evidence_current').on(
      t.subjectSourceId,
      t.subjectIdentifier,
      t.subjectKind,
      t.current,
    ),
  ],
);

// Advance the ordering fence on an identical observation without replacing the material version.
export const sourceEvidenceObservations = sqliteTable(
  'source_evidence_observations',
  {
    evidenceId: text('evidence_id')
      .primaryKey()
      .notNull()
      .references(() => sourceEvidence.id),
    version: text({ mode: 'json' })
      .$type<Evidence['sourceVersion']>()
      .notNull(),
  },
);
export const sourceAccountAccess = sqliteTable(
  'source_account_access',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => sourceAccounts.id),
    viewer: text().notNull(),
    visible: integer({ mode: 'boolean' }).notNull(),
    sourceVersion: text('source_version', { mode: 'json' })
      .$type<Evidence['sourceVersion']>()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.viewer] }),
    index('source_account_access_viewer').on(t.viewer, t.accountId),
  ],
);

export const evidenceMaterial = (id: string) => `source-evidence:${id}`;
export const accountMaterial = (id: string) => `source-account:${id}`;
