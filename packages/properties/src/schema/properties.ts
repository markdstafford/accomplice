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

const scopes = ['shared', 'personal'] as const;
const slots = ['base', 'correction'] as const;
const origins = ['source', 'rule', 'model', 'user'] as const;

const valueColumns = () => ({
  itemKind: text('item_kind').notNull(),
  itemId: text('item_id').notNull(),
  name: text('property_name').notNull(),
  state: text('state', { enum: ['pending', 'empty', 'set'] }).notNull(),
  pendingReason: text('pending_reason', {
    enum: ['never-computed', 'withdrawn'],
  }),
  valueJson: text('value_json', { mode: 'json' }),
  stale: integer('stale', { mode: 'boolean' }).notNull().default(false),
  valueVersion: integer('value_version').notNull(),
  computedAt: integer('computed_at'),
  computationSeq: integer('computation_seq'),
  baseSuppressed: integer('base_suppressed', { mode: 'boolean' })
    .notNull()
    .default(false),
});
// The common checks are unqualified because Drizzle emits them in CREATE TABLE.
const valueChecks = () => [
  check(
    'property_state',
    sql`state IN ('pending','empty','set')
    AND ((state = 'pending' AND pending_reason IS NOT NULL AND pending_reason IN ('never-computed','withdrawn') AND stale = 0 AND computed_at IS NULL AND base_suppressed = 0)
      OR (state <> 'pending' AND pending_reason IS NULL))
    AND ((state = 'set' AND value_json IS NOT NULL AND json_valid(value_json))
      OR (state <> 'set' AND value_json IS NULL))`,
  ),
  check('property_flags', sql`stale IN (0,1) AND base_suppressed IN (0,1)`),
  check(
    'property_versions',
    sql`value_version BETWEEN 1 AND 9007199254740991 AND
    (computation_seq IS NULL OR computation_seq BETWEEN 1 AND 9007199254740991)`,
  ),
];
export const sharedValues = sqliteTable(
  'property_values_shared',
  valueColumns(),
  (t) => [
    primaryKey({ columns: [t.itemKind, t.itemId, t.name] }),
    ...valueChecks(),
  ],
);
export const personalValues = sqliteTable(
  'property_values_personal',
  {
    ...valueColumns(),
    userValueJson: text('user_value_json', { mode: 'json' }),
    userSetAt: integer('user_set_at'),
    userNote: text('user_note'),
    userSuppressed: integer('user_suppressed', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (t) => [
    primaryKey({ columns: [t.itemKind, t.itemId, t.name] }),
    ...valueChecks(),
    check(
      'property_correction',
      sql`user_suppressed IN (0,1) AND
    ((user_set_at IS NULL AND user_value_json IS NULL AND user_note IS NULL AND user_suppressed = 0)
      OR (user_set_at IS NOT NULL AND user_value_json IS NOT NULL AND json_valid(user_value_json)))`,
    ),
  ],
);

const slotKey = () => ({
  scope: text('scope', { enum: scopes }).notNull(),
  propertyRef: text('property_ref').notNull(),
  valueVersion: integer('value_version').notNull(),
  slot: text('slot', { enum: slots }).notNull(),
});
export const provenanceRows = sqliteTable(
  'property_provenance',
  {
    ...slotKey(),
    origin: text('origin', { enum: origins }).notNull(),
    details: text('details', { mode: 'json' }),
    computedAt: integer('computed_at'),
    supportCount: integer('support_count').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.propertyRef, t.valueVersion, t.slot] }),
    check(
      'property_provenance_contract',
      sql`scope IN ('shared','personal') AND slot IN ('base','correction')
    AND origin IN ('source','rule','model','user')
    AND (slot <> 'correction' OR (scope = 'personal' AND origin = 'user'))
    AND value_version BETWEEN 1 AND 9007199254740991 AND support_count > 0
    AND ((details IS NULL AND computed_at IS NULL) OR json_valid(details))`,
    ),
  ],
);

export const supportRows = sqliteTable(
  'supporting_material',
  {
    ...slotKey(),
    materialRef: text('material_ref').notNull(),
    role: text('role', {
      enum: ['direct', 'inherited-access', 'withdrawn-hint'],
    }).notNull(),
    observedVersion: integer('observed_version').notNull(),
    contentVersion: integer('content_version'),
    accessEpoch: integer('access_epoch').notNull(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.scope,
        t.propertyRef,
        t.valueVersion,
        t.slot,
        t.materialRef,
        t.role,
        t.observedVersion,
        t.accessEpoch,
      ],
    }),
    foreignKey({
      columns: [t.scope, t.propertyRef, t.valueVersion, t.slot],
      foreignColumns: [
        provenanceRows.scope,
        provenanceRows.propertyRef,
        provenanceRows.valueVersion,
        provenanceRows.slot,
      ],
    }).onDelete('cascade'),
    index('supporting_material_reverse').on(t.materialRef, t.role),
    check(
      'property_support_contract',
      sql`role IN ('direct','inherited-access','withdrawn-hint')
    AND observed_version BETWEEN 0 AND 9007199254740991
    AND access_epoch BETWEEN 0 AND 9007199254740991
    AND (content_version IS NULL OR content_version BETWEEN 0 AND 9007199254740991)`,
    ),
  ],
);

export const materialRows = sqliteTable(
  'material_state',
  {
    materialRef: text('material_ref').primaryKey().notNull(),
    sourceId: text('source_id'),
    visibilityRef: text('visibility_ref'),
    currentVersion: integer('current_version'),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
    accessible: integer('accessible', { mode: 'boolean' })
      .notNull()
      .default(false),
    accessEpoch: integer('access_epoch').notNull().default(0),
    contentVersion: integer('content_version'),
  },
  (t) => [
    index('material_state_visibility').on(t.visibilityRef),
    check(
      'material_access_contract',
      sql`deleted IN (0,1) AND accessible IN (0,1)
    AND (deleted = 0 OR accessible = 0)
    AND access_epoch BETWEEN 0 AND 9007199254740991
    AND (current_version IS NULL OR current_version BETWEEN 0 AND 9007199254740991)
    AND ((substr(material_ref,1,9) = 'property:' AND content_version IS NOT NULL AND content_version BETWEEN 0 AND 9007199254740991)
      OR (substr(material_ref,1,9) <> 'property:' AND content_version IS NULL))`,
    ),
  ],
);

export const projectionRows = sqliteTable(
  'property_projections',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scope: text('scope', { enum: scopes }).notNull(),
    propertyRef: text('property_ref').notNull(),
    valueVersion: integer('value_version').notNull(),
    kind: text('kind', { enum: ['text', 'name'] }).notNull(),
    evidenceCount: integer('evidence_count').notNull(),
  },
  (t) => [
    uniqueIndex('property_projection_identity').on(t.scope, t.propertyRef),
    check(
      'property_projection_contract',
      sql`scope IN ('shared','personal') AND kind IN ('text','name')
    AND value_version BETWEEN 1 AND 9007199254740991
    AND ((kind = 'text' AND evidence_count = 0) OR (kind = 'name' AND evidence_count > 0))`,
    ),
  ],
);

export const nameEvidenceRows = sqliteTable(
  'property_name_evidence',
  {
    projectionId: integer('projection_id')
      .notNull()
      .references(() => projectionRows.id, { onDelete: 'cascade' }),
    materialRef: text('material_ref').notNull(),
    observedVersion: integer('observed_version').notNull(),
    accessEpoch: integer('access_epoch').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectionId, t.materialRef] }),
    index('property_name_evidence_reverse').on(t.materialRef),
    check(
      'property_name_evidence_contract',
      sql`observed_version BETWEEN 0 AND 9007199254740991
    AND access_epoch BETWEEN 0 AND 9007199254740991`,
    ),
  ],
);

export const materialSourceGates = sqliteTable('material_source_gate', {
  sourceId: text('source_id').primaryKey().notNull(),
  held: integer({ mode: 'boolean' }).notNull(),
  generation: integer().notNull(),
  validFrom: integer('valid_from_ms'),
  monotonicFrom: integer('monotonic_from_ms'),
  validUntil: integer('valid_until_ms'),
});
