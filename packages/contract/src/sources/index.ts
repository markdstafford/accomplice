import { z } from 'zod';
import { identifier } from '../service.js';

export const slackCreateAppUrl = 'https://api.slack.com/apps';
export const timestamp = z.int().nonnegative();
const text = z.string().min(1);
const scope = z.string().regex(/^[a-z][a-z0-9_.:-]{0,63}$/);
export const scopeList = z
  .array(scope)
  .refine((values) =>
    values.every((value, i) => i === 0 || values[i - 1]! < value),
  );
export const accessIssue = z
  .strictObject({
    code: z.enum([
      'invalid-token',
      'wrong-token-type',
      'missing-scopes',
      'token-revoked',
      'socket-mode-disabled',
      'workspace-mismatch',
    ]),
    credentialRole: z.enum(['user', 'app']).optional(),
    missingScopes: scopeList.optional(),
  })
  .refine((issue) =>
    issue.code === 'missing-scopes'
      ? !!issue.missingScopes?.length
      : issue.missingScopes === undefined,
  );
export const validationNotice = z.strictObject({
  code: z.literal('slack-unreachable'),
  retryAt: timestamp.optional(),
});
export const rateLimitDelay = z.strictObject({
  retryAt: timestamp,
  reason: text,
});
export const liveCoverage = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not-started') }),
  z.strictObject({ status: z.literal('current'), since: timestamp }),
  z.strictObject({ status: z.literal('behind'), reason: text }),
  z.strictObject({
    status: z.literal('needs-attention'),
    reason: text,
    action: text,
  }),
]);
const period = z
  .strictObject({ from: timestamp, to: timestamp })
  .refine(({ from, to }) => from <= to);
export const historyCoverage = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not-started') }),
  z
    .strictObject({
      status: z.literal('loading'),
      completed: z.int().nonnegative(),
      unit: text,
      total: z.int().nonnegative().optional(),
      oldestCoveredAt: timestamp.nullable(),
    })
    .refine(
      ({ completed, total }) => total === undefined || completed <= total,
    ),
  z.strictObject({ status: z.literal('complete'), period }),
  z.strictObject({
    status: z.literal('limited'),
    limits: z
      .array(
        z.union([
          z.strictObject({ period, description: text }),
          z.strictObject({ changeKind: text, description: text }),
        ]),
      )
      .min(1),
  }),
]);
export const coverageLimit = z.strictObject({
  kind: z.enum([
    'gap-history-scan-only',
    'older-thread-replies',
    'gap-edits-deletions',
    'gap-read-limited',
    'gap-activities',
    'initial-thread-discovery',
  ]),
  period,
  description: text,
});
const sampledCoverage = z.strictObject({
  phase: z.enum([
    'not-started',
    'queued',
    'running',
    'delayed',
    'partial',
    'complete',
  ]),
  checked: period.nullable(),
  selected: z.int().nonnegative(),
});
export const slackReconciliationStatus = z.strictObject({
  socket: z.enum(['connected', 'disconnected']),
  opening: timestamp.nullable(),
  lastAcceptedEvent: timestamp.nullable(),
  gap: z
    .strictObject({
      from: timestamp,
      to: timestamp.nullable(),
      pending: z.boolean(),
    })
    .refine(({ from, to }) => to === null || from <= to)
    .nullable(),
  recent: z.strictObject({
    phase: z.enum([
      'not-started',
      'queued',
      'running',
      'delayed',
      'checked',
      'partial',
      'unavailable',
    ]),
    successorPending: z.boolean(),
    checked: period
      .safeExtend({
        scope: z.enum(['all-known-eligible', 'partial']),
        places: z.int().positive(),
      })
      .nullable(),
    discovery: z.enum(['not-started', 'pending', 'complete', 'partial']),
    outstandingPlaces: z.int().nonnegative(),
    oldestPendingAt: timestamp.nullable(),
    olderHistoryUnknown: z.boolean(),
    intervals: z
      .array(
        period.safeExtend({
          reason: z.enum([
            'pending',
            'access',
            'provider-limit',
            'pagination',
            'retry',
            'uncertain',
          ]),
          retryAt: timestamp.optional(),
        }),
      )
      .max(8),
    retryAt: timestamp.optional(),
  }),
  older: z.strictObject({ edits: sampledCoverage, replies: sampledCoverage }),
  deletionRecovery: z.literal('unsupported'),
  recovered: z.strictObject({ count: z.int().nonnegative(), since: timestamp }),
});
export type SlackReconciliationStatus = z.infer<
  typeof slackReconciliationStatus
>;
export const sourceSyncResult = z.strictObject({
  outcome: z.enum(['queued', 'joined']),
});

export const sourceHealth = z.strictObject({
  reconciliation: slackReconciliationStatus.optional(),
  accessCheckPending: z.boolean().optional(),
  conversationCheckPending: z.boolean().optional(),
  coverageLimits: z.array(coverageLimit).optional(),
  live: liveCoverage,
  history: historyCoverage,
  accessIssue: accessIssue.nullable(),
  validationNotice: validationNotice.nullable(),
  rateLimitDelay: rateLimitDelay.nullable(),
  updatedAt: timestamp,
});

export const slackIdentity = z.strictObject({
  workspaceId: identifier,
  workspaceName: text.max(256),
  workspaceDomain: identifier,
  slackUserId: identifier,
  slackUserDisplayName: text.max(256).nullable(),
  appId: identifier,
  grantedScopes: scopeList,
});
export const source = slackIdentity.extend({
  id: identifier,
  kind: z.literal('slack'),
  displayName: text.max(256),
  status: z.enum(['connected', 'disconnected']),
  createdAt: timestamp,
  lastValidatedAt: timestamp,
  health: sourceHealth,
  canReplaceCredentials: z.boolean(),
  canForgetSetup: z.boolean(),
});

export const sourceIdParams = z.strictObject({ id: identifier });
export const sourceList = z.strictObject({ sources: z.array(source).max(1) });
export const sourceResult = z.strictObject({ source });
export const slackSetup = z.strictObject({
  manifest: text,
  scopeExplanations: z.array(z.strictObject({ scope, description: text })),
  createAppUrl: z.literal(slackCreateAppUrl),
});
const credential = z.string().min(1).max(4096).meta({ writeOnly: true });
export const slackTokens = z.strictObject({
  userToken: credential,
  appToken: credential,
  sourceId: identifier.optional(),
});
export const slackSubmitResult = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('connected'), source }),
  z.strictObject({ outcome: z.literal('needs-attention'), issue: accessIssue }),
  z.strictObject({
    outcome: z.literal('check-deferred'),
    notice: validationNotice,
  }),
]);

export type Source = z.infer<typeof source>;
export type SourceHealth = z.infer<typeof sourceHealth>;
export type SlackIdentity = z.infer<typeof slackIdentity>;
export type SlackSetup = z.infer<typeof slackSetup>;
export type SlackTokens = z.infer<typeof slackTokens>;
export type AccessIssue = z.infer<typeof accessIssue>;
export type ValidationNotice = z.infer<typeof validationNotice>;
export type RateLimitDelay = z.infer<typeof rateLimitDelay>;
export type SlackCheck =
  | { outcome: 'verified'; identity: SlackIdentity }
  | { outcome: 'needs-attention'; issue: AccessIssue }
  | {
      outcome: 'check-deferred';
      notice: ValidationNotice;
      rateLimited?: boolean;
    };

export function accessGuidance(issue: AccessIssue): {
  reason: string;
  action: string;
} {
  switch (issue.code) {
    case 'invalid-token':
      return {
        reason: 'Slack access is invalid',
        action: 'Enter a new credential pair from your Slack app.',
      };
    case 'token-revoked':
      return {
        reason: 'access expired',
        action: 'Reinstall the Slack app and replace its credentials.',
      };
    case 'wrong-token-type':
      return issue.credentialRole === 'app'
        ? {
            reason: 'wrong app credential type',
            action:
              'Use an app-level token from Basic Information in your Slack app.',
          }
        : {
            reason: 'wrong user credential type',
            action:
              'Use the User OAuth Token from OAuth & Permissions in your Slack app.',
          };
    case 'missing-scopes':
      return issue.credentialRole === 'app'
        ? {
            reason: 'missing: connections:write',
            action: 'Create an app-level token with connections:write.',
          }
        : {
            reason: `reinstall the app with the current manifest (missing: ${issue.missingScopes?.join(', ')})`,
            action: 'Copy the current manifest and reinstall your Slack app.',
          };
    case 'socket-mode-disabled':
      return {
        reason: 'Socket Mode is off',
        action:
          'Enable Socket Mode or recreate the app with the current manifest.',
      };
    case 'workspace-mismatch':
      return {
        reason: 'the workspace, account, or app did not match',
        action:
          'Use credentials from the same Slack app for the intended workspace and account.',
      };
  }
}
