import {
  index,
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
  z.strictObject({ kind: z.literal('grouping'), identifier: nativeId }),
]);
export const evidenceInput = z.strictObject({
  sourceId: nativeId,
  subject: identity,
  subjectKind: z.enum(['account', 'work-item']),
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
    index('source_evidence_current').on(
      t.subjectSourceId,
      t.subjectIdentifier,
      t.subjectKind,
      t.current,
    ),
  ],
);
