import { eq } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { conversationRefreshCuts as cuts } from '../schema/conversations.js';

export const cutWindowMs = 2_000;
export const cutCapacity = 100;
export const replayNormalizationHold = 'conversation-normalized-cut';
type Cut = typeof cuts.$inferSelect;
type Binding = Pick<Cut, 'viewer' | 'sourceId'>;

export function refreshCut(db: ReadDatabase, { viewer, sourceId }: Binding) {
  const row = db.select().from(cuts).where(eq(cuts.viewer, viewer)).get();
  return row?.sourceId === sourceId ? row : undefined;
}

function write(tx: DatabaseTransaction, cut: Cut) {
  tx.db
    .insert(cuts)
    .values(cut)
    .onConflictDoUpdate({ target: cuts.viewer, set: cut })
    .run();
  return cut;
}

/** A later page never moves an existing close time further out or changes a
 * closing cut. Its input belongs to the next window. */
export function requestCut(
  tx: DatabaseTransaction,
  binding: Binding,
  through: number,
  deadline: number,
  release = false,
): Cut {
  const row = refreshCut(tx.db, binding);
  return write(tx, {
    viewer: binding.viewer,
    sourceId: binding.sourceId,
    target: row?.target ?? null,
    queuedThrough: Math.max(row?.queuedThrough ?? 0, through),
    closeAt: row?.queuedThrough ? Math.min(row.closeAt, deadline) : deadline,
    releaseModels: release || row?.releaseModels === true,
  });
}

export function closeCut(tx: DatabaseTransaction, cut: Cut): Cut {
  return cut.target !== null
    ? cut
    : write(tx, { ...cut, target: cut.queuedThrough, queuedThrough: 0 });
}

export function finishCut(tx: DatabaseTransaction, cut: Cut) {
  if (cut.queuedThrough) return write(tx, { ...cut, target: null });
  tx.db.delete(cuts).where(eq(cuts.viewer, cut.viewer)).run();
}
