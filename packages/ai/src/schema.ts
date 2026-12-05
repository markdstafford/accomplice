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
import {
  failureClasses,
  invalidOutputReasons,
  runtimeFailureClasses,
} from './outcomes.js';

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
    index('ai_revision_model').on(t.model, t.createdAtMs, t.id),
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
    attemptKind: text('attempt_kind', { enum: ['job', 'maintenance', 'probe'] })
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
    failureClass: text('failure_class', { enum: failureClasses }),
    httpStatus: integer('http_status'),
    providerErrorCode: text('provider_error_code'),
    retryAfterMs: integer('retry_after_ms'),
    invalidOutputReason: text('invalid_output_reason', {
      enum: invalidOutputReasons,
    }),
    effectiveOutputLimit: integer('effective_output_limit'),
    reasoningOutputTokens: integer('reasoning_output_tokens'),
    failureDetail: text('failure_detail', {
      enum: ['repeat-after-healthy-probe'],
    }),
  },
  (t) => [
    check(
      'ai_usage_attempt',
      sql`(${t.attemptKind} = 'job' AND ${t.jobId} IS NOT NULL) OR (${t.attemptKind} IN ('maintenance', 'probe') AND ${t.jobId} IS NULL)`,
    ),
    check('ai_usage_task', enumCheck(t.task, tasks)),
    check('ai_usage_outcome', enumCheck(t.outcome, outcomes)),
    check('ai_usage_cost', enumCheck(t.costKind, costKinds)),
    check('ai_usage_failure_class', enumCheck(t.failureClass, failureClasses)),
    check(
      'ai_usage_invalid_output_reason',
      enumCheck(t.invalidOutputReason, invalidOutputReasons),
    ),
    check(
      'ai_usage_http_status',
      sql`typeof(${t.httpStatus}) = 'integer' AND ${t.httpStatus} BETWEEN 100 AND 599 OR ${t.httpStatus} IS NULL`,
    ),
    check(
      'ai_usage_diagnostic_counters',
      sql`
      (${t.retryAfterMs} IS NULL OR typeof(${t.retryAfterMs}) = 'integer' AND ${t.retryAfterMs} >= 0)
      AND (${t.effectiveOutputLimit} IS NULL OR typeof(${t.effectiveOutputLimit}) = 'integer' AND ${t.effectiveOutputLimit} >= 0)
      AND (${t.reasoningOutputTokens} IS NULL OR typeof(${t.reasoningOutputTokens}) = 'integer' AND ${t.reasoningOutputTokens} >= 0)`,
    ),
    check(
      'ai_usage_failure_detail',
      sql`${t.failureDetail} = 'repeat-after-healthy-probe'`,
    ),
    index('ai_usage_truncations')
      .on(t.revisionId)
      .where(sql`${t.invalidOutputReason} = 'truncated'`),
    index('ai_usage_time_task').on(t.startedAtMs, t.task),
    index('ai_usage_time_revision').on(t.startedAtMs, t.revisionId),
    index('ai_usage_job').on(t.jobId),
  ],
);

export type BasisReference = { id: string; logicalKey: string };
const operations = ['language', 'embedding'] as const;

export const aiEndpointRuntime = sqliteTable(
  'ai_endpoint_runtime',
  {
    endpointId: text('endpoint_id')
      .primaryKey()
      .references(() => aiEndpoints.id, { onDelete: 'restrict' }),
    binding: text().notNull(),
    endpointVersion: integer('endpoint_version').notNull(),
    credentialVersion: integer('credential_version'),
    generation: integer().notNull(),
    state: text({ enum: ['ready', 'paused', 'checking'] }).notNull(),
    failureClass: text('failure_class', { enum: runtimeFailureClasses }),
    httpStatus: integer('http_status'),
    providerErrorCode: text('provider_error_code'),
    sinceMs: integer('since_ms'),
    lastFailureMs: integer('last_failure_ms'),
    revisionId: text('revision_id').notNull(),
    task: text({ enum: tasks }).notNull(),
    operation: text({ enum: operations }).notNull(),
    delayMs: integer('delay_ms').notNull(),
    nextCheckAtMs: integer('next_check_at_ms'),
    recoveredAtMs: integer('recovered_at_ms'),
    trigger: text({ mode: 'json' }).$type<BasisReference>(),
    streaks: text({ mode: 'json' }).$type<
      Partial<Record<(typeof operations)[number], BasisReference[]>>
    >(),
  },
  (t) => [
    check(
      'ai_runtime_state',
      enumCheck(t.state, ['ready', 'paused', 'checking']),
    ),
    check(
      'ai_runtime_failure',
      enumCheck(t.failureClass, runtimeFailureClasses),
    ),
    check('ai_runtime_task', enumCheck(t.task, tasks)),
    check('ai_runtime_operation', enumCheck(t.operation, operations)),
  ],
);

const stopReasons = [
  ...invalidOutputReasons,
  'request-rejected',
  'budget-held',
] as const;
const ambiguityStates = ['waiting', 'allowed', 'spent', 'terminal'] as const;

export const aiCallIntents = sqliteTable(
  'ai_call_intents',
  {
    callId: text('call_id').primaryKey(),
    endpointId: text('endpoint_id').notNull(),
    endpointVersion: integer('endpoint_version').notNull(),
    credentialVersion: integer('credential_version'),
    binding: text().notNull(),
    generation: integer().notNull(),
    revisionId: text('revision_id').notNull(),
    task: text({ enum: tasks }).notNull(),
    operation: text({ enum: operations }).notNull(),
    basisId: text('basis_id'),
    deadlineMs: integer('deadline_ms').notNull(),
    recheckAtMs: integer('recheck_at_ms'),
    headroomWait: integer('headroom_wait', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (t) => [
    index('ai_call_deadline').on(t.deadlineMs, t.callId),
    index('ai_call_basis').on(t.basisId, t.deadlineMs, t.callId),
    index('ai_call_binding_deadline').on(
      t.binding,
      t.operation,
      t.deadlineMs,
      t.callId,
    ),
    index('ai_call_endpoint_recheck')
      .on(t.endpointId, t.recheckAtMs)
      .where(sql`${t.recheckAtMs} IS NOT NULL`),
    check('ai_call_task', enumCheck(t.task, tasks)),
    check('ai_call_operation', enumCheck(t.operation, operations)),
  ],
);

export const aiLegacyHolds = sqliteTable(
  'ai_legacy_holds',
  {
    logicalKey: text('logical_key').notNull(),
    jobKey: text('job_key').notNull(),
    jobId: integer('job_id').notNull(),
    task: text({ enum: tasks }).notNull(),
    revisionId: text('revision_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.task, t.logicalKey, t.jobKey] }),
    index('ai_legacy_hold_job_revision').on(t.jobKey, t.revisionId),
    check('ai_legacy_hold_task', enumCheck(t.task, tasks)),
  ],
);
export const aiInputBudgets = sqliteTable(
  'ai_input_budgets',
  {
    id: text().primaryKey(),
    logicalKey: text('logical_key').notNull(),
    jobKey: text('job_key').notNull(),
    task: text({ enum: tasks }).notNull(),
    revisionId: text('revision_id').notNull(),
    spaceId: text('space_id'),
    reservations: integer().notNull(),
    stop: text({ enum: stopReasons }),
    recoveryBinding: text('recovery_binding'),
    recoveryGeneration: integer('recovery_generation'),
    ambiguousFailures: integer('ambiguous_failures').notNull().default(0),
    ambiguity: text({ enum: ambiguityStates }),
    ambiguityBinding: text('ambiguity_binding'),
    ambiguityOperation: text('ambiguity_operation', { enum: operations }),
    ambiguityAfter: integer('ambiguity_after'),
  },
  (t) => [
    check('ai_input_task', enumCheck(t.task, tasks)),
    check('ai_input_stop', enumCheck(t.stop, stopReasons)),
    check(
      'ai_input_reservations',
      sql`typeof(${t.reservations}) = 'integer' AND ${t.reservations} BETWEEN 0 AND 3`,
    ),
    check('ai_input_ambiguity', enumCheck(t.ambiguity, ambiguityStates)),
    check(
      'ai_input_ambiguity_operation',
      enumCheck(t.ambiguityOperation, operations),
    ),
    index('ai_input_logical_key').on(t.logicalKey),
    index('ai_input_revision').on(t.revisionId),
    index('ai_input_space').on(t.spaceId),
    index('ai_input_recovery_binding').on(t.recoveryBinding),
    index('ai_input_ambiguity_wait').on(
      t.ambiguityBinding,
      t.ambiguityOperation,
      t.ambiguity,
      t.ambiguityAfter,
      t.id,
    ),
    index('ai_input_ambiguity_counts').on(
      t.revisionId,
      t.task,
      t.ambiguity,
      t.logicalKey,
    ),
  ],
);
