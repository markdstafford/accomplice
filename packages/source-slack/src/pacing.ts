import { and, eq, gt, lte } from 'drizzle-orm';
import type { Jobs } from '@accomplice/jobs';
import {
  readHealth,
  readSlackSource,
  slackMethodDelays,
  slackObservations,
  writeSourceHealth,
  type SourceRecord,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { ReadMethod, SlackReadRequest } from './read.js';

// Internal customer-built Slack apps use the standard Web API tiers. Stay below
// Tier 3 (50+/min) and Tier 2 (20+/min) with a single token and one concurrent call.
const perMinute = {
  'emoji.list': 15,
  'team.profile.get': 15,
  'users.profile.get': 40,
  'users.conversations': 40,
  'users.list': 15,
  'search.messages': 15,
  'bots.info': 40,
  'conversations.history': 40,
  'conversations.replies': 40,
} satisfies Record<SlackReadRequest['method'], number>;
export const destination = (method: SlackReadRequest['method']) =>
  'slack.' + method;
export function registerPacing(jobs: Jobs, scale = 1) {
  // Only one Slack connection is supported; a shared local gate is conservative
  // across app replacement, while persisted Retry-After is app/workspace scoped.
  for (const method of Object.keys(perMinute) as (keyof typeof perMinute)[])
    jobs.defineDestination(destination(method), {
      ratePerSecond:
        ((method === 'emoji.list' ? 1 : scale) * perMinute[method]) / 60,
      burst: 1,
      maxInFlight: 1,
    });
}
const scope = (record: SourceRecord) =>
  and(
    eq(slackMethodDelays.workspace, record.identity.workspaceId),
    eq(slackMethodDelays.app, record.identity.appId),
  );
const methodScope = (record: SourceRecord, method: ReadMethod) =>
  and(scope(record), eq(slackMethodDelays.method, method));
export function retryFloor(
  db: ReadDatabase,
  record: SourceRecord,
  method: ReadMethod,
): number {
  return (
    db.select().from(slackMethodDelays).where(methodScope(record, method)).get()
      ?.retryAt ?? 0
  );
}
export function refreshDelay(
  tx: DatabaseTransaction,
  record: SourceRecord,
  now: number,
) {
  const health = readHealth(tx.db, record.id)!;
  const delays = tx.db
    .select()
    .from(slackMethodDelays)
    .where(and(scope(record), gt(slackMethodDelays.retryAt, now)))
    .all();
  const deadline =
    record.status === 'connected'
      ? Math.max(0, ...delays.map((d) => d.retryAt))
      : 0;
  writeSourceHealth(
    tx,
    record.id,
    {
      ...health,
      connectorRateLimitDelay: deadline
        ? {
            retryAt: deadline,
            reason: 'Slack limited how often history can be read.',
          }
        : null,
    },
    now,
  );
}
export function recordRateLimit(
  tx: DatabaseTransaction,
  record: SourceRecord,
  method: ReadMethod,
  retryAt: number | null,
  now: number,
): number {
  const old = tx.db
    .select()
    .from(slackMethodDelays)
    .where(methodScope(record, method))
    .get();
  const failures = Math.min((old?.failures ?? 0) + 1, 7);
  const deadline = Math.max(
    now + 1,
    old?.retryAt ?? 0,
    retryAt ?? now + Math.min(60_000, 1000 * 2 ** failures),
  );
  tx.db
    .insert(slackMethodDelays)
    .values({
      workspace: record.identity.workspaceId,
      app: record.identity.appId,
      method,
      retryAt: deadline,
      failures,
    })
    .onConflictDoUpdate({
      target: [
        slackMethodDelays.workspace,
        slackMethodDelays.app,
        slackMethodDelays.method,
      ],
      set: { retryAt: deadline, failures },
    })
    .run();
  // A late 429 still applies to the captured app/workspace. Only the
  // currently connected app should project that floor into visible health.
  const latest = readSlackSource(tx.db);
  if (latest) refreshDelay(tx, latest, now);
  return deadline;
}
export function clearElapsedFloor(
  tx: DatabaseTransaction,
  record: SourceRecord,
  method: ReadMethod,
  now: number,
) {
  tx.db
    .delete(slackMethodDelays)
    .where(
      and(methodScope(record, method), lte(slackMethodDelays.retryAt, now)),
    )
    .run();
}
export function reserveObservation(
  tx: DatabaseTransaction,
  sourceId: string,
): number {
  const prior = tx.db
    .select()
    .from(slackObservations)
    .where(eq(slackObservations.sourceId, sourceId))
    .get();
  const sequence = (prior?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence))
    throw new Error('Slack observation overflow');
  tx.db
    .insert(slackObservations)
    .values({ sourceId, sequence })
    .onConflictDoUpdate({
      target: slackObservations.sourceId,
      set: { sequence },
    })
    .run();
  return sequence;
}
