import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import {
  protocols,
  reasons,
  statuses,
  type Settings,
  type Target,
} from './config.js';
import { tasks } from './tasks.js';

const kinds = ['language', 'embedding'] as const;
export const spaceStatuses = [
  'serving',
  'building',
  'discarded',
  'retired',
] as const;
export const costKinds = [
  'reported',
  'estimate',
  'unknown',
  'local-zero',
] as const;
export const outcomes = [
  'started',
  'success',
  'invalid-output',
  'failed',
  'indeterminate',
] as const;
const enumCheck = (column: AnySQLiteColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.raw(values.map((value) => "'" + value + "'").join(', '))})`;
const validJson = (column: AnySQLiteColumn) => sql`json_valid(${column})`;
const time = (column = 'created_at_ms') => integer(column).notNull();
const id = () => text('id').primaryKey();
const status = () =>
  text('status', { enum: statuses }).notNull().default('unchecked');
const reason = () => text('reason', { enum: reasons });
const clock = () => integer('last_validated_at_ms');
const version = () => integer('version').notNull().default(1);

export const aiCredentials = sqliteTable(
  'ai_credentials',
  {
    id: id(),
    name: text('name').notNull(),
    secretRef: text('secret_ref').notNull().unique(),
    version: version(),
    keyPresent: integer('key_present', { mode: 'boolean' })
      .notNull()
      .default(false),
    status: status(),
    lastValidatedAtMs: clock(),
  },
  (t) => [
    check(
      'ai_credentials_status',
      enumCheck(t.status, ['unchecked', 'valid', 'invalid', 'missing']),
    ),
    check('ai_credentials_version', sql`${t.version} >= 1`),
  ],
);
export const aiEndpoints = sqliteTable(
  'ai_endpoints',
  {
    id: id(),
    name: text('name').notNull(),
    protocol: text('protocol', { enum: protocols }).notNull(),
    baseAddress: text('base_address').notNull(),
    credentialId: text('credential_id').references(() => aiCredentials.id, {
      onDelete: 'restrict',
    }),
    allowInsecureLoopback: integer('allow_insecure_loopback', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    version: version(),
    status: status(),
    reason: reason(),
    lastValidatedAtMs: clock(),
  },
  (t) => [
    index('ai_endpoint_credential').on(t.credentialId),
    check('ai_endpoints_protocol', enumCheck(t.protocol, protocols)),
    check(
      'ai_endpoints_status',
      enumCheck(t.status, ['unchecked', 'valid', 'invalid', 'missing']),
    ),
    check('ai_endpoints_reason', enumCheck(t.reason, reasons)),
    check('ai_endpoints_version', sql`${t.version} >= 1`),
  ],
);
export const aiProfiles = sqliteTable(
  'ai_profiles',
  {
    id: id(),
    kind: text('kind', { enum: kinds }).notNull(),
    currentRevisionId: text('current_revision_id').notNull(),
  },
  (t) => [
    check('ai_profiles_kind', enumCheck(t.kind, kinds)),
    foreignKey({
      name: 'ai_profiles_current_revision',
      columns: [t.id, t.currentRevisionId],
      foreignColumns: [aiProfileRevisions.profileId, aiProfileRevisions.id],
    }).onDelete('restrict'),
  ],
);
export const aiProfileRevisions = sqliteTable(
  'ai_profile_revisions',
  {
    id: id(),
    profileId: text('profile_id')
      .notNull()
      .references((): AnySQLiteColumn => aiProfiles.id, {
        onDelete: 'restrict',
      }),
    revisionNumber: integer('revision_number').notNull(),
    name: text('name').notNull(),
    createdAtMs: time(),
    model: text('model').notNull(),
    settings: text('settings', { mode: 'json' }).$type<Settings>().notNull(),
    target: text('target', { mode: 'json' }).$type<Target>().notNull(),
    endpointId: text('endpoint_id').references(() => aiEndpoints.id, {
      onDelete: 'restrict',
    }),
  },
  (t) => [
    unique().on(t.profileId, t.revisionNumber),
    unique().on(t.profileId, t.id),
    index('ai_revision_endpoint').on(t.endpointId),
    check('ai_revision_number', sql`${t.revisionNumber} >= 1`),
    check('ai_revision_target_json', validJson(t.target)),
    check('ai_revision_settings_json', validJson(t.settings)),
    check(
      'ai_revision_target_ref',
      sql`(json_extract(${t.target}, '$.kind') = 'local' AND ${t.endpointId} IS NULL) OR
    (json_extract(${t.target}, '$.kind') = 'remote' AND ${t.endpointId} IS NOT NULL AND ${t.endpointId} = json_extract(${t.target}, '$.endpointId'))`,
    ),
  ],
);
export const aiTargetChecks = sqliteTable(
  'ai_target_checks',
  {
    revisionId: text('revision_id')
      .primaryKey()
      .references(() => aiProfileRevisions.id, { onDelete: 'restrict' }),
    endpointVersion: integer('endpoint_version'),
    credentialVersion: integer('credential_version'),
    validatorVersion: text('validator_version'),
    checkedAt: integer('checked_at_ms'),
    status: status(),
    reason: reason(),
    nativeSchema: integer('native_schema', { mode: 'boolean' }),
    modelVerified: integer('model_verified', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (t) => [
    check('ai_target_checks_status', enumCheck(t.status, statuses)),
    check('ai_target_checks_reason', enumCheck(t.reason, reasons)),
  ],
);
export const aiRoutes = sqliteTable(
  'ai_routes',
  {
    task: text('task', { enum: tasks }).primaryKey(),
    profileId: text('profile_id')
      .notNull()
      .references(() => aiProfiles.id, { onDelete: 'restrict' }),
    version: version(),
  },
  (t) => [
    check('ai_routes_task', enumCheck(t.task, tasks)),
    check('ai_routes_version', sql`${t.version} >= 1`),
  ],
);
export const aiJobResolutions = sqliteTable(
  'ai_job_resolutions',
  {
    jobId: integer('job_id').notNull(),
    triggerSeq: integer('trigger_seq').notNull(),
    task: text('task', { enum: tasks }).notNull(),
    revisionId: text('profile_revision_id')
      .notNull()
      .references(() => aiProfileRevisions.id, { onDelete: 'restrict' }),
    firstReadyAttemptId: text('first_ready_attempt_id').notNull(),
    resolvedAtMs: time('resolved_at_ms'),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.triggerSeq] }),
    check('ai_job_task', enumCheck(t.task, tasks)),
  ],
);
export const embeddingSpaces = sqliteTable(
  'embedding_spaces',
  {
    id: id(),
    identityKey: text('identity_key').notNull(),
    definingRevisionId: text('defining_revision_id')
      .notNull()
      .references(() => aiProfileRevisions.id, { onDelete: 'restrict' }),
    createdAtMs: time(),
    status: text('status', { enum: spaceStatuses }).notNull(),
    cleanupAfterMs: integer('cleanup_after_ms'),
  },
  (t) => [
    check('embedding_space_status', enumCheck(t.status, spaceStatuses)),
    uniqueIndex('embedding_one_serving')
      .on(t.status)
      .where(sql`${t.status} = 'serving'`),
    uniqueIndex('embedding_one_building')
      .on(t.status)
      .where(sql`${t.status} = 'building'`),
  ],
);
export const aiEmbeddingSpaceMembers = sqliteTable(
  'ai_embedding_space_members',
  {
    revisionId: text('revision_id')
      .primaryKey()
      .references(() => aiProfileRevisions.id, { onDelete: 'restrict' }),
    spaceId: text('space_id')
      .notNull()
      .references(() => embeddingSpaces.id, { onDelete: 'restrict' }),
  },
  (t) => [index('embedding_space_members').on(t.spaceId)],
);
export const aiUsage = sqliteTable(
  'ai_usage',
  {
    id: id(),
    jobId: integer('job_id'),
    attemptKind: text('attempt_kind', { enum: ['job', 'maintenance'] })
      .notNull()
      .default('job'),
    attemptId: text('attempt_id').notNull(),
    task: text('task', { enum: tasks }).notNull(),
    revisionId: text('profile_revision_id')
      .notNull()
      .references(() => aiProfileRevisions.id, { onDelete: 'restrict' }),
    endpointId: text('endpoint_id').references(() => aiEndpoints.id, {
      onDelete: 'restrict',
    }),
    startedAtMs: time('started_at_ms'),
    finishedAtMs: integer('finished_at_ms'),
    outcome: text('outcome', { enum: outcomes }).notNull(),
    input: integer('input_tokens'),
    output: integer('output_tokens'),
    cacheRead: integer('cache_read_tokens'),
    cacheWrite: integer('cache_write_tokens'),
    costKind: text('cost_kind', { enum: costKinds }).notNull(),
    amount: integer('amount_millionths'),
    currency: text('currency'),
  },
  (t) => [
    check(
      'ai_usage_attempt',
      sql`(${t.attemptKind} = 'job' AND ${t.jobId} IS NOT NULL) OR (${t.attemptKind} = 'maintenance' AND ${t.jobId} IS NULL)`,
    ),
    check('ai_usage_task', enumCheck(t.task, tasks)),
    check('ai_usage_outcome', enumCheck(t.outcome, outcomes)),
    check('ai_usage_cost', enumCheck(t.costKind, costKinds)),
    index('ai_usage_time_task').on(t.startedAtMs, t.task),
    index('ai_usage_time_revision').on(t.startedAtMs, t.revisionId),
  ],
);
