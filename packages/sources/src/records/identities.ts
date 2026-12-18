import { and, eq, inArray } from 'drizzle-orm';
import type { DatabaseTransaction } from '@accomplice/store';
import { sourcePlaces } from './tables.js';
import { placeType, type RecordIdentity } from './types.js';
import type { CommonRecords } from './writer.js';

/** The local UUID identifies an observation target; it conveys no read access or trust. */
export function ensureSourceIdentity(
  records: CommonRecords,
  tx: DatabaseTransaction,
  target: 'account' | 'place',
  key: RecordIdentity,
  now: number,
  viewer: string,
): string {
  const input = { ...key, identityOnly: true } as const;
  return (
    target === 'account'
      ? records.account(tx, input, now)
      : records.place(tx, input, now, viewer)
  ).id;
}

export function knownPlaceType(
  row:
    | Pick<typeof sourcePlaces.$inferSelect, 'type' | 'referenceOnly'>
    | undefined,
) {
  return row?.referenceOnly === false
    ? placeType.safeParse(row.type).data
    : undefined;
}

/** Scalar equivalent of knownPlaceType, to be applied before paging. Not access. */
export function knownPlaceTypeWhere() {
  return and(
    eq(sourcePlaces.referenceOnly, false),
    inArray(sourcePlaces.type, placeType.options),
  )!;
}
