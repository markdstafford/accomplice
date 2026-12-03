import { eq } from 'drizzle-orm';
import {
  accessGuidance,
  rateLimitDelay,
  sourceHealth,
  type SlackCheck,
  type SourceHealth,
  type RateLimitDelay,
} from '@accomplice/contract';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { sourceHealthRows } from './schema.js';

export type PersistedHealth = SourceHealth & {
  connectorRateLimitDelay: RateLimitDelay | null;
};

export function initialHealth(now: number): PersistedHealth {
  return {
    live: { status: 'not-started' },
    history: { status: 'not-started' },
    accessIssue: null,
    validationNotice: null,
    rateLimitDelay: null,
    connectorRateLimitDelay: null,
    updatedAt: now,
  };
}

export function readHealth(
  db: ReadDatabase,
  sourceId: string,
): PersistedHealth | undefined {
  const row = db
    .select({
      accessCheckPending: sourceHealthRows.accessCheckPending,
      conversationCheckPending: sourceHealthRows.conversationCheckPending,
      coverageLimits: sourceHealthRows.coverageLimits,
      live: sourceHealthRows.live,
      history: sourceHealthRows.history,
      accessIssue: sourceHealthRows.accessIssue,
      validationNotice: sourceHealthRows.validationNotice,
      rateLimitDelay: sourceHealthRows.rateLimitDelay,
      connectorRateLimitDelay: sourceHealthRows.connectorRateLimitDelay,
      updatedAt: sourceHealthRows.updatedAt,
    })
    .from(sourceHealthRows)
    .where(eq(sourceHealthRows.sourceId, sourceId))
    .get();
  if (!row) return;
  const {
    connectorRateLimitDelay,
    accessCheckPending,
    conversationCheckPending,
    coverageLimits,
    ...health
  } = row;
  return {
    ...sourceHealth.parse({
      ...health,
      ...(accessCheckPending ? { accessCheckPending: true } : {}),
      ...(conversationCheckPending ? { conversationCheckPending: true } : {}),
      ...(coverageLimits ? { coverageLimits } : {}),
    }),
    connectorRateLimitDelay: rateLimitDelay
      .nullable()
      .parse(connectorRateLimitDelay),
  };
}

export function clearedValidation(health: PersistedHealth): PersistedHealth {
  return {
    ...health,
    accessIssue: null,
    validationNotice: null,
    rateLimitDelay: null,
  };
}

export function checkedHealth(
  health: PersistedHealth,
  check: SlackCheck,
): PersistedHealth {
  if (check.outcome === 'verified') return clearedValidation(health);
  if (check.outcome === 'needs-attention')
    return { ...clearedValidation(health), accessIssue: check.issue };
  return {
    ...health,
    validationNotice: check.notice,
    rateLimitDelay:
      check.notice.retryAt === undefined
        ? null
        : {
            retryAt: check.notice.retryAt,
            reason: 'Slack limited how often access can be checked.',
          },
  };
}

export function projectHealth(
  { connectorRateLimitDelay, ...health }: PersistedHealth,
  now: number,
): SourceHealth {
  const deadline = [
    health.rateLimitDelay,
    connectorRateLimitDelay,
  ].reduce<RateLimitDelay | null>(
    (latest, delay) =>
      delay &&
      delay.retryAt > now &&
      (!latest || delay.retryAt > latest.retryAt)
        ? delay
        : latest,
    null,
  );
  return {
    ...health,
    // The notice can remain while the next check is pending, but an expired delay is not current.
    validationNotice: health.validationNotice && {
      code: health.validationNotice.code,
      ...(health.validationNotice.retryAt !== undefined &&
      health.validationNotice.retryAt > now
        ? { retryAt: health.validationNotice.retryAt }
        : {}),
    },
    rateLimitDelay: deadline,
    live: health.accessIssue
      ? { status: 'needs-attention', ...accessGuidance(health.accessIssue) }
      : health.live,
  };
}

/** All coverage, validation and ingestion-delay writers publish through this transaction. */
export function writeSourceHealth(
  tx: DatabaseTransaction,
  sourceId: string,
  health: PersistedHealth,
  now: number,
  options: { connectionChanged?: boolean; resnapshot?: boolean } = {},
): void {
  const previous = readHealth(tx.db, sourceId);
  const { connectorRateLimitDelay, ...validation } = health;
  const next = {
    ...sourceHealth.parse({ ...validation, updatedAt: now }),
    connectorRateLimitDelay: rateLimitDelay
      .nullable()
      .parse(connectorRateLimitDelay),
  };
  if (
    !options.connectionChanged &&
    !options.resnapshot &&
    previous &&
    JSON.stringify({ ...previous, updatedAt: now }) === JSON.stringify(next)
  )
    return;
  const stored = {
    ...next,
    accessCheckPending: next.accessCheckPending || null,
    conversationCheckPending: next.conversationCheckPending || null,
    coverageLimits: next.coverageLimits?.length ? next.coverageLimits : null,
  };
  tx.db
    .insert(sourceHealthRows)
    .values({ sourceId, ...stored })
    .onConflictDoUpdate({ target: sourceHealthRows.sourceId, set: stored })
    .run();
  tx.recordChange({
    kind: 'source-health-changed',
    ...(options.resnapshot ? { requiresResnapshot: true } : {}),
    subjectKind: 'source',
    viewHints: [],
    subjectId: sourceId,
    data: {},
  });
}
