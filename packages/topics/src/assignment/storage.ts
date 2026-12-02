import { and, eq } from 'drizzle-orm';
import type { DatabaseTransaction } from '@accomplice/store';
import {
  personalTopicBases as bases,
  personalTopicBasisSupport as support,
} from '../schema/topics.js';

export function saveBasis(
  tx: DatabaseTransaction,
  row: typeof bases.$inferInsert,
) {
  tx.db
    .insert(bases)
    .values(row)
    .onConflictDoUpdate({
      target: [bases.viewer, bases.address, bases.topicId, bases.originKey],
      set: row,
    })
    .run();
  const { viewer, topicId, address, originKey } = row;
  tx.db
    .delete(support)
    .where(
      and(
        eq(support.viewer, viewer),
        eq(support.address, address),
        eq(support.topicId, topicId),
        eq(support.originKey, originKey),
      ),
    )
    .run();
  for (const { materialRef: ref } of row.support)
    tx.db
      .insert(support)
      .values({ viewer, topicId, address, originKey, ref })
      .onConflictDoNothing()
      .run();
}
