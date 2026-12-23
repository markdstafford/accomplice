import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { observation } from '../candidates/signals.js';
import { guardCode } from '../guards/guards.js';
import { pairDecision, splitDecision } from '../judge/prompt.js';

export const operands = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pair'),
    parts: z.tuple([z.string(), z.string()]),
  }),
  z.strictObject({ kind: z.literal('similarity'), part: z.string() }),
  z.strictObject({
    kind: z.literal('split'),
    conversation: z.string(),
    cut: z.string().optional(),
  }),
]);
export const decision = z.union([pairDecision, splitDecision]);
export const inputManifest = z.array(
  z.strictObject({
    materialRef: z.string().min(1),
    observedVersion: z.int().nonnegative(),
    accessEpoch: z.int().nonnegative(),
    visibilityEpoch: z.int().nonnegative().optional(),
    sourceGateGeneration: z.int().nonnegative().optional(),
    promptOrdinal: z.int().nonnegative().optional(),
    signals: z.array(observation.extend({ label: z.string() })).optional(),
  }),
);
export type GroupingOperands = z.infer<typeof operands>;
export const groupingWork = sqliteTable(
  'conversation_grouping_work',
  {
    key: text('work_key').primaryKey().notNull(),
    kind: text().$type<GroupingOperands['kind']>().notNull(),
    operands: text({ mode: 'json' }).$type<GroupingOperands>().notNull(),
    generation: integer().notNull(),
    state: text()
      .$type<'dirty' | 'pending_vectors' | 'guarded' | 'none' | 'judged'>()
      .notNull(),
    revision: text('input_revision'),
    raw: text({ mode: 'json' })
      .$type<z.infer<typeof observation>[]>()
      .notNull(),
    admitted: text({ mode: 'json' })
      .$type<z.infer<typeof observation>[]>()
      .notNull(),
    guards: text({ mode: 'json' })
      .$type<z.infer<typeof guardCode>[]>()
      .notNull(),
    judgment: text(),
    watermark: text({ mode: 'json' }).$type<string[]>(),
    cursor: text(),
  },
  (t) => [
    index('conversation_grouping_state').on(t.state, t.kind),
    check(
      'conversation_grouping_kind',
      sql`${t.kind} IN ('pair','similarity','split')`,
    ),
    check('conversation_grouping_generation', sql`${t.generation} >= 0`),
    check(
      'conversation_grouping_state_check',
      sql`${t.state} IN ('dirty','pending_vectors','guarded','none','judged')`,
    ),
  ],
);
export const groupingJudgments = sqliteTable(
  'conversation_grouping_judgments',
  {
    id: text().primaryKey().notNull(),
    key: text('work_key')
      .notNull()
      .references(() => groupingWork.key),
    generation: integer().notNull(),
    completed: integer().notNull(),
    task: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    revision: text('profile_revision').notNull(),
    prompt: text('prompt_version').notNull(),
    kind: text().$type<'pair' | 'split'>().notNull(),
    decision: text({ mode: 'json' }).$type<z.infer<typeof decision>>(),
    manifest: text({ mode: 'json' })
      .$type<z.infer<typeof inputManifest>>()
      .notNull(),
  },
  (t) => [unique().on(t.key, t.generation)],
);

export const groupingSupport = sqliteTable(
  'conversation_grouping_support',
  {
    key: text('work_key')
      .notNull()
      .references(() => groupingWork.key, { onDelete: 'cascade' }),
    role: text().$type<'signal' | 'input' | 'proof'>().notNull(),
    ref: text('material_ref').notNull(),
    version: integer('observed_version'),
    accessEpoch: integer('access_epoch'),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.role, t.ref] }),
    index('conversation_grouping_reverse').on(t.ref, t.key),
  ],
);
export const groupingEffects = sqliteTable(
  'conversation_grouping_effects',
  {
    key: text('work_key')
      .notNull()
      .references(() => groupingWork.key),
    kind: text().$type<'edge' | 'link' | 'cut'>().notNull(),
    id: text('effect_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.kind, t.id] }),
    index('conversation_grouping_effect_owner').on(t.id),
  ],
);

// Version the actual desired set at a change-log position, not at wall time.
export const groupingUnitVersions = sqliteTable(
  'conversation_grouping_unit_versions',
  {
    id: text().notNull(),
    position: integer().notNull(),
    removed: integer({ mode: 'boolean' }).notNull(),
    revision: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.position] })],
);

export const groupingReviewed = sqliteTable('conversation_grouping_reviewed', {
  message: text('message_id').primaryKey().notNull(),
});
export const groupingAfterOutcome = sqliteTable(
  'conversation_grouping_after_outcome',
  {
    message: text('message_id').primaryKey().notNull(),
    checked: integer({ mode: 'boolean' }).notNull().default(false),
  },
);

export const groupingParts = sqliteTable(
  'conversation_grouping_parts',
  {
    id: text().primaryKey().notNull(),
    unit: text('unit_id').notNull(),
    anchor: text('anchor_id').notNull(),
    start: integer('start_ms').notNull(),
    end: integer('end_ms').notNull(),
  },
  (t) => [
    index('conversation_grouping_part_unit').on(t.unit),
    index('conversation_grouping_part_anchor').on(t.anchor),
    index('conversation_grouping_part_span').on(t.start, t.end, t.id),
  ],
);

// Units whose placement changed in a source transaction. The refresh job
// drains them once intake is quiet, so an import only pays for this insert.
export const groupingDirtyUnits = sqliteTable(
  'conversation_grouping_dirty_units',
  { unit: text('unit_id').primaryKey().notNull() },
);

export const groupingCuts = sqliteTable('conversation_grouping_cuts', {
  id: text().primaryKey().notNull(),
  reviewed: text({ mode: 'json' }).$type<string[]>().notNull(),
  segments: text({ mode: 'json' }).$type<string[][]>().notNull(),
});
