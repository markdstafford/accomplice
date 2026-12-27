import { aiInputBudgets } from '@accomplice/ai';
import { modelInputWait } from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { eq } from 'drizzle-orm';
import type { DispatchIdentity } from './ai-jobs.js';

export type Budget = typeof aiInputBudgets.$inferSelect;
/** Work waits here while its exact question may not be asked again. */
export const inputWait = modelInputWait;

export function budget(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(aiInputBudgets)
    .where(eq(aiInputBudgets.id, id))
    .get();
}
/** The saved budget for a question, or an unused one. */
export function budgetFor(
  db: ReadDatabase,
  basis: { id: string; logicalKey: string },
  request: Pick<DispatchIdentity, 'task' | 'revisionId' | 'job'>,
): Budget {
  return (
    budget(db, basis.id) ?? {
      id: basis.id,
      logicalKey: basis.logicalKey,
      task: request.task,
      revisionId: request.revisionId,
      jobKey: request.job.key,
      spaceId: null,
      reservations: 0,
      stop: null,
      recoveryBinding: null,
      recoveryGeneration: null,
    }
  );
}
export function writeBudget(tx: DatabaseTransaction, row: Budget) {
  if (!row.reservations && !row.stop && !row.recoveryBinding) {
    tx.db.delete(aiInputBudgets).where(eq(aiInputBudgets.id, row.id)).run();
    return;
  }
  tx.db
    .insert(aiInputBudgets)
    .values(row)
    .onConflictDoUpdate({ target: aiInputBudgets.id, set: row })
    .run();
}
