import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { Choice, Operation } from './choices.js';
import {
  participantAssignmentAccounts,
  participantAssignments,
  participantChoiceAccounts,
  participantChoices,
} from './schema.js';
import { localViewer } from './topology.js';

export function loadChoices(
  db: ReadDatabase,
  accountIds?: readonly string[],
): Choice[] {
  const rows = db
    .select()
    .from(participantChoices)
    .where(
      and(
        eq(participantChoices.viewer, localViewer),
        accountIds
          ? inArray(
              participantChoices.id,
              db
                .select({ id: participantChoiceAccounts.choiceId })
                .from(participantChoiceAccounts)
                .where(
                  inArray(participantChoiceAccounts.accountId, accountIds),
                ),
            )
          : undefined,
      ),
    )
    .orderBy(participantChoices.order)
    .all();
  return rows.map((row) => {
    const assignment = db
      .select()
      .from(participantAssignments)
      .where(
        and(
          eq(participantAssignments.choiceId, row.id),
          eq(participantAssignments.current, true),
        ),
      )
      .get();
    const anchors = (
      assignment
        ? db
            .select({ id: participantAssignmentAccounts.accountId })
            .from(participantAssignmentAccounts)
            .where(
              eq(participantAssignmentAccounts.assignmentId, assignment.id),
            )
            .orderBy(participantAssignmentAccounts.accountId)
            .all()
        : db
            .select({ id: participantChoiceAccounts.accountId })
            .from(participantChoiceAccounts)
            .where(eq(participantChoiceAccounts.choiceId, row.id))
            .orderBy(participantChoiceAccounts.accountId)
            .all()
    ).map((anchor) => anchor.id);
    const common = { id: row.id, at: row.at, order: row.order, anchors };
    switch (row.operation) {
      case 'label-add':
      case 'label-remove':
        return { ...common, operation: row.operation, label: row.label! };
      case 'importance-set':
        return { ...common, operation: row.operation, value: row.value! };
      case 'importance-clear':
        return { ...common, operation: row.operation };
    }
  });
}

export function appendChoice(
  tx: DatabaseTransaction,
  operation: Operation,
  anchors: string[],
  at: number,
) {
  if (!anchors.length) throw new TypeError('Choice requires an account');
  const id = randomUUID();
  const order =
    tx.db
      .select({
        latest: sql<number>`coalesce(max(${participantChoices.order}),0)`,
      })
      .from(participantChoices)
      .where(eq(participantChoices.viewer, localViewer))
      .get()!.latest + 1;
  tx.db
    .insert(participantChoices)
    .values({ id, viewer: localViewer, order, at, ...operation })
    .run();
  for (const accountId of anchors)
    tx.db
      .insert(participantChoiceAccounts)
      .values({ choiceId: id, accountId })
      .run();
}
export function assignChoice(
  tx: DatabaseTransaction,
  choice: Choice,
  anchors: string[],
  at: number,
) {
  if (
    !anchors.length ||
    anchors.some((account) => !choice.anchors.includes(account))
  )
    throw new TypeError('Invalid assignment anchors');
  tx.db
    .update(participantAssignments)
    .set({ current: false })
    .where(
      and(
        eq(participantAssignments.choiceId, choice.id),
        eq(participantAssignments.current, true),
      ),
    )
    .run();
  const id = randomUUID();
  tx.db
    .insert(participantAssignments)
    .values({ id, choiceId: choice.id, at, current: true })
    .run();
  for (const accountId of anchors)
    tx.db
      .insert(participantAssignmentAccounts)
      .values({ assignmentId: id, accountId })
      .run();
}
