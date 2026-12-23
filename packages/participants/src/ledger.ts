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
  const anchorsByChoice = new Map<string, string[]>();
  for (let i = 0; i < rows.length; i += 512) {
    const selected = rows.slice(i, i + 512).map(({ id }) => id);
    const accountId = sql<string>`coalesce(${participantAssignmentAccounts.accountId}, ${participantChoiceAccounts.accountId})`;
    for (const { id, account } of db
      .select({ id: participantChoices.id, account: accountId })
      .from(participantChoices)
      .leftJoin(
        participantAssignments,
        and(
          eq(participantAssignments.choiceId, participantChoices.id),
          eq(participantAssignments.current, true),
        ),
      )
      .leftJoin(
        participantAssignmentAccounts,
        eq(
          participantAssignmentAccounts.assignmentId,
          participantAssignments.id,
        ),
      )
      .leftJoin(
        participantChoiceAccounts,
        and(
          eq(participantChoiceAccounts.choiceId, participantChoices.id),
          sql`${participantAssignments.id} IS NULL`,
        ),
      )
      .where(inArray(participantChoices.id, selected))
      .orderBy(accountId)
      .all()) {
      if (account === null) continue;
      const anchors = anchorsByChoice.get(id) ?? [];
      anchors.push(account);
      anchorsByChoice.set(id, anchors);
    }
  }
  return rows.map((row) => {
    const anchors = anchorsByChoice.get(row.id) ?? [];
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
