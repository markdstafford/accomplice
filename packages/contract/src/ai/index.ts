import { z } from 'zod';

// Mirrored from the service catalog. The wire package cannot depend on service code.
export const aiTasks = [
  'grouping-judge',
  'conversation-properties',
  'conversation-summary',
  'outcome-evidence',
  'topic-assignment',
  'attention',
  'embedding',
] as const;
export const aiTask = z.enum(aiTasks);
export const aiKind = z.enum(['language', 'embedding']);
export const aiProtocol = z.enum(['anthropic-messages', 'openai-compatible']);
export const aiReason = z.enum([
  'missing-credential',
  'choose-model',
  'unchecked',
  'unauthorized',
  'unreachable',
  'model-unavailable',
  'operation-unsupported',
  'invalid-settings',
  'runtime-unavailable',
  'model-file-missing',
]);
const setupStatus = z.enum(['unchecked', 'valid', 'invalid', 'missing']);
const modelStatus = z.enum([...setupStatus.options, 'pending-download']);
const readinessStatus = z.enum([
  'ready',
  'needs-setup',
  'invalid',
  'pending-download',
]);
const name = z.string().trim().min(1).max(256);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const version = z.int().positive();
const time = z.int().nonnegative();

export const aiCheckKinds = [
  'new-requests',
  'answered-requests',
  'attention',
  'grouping',
  'search',
  'topics',
  'details',
  'summary',
  'outcome',
] as const;
const aiCheckKind = z.enum(aiCheckKinds);
export type AiCheckKind = z.infer<typeof aiCheckKind>;

const aiIncompleteReason = z.enum([
  'connection',
  'timeout',
  'interrupted',
  'service-stopped',
  'team-permission',
  'storage',
  'quota',
  'rate-limited',
  'key',
  'settings',
  'rejected',
  'unreadable',
  'refusal',
  'input-too-long',
  'truncated',
  'session',
  'team-review',
  'attempts-used-up',
]);
const aiIncompleteStatus = z.strictObject({
  reason: aiIncompleteReason,
  condition: z.enum([
    'soon',
    'dated',
    'diagnostic',
    'provider',
    'stopped',
    'storage',
    'team-review',
  ]),
  retryAtMs: time.nullable(),
  team: z.boolean(),
});
export const aiIncompleteCheck = aiIncompleteStatus.extend({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  check: aiCheckKind,
  conversation: z.strictObject({ id, label: name }),
});
export const aiIncompleteChecksQuery = z.strictObject({
  after: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]|1[0-9]|2[0-5])$/)
    .optional(),
});
export const aiIncompleteChecks = z.strictObject({
  items: z.array(aiIncompleteCheck).max(25),
  next: z.string().nullable(),
  other: z.array(
    aiIncompleteStatus.extend({
      check: z.enum(['grouping', 'search', 'topics']),
    }),
  ),
});
export type AiIncompleteCheck = z.infer<typeof aiIncompleteCheck>;

const confirmation = z.string().regex(/^[a-f0-9]{64}$/);
const secret = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const positiveQuery = z.string().regex(/^[1-9][0-9]{0,14}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
export const aiIdParams = z.strictObject({ id });
export const aiTaskParams = z.strictObject({ task: aiTask });
export const aiItems = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item) });
export const createCredentialBody = z.strictObject({ name, secret });
export const updateCredentialBody = z.strictObject({
  name,
  expectedVersion: version,
  secret: secret.optional(),
});
export const aiCredential = z.strictObject({
  id,
  name,
  version,
  keyPresent: z.boolean(),
  check: z.strictObject({ status: setupStatus, checkedAt: time.nullable() }),
});
const destination = z.strictObject({
  protocol: aiProtocol,
  baseAddress: z.string().trim().min(1).max(2048),
  credentialId: id.nullable(),
  allowInsecureLoopback: z.boolean(),
});
export const createEndpointBody = destination.extend({
  name,
  allowInsecureLoopback: z.boolean().optional(),
});
export const updateEndpointBody = createEndpointBody.extend({
  expectedVersion: version,
  embeddingConfirmation: confirmation.optional(),
});
const endpointCheck = z.strictObject({
  status: setupStatus,
  reason: aiReason.nullable(),
  checkedAt: time.nullable(),
});
export const aiEndpoint = destination.extend({
  id,
  name,
  version,
  check: endpointCheck,
});
export const aiRuntime = z.strictObject({
  state: z.enum(['paused', 'checking']),
  failureClass: z.enum([
    'quota',
    'unauthorized',
    'rate-limited',
    'server-error',
    'network',
    'provider-rejected',
    'storage',
  ]),
  sinceMs: time,
  nextCheckAtMs: time.nullable(),
});
export const aiEndpointRead = aiEndpoint.extend({
  catchingUp: z.boolean().optional(),
  runtime: aiRuntime.nullable(),
});
export const aiEndpointTest = z.strictObject({
  endpointId: id,
  checkedAt: time,
  connection: endpointCheck.extend({
    auth: z.enum(['unverified', 'verified', 'not-applicable', 'rejected']),
  }),
  profiles: z.array(
    endpointCheck.extend({
      revisionId: id,
      status: modelStatus,
      modelVerified: z.boolean(),
    }),
  ),
});
const remote = z.strictObject({
  kind: z.literal('remote'),
  endpointId: id,
  pinnedModelVersion: name.optional(),
});
const local = z.strictObject({
  kind: z.literal('local'),
  runtime: z.literal('node-llama-cpp'),
  fileName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}\.gguf$/),
  checksum: z.string().regex(/^(sha256:[a-f0-9]{64}|owner-pending-checksum)$/),
});
const languageSettings = z.strictObject({
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  thinking: z.literal('adaptive').optional(),
  maxOutputTokens: version.optional(),
});
const embeddingSettings = z.strictObject({
  dimension: version,
  unitRecipeId: name,
  topicRecipeId: name,
});
const subscriptionTarget = z.strictObject({
  kind: z.literal('subscription'),
  connectionId: z.literal('claude-team'),
  bindingRevision: version,
});
const language = z.strictObject({
  name,
  model: name,
  kind: z.literal('language'),
  target: z.union([
    remote.omit({ pinnedModelVersion: true }),
    subscriptionTarget,
  ]),
  settings: languageSettings,
});
const embedding = z.strictObject({
  name,
  model: name,
  kind: z.literal('embedding'),
  target: z.union([remote, local]),
  settings: embeddingSettings,
});
export const createProfileBody = z.discriminatedUnion('kind', [
  language,
  embedding,
]);
const profileGuard = {
  expectedRevisionId: id,
  embeddingConfirmation: confirmation.optional(),
};
export const updateProfileBody = z.discriminatedUnion('kind', [
  language.extend(profileGuard),
  embedding.extend(profileGuard),
]);
const remoteSnapshot = remote.extend(destination.shape);
const revisionBase = {
  id,
  profileId: id,
  revisionNumber: version,
  name,
  createdAtMs: time,
  model: name,
};
export const aiRevision = z.union([
  z.strictObject({
    ...revisionBase,
    target: remoteSnapshot,
    settings: languageSettings,
  }),
  z.strictObject({
    ...revisionBase,
    target: z.union([remoteSnapshot, local]),
    settings: embeddingSettings,
  }),
]);
export const aiHistoryQuery = z.strictObject({
  beforeRevision: positiveQuery.optional(),
  limit: positiveQuery.refine((value) => Number(value) <= 100).optional(),
});
export const aiHistory = z.strictObject({
  items: z.array(aiRevision),
  nextBeforeRevision: version.nullable(),
});
const readiness = z.strictObject({
  status: readinessStatus,
  reason: z.enum([...aiReason.options, 'credential-unavailable']).nullable(),
});
export const aiReadiness = readiness.extend({ task: aiTask });
export const aiRoute = aiReadiness.extend({
  profileId: id,
  revisionId: id,
  version,
});
export const aiReadinessRead = aiReadiness.extend({
  runtime: aiRuntime.nullable(),
});
export const aiRouteRead = aiRoute.extend({
  catchingUp: z.boolean().optional(),
  runtime: aiRuntime.nullable(),
  outputWarning: z
    .strictObject({
      limit: version,
      needed: version,
      reasoningCounts: z.boolean(),
      truncatedCalls: time,
    })
    .nullable(),
});
export const aiProfile = z.strictObject({
  id,
  kind: aiKind,
  current: aiRevision,
  check: readiness.extend({
    checkedAt: time.nullable(),
    modelVerified: z.boolean(),
  }),
});
export const aiExtendedRevision = z.union([
  aiRevision,
  z.strictObject({
    ...revisionBase,
    target: subscriptionTarget,
    settings: languageSettings,
  }),
]);
export const aiExtendedProfile = aiProfile.extend({
  current: aiExtendedRevision,
});
export const aiExtendedHistory = aiHistory.extend({
  items: z.array(aiExtendedRevision),
});
export const updateRouteBody = z.strictObject({
  profileId: id,
  expectedVersion: version,
  embeddingConfirmation: confirmation.optional(),
});
export const aiSpace = z.strictObject({
  id,
  definingRevisionId: id,
  createdAtMs: time,
  status: z.enum(['serving', 'building', 'discarded', 'retired']),
});
const instant = z.iso.datetime();
export const aiUsageQuery = z
  .strictObject({
    from: instant,
    to: instant,
    groupBy: z.enum(['task', 'profileRevision']),
  })
  .refine((q) => Date.parse(q.from) < Date.parse(q.to));
const counters = z.strictObject({
  input: time,
  output: time,
  cacheRead: time,
  cacheWrite: time,
});
const totals = z.array(z.strictObject({ amount: time, currency }));
export const aiUsageGroup = z.strictObject({
  id,
  profileRevision: z
    .strictObject({ profileId: id, name, model: name, revisionNumber: version })
    .optional(),
  calls: time,
  tokens: counters,
  missing: counters,
  reported: totals,
  estimated: totals,
  unknownCost: time,
  team: z
    .strictObject({
      reservations: time,
      submissions: time,
      indeterminate: time,
      continued: time,
      unknownContinuation: time,
      missingEstimate: time,
      listPrice: totals,
    })
    .optional(),
  localZero: time,
});
export const aiEmbeddingConflict = z.strictObject({
  code: z.literal('ai_embedding_confirmation_required'),
  message: z.string(),
  impact: z.strictObject({
    kind: z.enum(['start-build', 'cancel-build']),
    servingSpaceId: id.nullable(),
    buildingSpaceId: id.nullable(),
    profileId: id,
    model: name,
  }),
  embeddingConfirmation: confirmation,
});
export type AiEmbeddingConflict = z.infer<typeof aiEmbeddingConflict>;
const legacyDownload = z.strictObject({
  state: z.enum([
    'not-started',
    'downloading',
    'verifying',
    'verified',
    'retrying',
    'failed',
  ]),
  bytesReceived: time,
  totalBytes: time.nullable(),
  reason: z
    .enum([
      'transport',
      'checksum-mismatch',
      'runtime-unavailable',
      'dimension-mismatch',
      'storage',
    ])
    .nullable(),
});
export const aiEmbeddingsStatus = z.strictObject({
  download: legacyDownload,
  serving: z
    .strictObject({
      spaceId: id,
      profileId: id,
      model: name,
      available: z.boolean(),
    })
    .nullable(),
  pendingReason: z
    .enum(['no-serving-space', 'serving-profile-unavailable'])
    .nullable(),
  rebuild: z
    .strictObject({
      spaceId: id,
      profileId: id,
      model: name,
      phase: z.enum(['enumerating', 'reconciling', 'catching-up']),
      covered: time,
      remaining: time.nullable(),
      throughPosition: time.nullable(),
    })
    .nullable(),
});
export const aiEmbeddingsStatusQuery = z.strictObject({
  detail: z.literal('progress').optional(),
});
export const aiEmbeddingsProgress = aiEmbeddingsStatus.extend({
  download: legacyDownload.extend({
    bytesPerSecond: z.number().nonnegative().nullable(),
    reason: legacyDownload.shape.reason
      .unwrap()
      .or(z.literal('insufficient-space'))
      .nullable(),
  }),
});
export type AiEmbeddingsProgress = z.infer<typeof aiEmbeddingsProgress>;

export function projectAiEmbeddingsStatus(
  snapshot: AiEmbeddingsProgress,
): AiEmbeddingsStatus {
  const { bytesReceived, totalBytes, state, reason } = snapshot.download;
  return {
    ...snapshot,
    download: {
      bytesReceived,
      totalBytes,
      state,
      reason: reason === 'insufficient-space' ? 'storage' : reason,
    },
  };
}

export type AiEmbeddingsStatus = z.infer<typeof aiEmbeddingsStatus>;
export type AiTask = z.infer<typeof aiTask>;

export const aiSubscriptionSelection = z.strictObject({
  task: aiTask.exclude(['embedding']),
  revisionId: id,
  routeVersion: version,
});
const selections = z
  .array(aiSubscriptionSelection)
  .min(1)
  .max(6)
  .refine(
    (items) => new Set(items.map((item) => item.task)).size === items.length,
  );
const source = z.enum(['workspace-admin', 'quota-settings']);
const policy = z.strictObject({
  permissionSource: z.enum(['workspace-admin', 'workspace-policy']),
  permissionObservedAt: time,
  observedAt: time,
  source,
  permission: z.boolean(),
  allowance: z.enum(['available', 'unavailable', 'unknown']),
  extraUsage: z.enum(['disabled', 'enabled', 'unknown']),
  usesCredits: z.boolean().nullable(),
});
const expected = { expectedVersion: time };
const scope = { binding: version, evidence: time, selections };
const category = z.enum(['charged', 'unknown']);
export const aiSubscriptionAction = z.discriminatedUnion('action', [
  z.strictObject({ ...expected, action: z.literal('check') }),
  z.strictObject({ ...expected, action: z.literal('select'), model: name }),
  z.strictObject({
    ...expected,
    action: z.literal('attest'),
    binding: version,
    policy,
  }),
  z.strictObject({
    ...expected,
    ...scope,
    action: z.literal('authorize'),
    category,
    expiresAt: time,
  }),
  z.strictObject({ ...expected, ...scope, action: z.literal('enable') }),
  z.strictObject({
    ...expected,
    ...scope,
    action: z.literal('resume'),
    pauseGeneration: version,
    acknowledgeHold: z.boolean().optional(),
  }),
  z.strictObject({
    ...expected,
    action: z.literal('record-quota-recovery'),
    binding: version,
    pauseGeneration: version,
    source,
    observedAt: time,
    observation: z.enum(['reset', 'available']),
    noBillingChange: z.literal(true),
  }),
  z.strictObject({ ...expected, action: z.literal('disable') }),
  z.strictObject({ ...expected, action: z.literal('disconnect') }),
]);
export const aiSubscriptionState = z.strictObject({
  catchingUp: z.boolean().optional(),
  version: time,
  evidence: time,
  availability: z
    .strictObject({
      reason: z.enum(['session', 'quota', 'storage']),
      nextCheckAt: time.nullable(),
    })
    .optional(),
  status: z.enum([
    'not-connected',
    'dispatch-off',
    'ready-to-enable',
    'enabled',
    'paused',
  ]),
  candidate: z
    .strictObject({
      label: name,
      models: z.array(name),
      code: name,
      sdk: name,
    })
    .nullable(),
  checkedAt: time.nullable(),
  binding: z
    .strictObject({
      revision: version,
      label: name,
      model: name,
      code: name,
      sdk: name,
    })
    .nullable(),
  billing: z.enum(['included', 'charged', 'unknown']),
  policyStatus: z.enum([
    'missing',
    'mismatched',
    'expired',
    'denied',
    'current',
  ]),
  policy: policy
    .extend({ owner: z.literal('owner'), binding: version, expiresAt: time })
    .nullable(),
  authorized: z
    .strictObject({ category, selections, expiresAt: time })
    .nullable(),
  enabled: z.array(aiSubscriptionSelection),
  pause: z
    .strictObject({
      reason: z.enum([
        'permission',
        'runtime',
        'quota',
        'billing',
        'pre-send',
        'ambiguous',
        'restart',
      ]),
      generation: version,
      at: time,
      independentReview: z.boolean(),
    })
    .nullable(),
  routes: z.array(
    aiSubscriptionSelection.extend({
      profileName: name,
      compatible: z.array(z.string()),
      unavailable: z.array(z.string()),
      reason: z
        .enum(['binding', 'isolation', 'controls', 'settings'])
        .nullable(),
    }),
  ),
});
export type AiSubscriptionAction = z.infer<typeof aiSubscriptionAction>;
export type AiSubscriptionState = z.infer<typeof aiSubscriptionState>;
