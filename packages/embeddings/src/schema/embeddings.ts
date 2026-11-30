import { aiProfileRevisions, embeddingSpaces } from '@accomplice/ai';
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

export const embeddingKinds = ['unit', 'topic'] as const;
export const rebuildPhases = [
  'enumerating',
  'reconciling',
  'catching-up',
] as const;
const kind = () => text('input_kind', { enum: embeddingKinds }).notNull();

export const embeddingEntries = sqliteTable(
  'embedding_entries',
  {
    entryId: integer('entry_id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => embeddingSpaces.id),
    kind: kind(),
    id: text('input_id').notNull(),
    version: integer('input_version').notNull(),
    hasVector: integer('has_vector', { mode: 'boolean' }).notNull(),
    computedAtMs: integer('computed_at_ms').notNull(),
    revisionId: text('profile_revision_id')
      .notNull()
      .references(() => aiProfileRevisions.id),
  },
  (t) => [
    unique().on(t.spaceId, t.kind, t.id),
    index('embedding_entry_sweep').on(t.spaceId, t.entryId),
    check('embedding_entry_kind', sql.raw("input_kind IN ('unit', 'topic')")),
    check('embedding_entry_version', sql.raw('input_version >= 0')),
    check('embedding_entry_has_vector', sql.raw('has_vector IN (0, 1)')),
  ],
);

export const embeddingEntrySupport = sqliteTable(
  'embedding_entry_support',
  {
    entryId: integer('entry_id')
      .notNull()
      .references(() => embeddingEntries.entryId, { onDelete: 'cascade' }),
    kind: text('material_kind').notNull(),
    id: text('material_id').notNull(),
    version: integer('material_version').notNull(),
    accessEpoch: integer('access_epoch').notNull(),
    materialKey: text('material_key').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.entryId, t.kind, t.id] }),
    index('embedding_support_lookup').on(t.materialKey, t.entryId),
    index('embedding_support_reverse').on(t.kind, t.id, t.entryId),
    check(
      'embedding_support_clocks',
      sql.raw('material_version >= 0 AND access_epoch >= 0'),
    ),
  ],
);

export const embeddingRebuilds = sqliteTable(
  'embedding_rebuilds',
  {
    spaceId: text('space_id')
      .primaryKey()
      .notNull()
      .references(() => embeddingSpaces.id),
    baseline: integer('baseline_position').notNull(),
    processed: integer('processed_position').notNull(),
    epoch: integer('epoch').notNull(),
    phase: text('phase', { enum: rebuildPhases }).notNull(),
    page: text('page_cursor'),
    sweep: integer('sweep_cursor'),
    replay: integer('replay_cursor'),
  },
  () => [
    check(
      'embedding_rebuild_phase',
      sql.raw("phase IN ('enumerating', 'reconciling', 'catching-up')"),
    ),
    check(
      'embedding_rebuild_clocks',
      sql.raw(
        'baseline_position >= 0 AND processed_position >= 0 AND epoch >= 0',
      ),
    ),
  ],
);

export const embeddingTargets = sqliteTable(
  'embedding_rebuild_targets',
  {
    spaceId: text('space_id')
      .notNull()
      .references(() => embeddingRebuilds.spaceId, { onDelete: 'cascade' }),
    kind: kind(),
    id: text('input_id').notNull(),
    version: integer('required_version').notNull(),
    epoch: integer('epoch').notNull(),
    covered: integer('covered', { mode: 'boolean' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceId, t.kind, t.id] }),
    index('embedding_target_coverage').on(t.spaceId, t.epoch, t.covered),
    check('embedding_target_kind', sql.raw("input_kind IN ('unit', 'topic')")),
    check(
      'embedding_target_clocks',
      sql.raw('required_version >= 0 AND epoch >= 0 AND covered IN (0, 1)'),
    ),
  ],
);
