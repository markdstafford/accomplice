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
const readinessStatus = z.enum([
  'ready',
  'needs-setup',
  'off',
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
/** The language steps behind each check. The owner chooses a model for each. */
export const aiCheckSteps = [
  { check: 'grouping', step: 'pair' },
  { check: 'grouping', step: 'split' },
  { check: 'grouping', step: 'cut-recheck' },
  { check: 'details', step: 'properties' },
  { check: 'summary', step: 'summary' },
  { check: 'outcome', step: 'evidence' },
  { check: 'topics', step: 'assignment' },
  { check: 'new-requests', step: 'generation' },
  { check: 'answered-requests', step: 'reply' },
  { check: 'attention', step: 'rules' },
] as const satisfies readonly { check: AiCheckKind; step: string }[];
const aiCheckStep = z.strictObject({
  check: aiCheckKind.exclude(['search']),
  step: z.enum(aiCheckSteps.map(({ step }) => step)),
});

const aiIncompleteReason = z.enum([
  'connection',
  'timeout',
  'interrupted',
  'service-stopped',
  'needs-setup',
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
  'send-unknown',
  'attempts-used-up',
  /** Not asked yet, only for want of room today. */
  'daily-limit',
]);
const aiIncompleteStatus = z.strictObject({
  reason: aiIncompleteReason,
  condition: z.enum([
    'soon',
    'dated',
    'diagnostic',
    'provider',
    /** Today's checks are used up. */
    'daily-limit',
    /** The owner has to review an earlier send on the connection. */
    'review',
    'stopped',
    'storage',
    'setup',
    'off',
  ]),
  retryAtMs: time.nullable(),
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

const secret = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const positiveQuery = z.string().regex(/^[1-9][0-9]{0,14}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
export const aiIdParams = z.strictObject({ id });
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
const readiness = z.strictObject({
  status: readinessStatus,
  reason: z.enum([...aiReason.options, 'credential-unavailable']).nullable(),
});
export const aiEndpointTest = z.strictObject({
  endpointId: id,
  checkedAt: time,
  connection: endpointCheck.extend({
    auth: z.enum(['unverified', 'verified', 'not-applicable', 'rejected']),
  }),
  profiles: z.array(
    readiness.extend({
      revisionId: id,
      checkedAt: time.nullable(),
      modelVerified: z.boolean(),
    }),
  ),
});
const onConnection = z.strictObject({
  kind: z.literal('remote'),
  connectionId: id,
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
const language = z.strictObject({
  name,
  model: name,
  kind: z.literal('language'),
  target: onConnection,
  settings: languageSettings,
});
export const createProfileBody = language;
export const updateProfileBody = language.extend({ expectedRevisionId: id });
// Targets saved before connections existed. They explain old results.
const historicalRemote = destination.extend({
  kind: z.literal('remote'),
  endpointId: id,
  pinnedModelVersion: name.optional(),
});
const historicalSubscription = z.strictObject({
  kind: z.literal('subscription'),
  connectionId: z.literal('claude-team'),
  bindingRevision: version,
});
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
    target: z.union([onConnection, historicalRemote, historicalSubscription]),
    settings: languageSettings,
  }),
  z.strictObject({
    ...revisionBase,
    target: z.union([historicalRemote, local]),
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
const runtime = {
  catchingUp: z.boolean().optional(),
  runtime: aiRuntime.nullable(),
};
export const aiReadiness = z.union([
  readiness.extend({ ...aiCheckStep.shape, ...runtime }),
  readiness.extend({
    check: z.literal('search'),
    step: z.literal('embedding'),
    ...runtime,
  }),
]);
/** Settings also asks how much work is waiting. Other readers don't. */
export const aiConnectionsQuery = z.strictObject({
  detail: z.literal('settings').optional(),
});
export const aiDailyCheckLimit = z.int().min(1).max(999_999_999);
export const aiConfiguration = z.strictObject({
  version,
  enabled: z.boolean(),
  mainProfileId: id.nullable(),
  /** Checks that all providers together may be asked in one local day. */
  dailyCheckLimit: aiDailyCheckLimit,
  checks: z.array(
    readiness.extend({
      ...aiCheckStep.shape,
      ...runtime,
      profileId: id.nullable(),
      followsMain: z.boolean(),
      outputWarning: z
        .strictObject({
          limit: version,
          needed: version,
          reasoningCounts: z.boolean(),
          truncatedCalls: time,
        })
        .nullable(),
    }),
  ),
});
export type AiConfiguration = z.infer<typeof aiConfiguration>;
export const updateConfigurationBody = z.strictObject({
  expectedVersion: version,
  /** The model every following check uses. Null clears it and turns AI off. */
  mainProfileId: id.nullable().optional(),
  enabled: z.boolean().optional(),
  dailyCheckLimit: aiDailyCheckLimit.optional(),
  /** A null profile makes the step follow the main model. */
  checks: z
    .array(aiCheckStep.extend({ profileId: id.nullable() }))
    .max(aiCheckSteps.length)
    .refine(
      (items) =>
        new Set(items.map(({ check, step }) => check + ':' + step)).size ===
        items.length,
    )
    .optional(),
});
const connectionReason = z.enum([
  'sign-in-required',
  'account-changed',
  'account-unverified',
  'allowance-reached',
  'not-responding',
  'version-unsupported',
  'isolation-unverified',
  'key-rejected',
  'review-required',
  'storage-unavailable',
  'key-missing',
  'rate-limited',
  'server-error',
  'provider-rejected',
  /** Its address or key was not verified, so its models can't be used yet. */
  'connection-unchecked',
]);
export const aiConnection = z.strictObject({
  id,
  kind: name,
  label: name,
  endpointId: id.nullable(),
  state: z.enum(['setup', 'active', 'disconnected']),
  billing: z.enum(['pay-as-you-go', 'subscription', 'unknown']),
  version,
  /** Without a list, the owner types the names of its models. */
  capabilities: z.strictObject({ listsModels: z.boolean() }),
  /** The signed-in account. An API provider has none. */
  account: name.nullable(),
  /** The last characters of the key in use, for one saved with a hint. */
  keyEnding: z.string().length(4).optional(),
  /** Why no check can use it now, and when it is looked at again. */
  reason: connectionReason.nullable(),
  /** The program version it needs, only while `version-unsupported` is why it
   * stopped or why its last sign-in failed. */
  requiredVersion: name.optional(),
  nextCheckAtMs: time.nullable(),
  /** What the stop named by `reason` needs. Null while it works. */
  health: z
    .strictObject({
      /** The owner has to act, or Accomplice keeps trying by itself. */
      disposition: z.enum(['owner', 'retrying']),
      checking: z.boolean(),
      /** AI is on and a check is set to use it, whatever its readiness. */
      usedByEnabledCheck: z.boolean(),
    })
    .nullable(),
  /** Only for `detail=settings`. Missing when it could not be counted. */
  waitingChecks: time.optional(),
  /** A send to review. It can end once the account has checked out again. */
  review: z.strictObject({ call: id, ready: z.boolean() }).nullable(),
  /** The attempt to sign in that is under way, or how the last one ended. */
  signIn: z
    .strictObject({
      attempt: id,
      state: z.enum([
        'waiting',
        'confirm',
        'timed-out',
        'failed',
        'already-connected',
      ]),
      expiresAtMs: time.nullable(),
      /** The different account that waits to be confirmed. */
      account: name.nullable(),
      reason: connectionReason.nullable(),
    })
    .nullable(),
});
/** Today's checks on all connections together. */
const aiDailyLimit = z.strictObject({
  /** AI is on. */
  enabled: z.boolean(),
  used: z.int().min(0),
  limit: aiDailyCheckLimit,
  reached: z.boolean(),
  resetAtMs: time,
  /** The date that `used` is for, in this time zone. */
  localDate: z.iso.date(),
  timeZone: z.string().min(1).max(128),
  /** How many checks one conversation takes on average. */
  checksPerConversation: z.number().positive(),
});
export const aiConnections = aiItems(aiConnection).extend({
  dailyLimit: aiDailyLimit,
  /** Only for `detail=settings`. Missing when it could not be counted. */
  waitingConversations: time.optional(),
});
export const createConnectionBody = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('claude-subscription'),
    name: name.optional(),
  }),
  /** An address with a new key, a saved one, or none. */
  destination
    .extend({
      kind: z.literal('api'),
      name,
      credentialId: id.nullable().optional(),
      allowInsecureLoopback: z.boolean().optional(),
      secret: secret.optional(),
    })
    .refine((body) => !body.secret || !body.credentialId),
]);
export const aiModelsQuery = z.strictObject({
  connection: id.optional(),
  after: z
    .string()
    .max(1024)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  limit: positiveQuery.refine((value) => Number(value) <= 100).optional(),
});
export const aiModels = z.strictObject({
  items: z
    .array(
      z.strictObject({
        connectionId: id,
        id: name,
        type: aiKind,
        /** Reported by the provider, or typed by the owner. */
        source: z.enum(['listed', 'typed']),
      }),
    )
    .max(100),
  next: z.string().nullable(),
  /** When each list was read. Null means there is none for the current key. */
  lists: z.array(
    z.strictObject({ connectionId: id, checkedAtMs: time.nullable() }),
  ),
});
export type AiModel = z.infer<typeof aiModels>['items'][number];
export const connectionActionBody = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('edit-typed-models'),
    expectedVersion: version,
    models: z.array(name).max(100),
  }),
  z.strictObject({
    action: z.literal('disconnect'),
    expectedVersion: version,
  }),
  /** Only this connection changes, even when others use the same saved key. */
  z.strictObject({
    action: z.literal('replace-key'),
    expectedVersion: version,
    secret,
  }),
  /** Open a browser to sign in. Poll the connection to follow it. */
  z.strictObject({
    action: z.enum(['start-sign-in', 'sign-in-again']),
    expectedVersion: version,
  }),
  z.strictObject({
    action: z.enum(['confirm-account', 'cancel-sign-in']),
    expectedVersion: version,
    attempt: id,
  }),
  /** Look at the provider or account again. This sends no prompt. */
  z.strictObject({
    action: z.literal('recheck'),
    expectedVersion: version,
  }),
  z.strictObject({
    action: z.literal('review-hold'),
    expectedVersion: version,
    call: id,
    acknowledge: z.literal(true),
  }),
]);
export const aiProfile = z.strictObject({
  id,
  kind: aiKind,
  current: aiRevision,
  check: readiness.extend({
    checkedAt: time.nullable(),
    modelVerified: z.boolean(),
  }),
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
  subscription: z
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
