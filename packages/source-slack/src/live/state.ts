import { and, eq, gte, lte } from 'drizzle-orm';
import type { SourceHealth } from '@accomplice/contract';
import {
  slackCoverageLimits,
  slackLiveState,
  slackPlaceOrder,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';

export const retention = 30 * 86_400_000;
export const checkpointInterval = 5_000;
export const lapse = 20_000;
export const skew = 1_000;
/** Initial-import pages wait here while Slack access is closed. */
export const historyAccess = (sourceId: string) =>
  'slack-history-access:' + sourceId;
export const getLive = (db: ReadDatabase, sourceId: string) =>
  db
    .select()
    .from(slackLiveState)
    .where(eq(slackLiveState.sourceId, sourceId))
    .get();
export type LiveState = NonNullable<ReturnType<typeof getLive>>;
export const placeOrder = (db: ReadDatabase, sourceId: string, place: string) =>
  db
    .select()
    .from(slackPlaceOrder)
    .where(
      and(
        eq(slackPlaceOrder.sourceId, sourceId),
        eq(slackPlaceOrder.place, place),
      ),
    )
    .get();
export function writePlaceOrder(
  tx: DatabaseTransaction,
  row: typeof slackPlaceOrder.$inferInsert,
) {
  tx.db
    .insert(slackPlaceOrder)
    .values(row)
    .onConflictDoUpdate({
      target: [slackPlaceOrder.sourceId, slackPlaceOrder.place],
      set: row,
    })
    .run();
}

type Limit = NonNullable<SourceHealth['coverageLimits']>[number];
const descriptions: Record<Limit['kind'], string> = {
  'gap-history-scan-only':
    'Slack history was re-read, but older replies, edits and deletions may be missing from this period.',
  'older-thread-replies':
    'Replies to older threads may be missing from this period.',
  'gap-edits-deletions':
    'Some edits and deletions during the gap could not be recovered.',
  'gap-read-limited':
    'Slack did not return all history we could request for this period.',
  'gap-activities':
    'Some short-lived Slack activity during this period could not be recovered.',
  'initial-thread-discovery':
    'Slack search could not verify complete reply coverage for this period.',
};
export function recordLimit(
  tx: DatabaseTransaction,
  sourceId: string,
  kind: Limit['kind'],
  from: number,
  to: number,
) {
  const where = and(
    eq(slackCoverageLimits.sourceId, sourceId),
    eq(slackCoverageLimits.kind, kind),
    lte(slackCoverageLimits.from, to),
    gte(slackCoverageLimits.to, from),
  );
  for (const prior of tx.db
    .select()
    .from(slackCoverageLimits)
    .where(where)
    .all()) {
    from = Math.min(from, prior.from);
    to = Math.max(to, prior.to);
  }
  tx.db.delete(slackCoverageLimits).where(where).run();
  tx.db.insert(slackCoverageLimits).values({ sourceId, kind, from, to }).run();
}
export function limits(db: ReadDatabase, sourceId: string): Limit[] {
  return db
    .select()
    .from(slackCoverageLimits)
    .where(eq(slackCoverageLimits.sourceId, sourceId))
    .orderBy(slackCoverageLimits.from, slackCoverageLimits.kind)
    .all()
    .flatMap((row) => {
      if (!Object.hasOwn(descriptions, row.kind)) return [];
      const kind = row.kind as Limit['kind'];
      return [
        {
          kind,
          period: { from: row.from, to: row.to },
          description: descriptions[kind],
        },
      ];
    });
}
