import { and, eq, inArray } from 'drizzle-orm';
import {
  conversationHistoryPosition,
  type ConversationBinding,
} from '@accomplice/conversations';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  attentionChoices as choices,
  attentionChoiceTransitions as transitions,
  attentionCoverage as coverage,
  type End,
} from '../actions/schema.js';
import { mergeCoverage } from './merge.js';

export type Choice = typeof choices.$inferSelect;
type Member = typeof coverage.$inferSelect;
const key = (binding: ConversationBinding, actionId: string) =>
  and(
    eq(coverage.viewerId, binding.viewer),
    eq(coverage.sourceId, binding.sourceId),
    eq(coverage.actionId, actionId),
  );
const choiceKey = (binding: ConversationBinding, actionId: string) =>
  and(
    eq(choices.viewerId, binding.viewer),
    eq(choices.sourceId, binding.sourceId),
    eq(choices.actionId, actionId),
  );

export function choiceById(
  db: ReadDatabase,
  binding: ConversationBinding,
  actionId: string,
) {
  return db.select().from(choices).where(choiceKey(binding, actionId)).get();
}

export function choiceMembers(
  db: ReadDatabase,
  binding: ConversationBinding,
  actionId: string,
) {
  return db.select().from(coverage).where(key(binding, actionId)).all();
}

export function coverageFor(
  db: ReadDatabase,
  binding: ConversationBinding,
  members: readonly string[],
) {
  const rows: Member[] = [];
  for (let start = 0; start < members.length; start += 100) {
    rows.push(
      ...db
        .select()
        .from(coverage)
        .where(
          and(
            eq(coverage.viewerId, binding.viewer),
            eq(coverage.sourceId, binding.sourceId),
            inArray(coverage.messageId, members.slice(start, start + 100)),
          ),
        )
        .all(),
    );
  }
  return rows;
}

export function resolveChoice(
  db: ReadDatabase,
  binding: ConversationBinding,
  members: readonly string[],
) {
  const choices = new Map<string, Choice>();
  const candidates = coverageFor(db, binding, members).flatMap((member) => {
    if (member.status !== 'active') return [];
    let choice = choices.get(member.actionId);
    if (!choice) {
      choice = choiceById(db, binding, member.actionId);
      if (!choice) throw new Error('Missing attention choice');
      choices.set(member.actionId, choice);
    }
    return [{ ...choice, messageId: member.messageId }];
  });
  return { ...mergeCoverage(members, candidates), candidates };
}

/** Only viewer-authorized structural continuation can extend a footprint.
 * Keep contingent predecessors so undo can restore ordinary growth too. */
export function growCoverage(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  messageId: string,
  parents: readonly string[],
) {
  const rows = coverageFor(tx.db, binding, parents);
  for (const actionId of new Set(rows.map((row) => row.actionId))) {
    const matches = rows.filter((row) => row.actionId === actionId);
    if (matches.length !== parents.length) continue;
    const first = matches[0]!;
    if (first.status === 'undone' || first.status === 'reopened') continue;
    if (
      matches.some(
        (row) => row.status !== first.status || row.cause !== first.cause,
      )
    )
      continue;
    tx.db
      .insert(coverage)
      .values({ ...first, messageId, parentId: first.messageId })
      .onConflictDoNothing()
      .run();
  }
}

function transition(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  actionId: string,
  members: readonly string[],
  kind: End | 'restored',
  cause: string | null,
  sequence: number,
) {
  if (!members.length) return;
  const status = kind === 'restored' ? 'active' : kind;
  for (let start = 0; start < members.length; start += 100)
    tx.db
      .update(coverage)
      .set({ status, cause: status === 'superseded' ? cause : null })
      .where(
        and(
          key(binding, actionId),
          inArray(coverage.messageId, members.slice(start, start + 100)),
        ),
      )
      .run();
  const any = tx.db
    .select({ id: coverage.messageId })
    .from(coverage)
    .where(and(key(binding, actionId), eq(coverage.status, 'active')))
    .get();
  tx.db
    .update(choices)
    .set({ status: any ? 'active' : status })
    .where(choiceKey(binding, actionId))
    .run();
  tx.db
    .insert(transitions)
    .values({
      viewerId: binding.viewer,
      actionId,
      sequence,
      historyPosition: conversationHistoryPosition(tx.db),
      kind,
      cause,
      members: [...members],
    })
    .run();
}

function byAction(members: Member[]) {
  const groups = new Map<string, string[]>();
  for (const { actionId, messageId } of members) {
    const group = groups.get(actionId) ?? [];
    group.push(messageId);
    groups.set(actionId, group);
  }
  return groups;
}

export function applyChoice(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  choice: Choice,
  members: string[],
) {
  for (const [prior, scope] of byAction(
    coverageFor(tx.db, binding, members).filter(
      (row) => row.status === 'active',
    ),
  ))
    transition(
      tx,
      binding,
      prior,
      scope,
      'superseded',
      choice.actionId,
      choice.sequence,
    );
  tx.db.insert(choices).values(choice).run();
  for (const messageId of members)
    tx.db
      .insert(coverage)
      .values({
        viewerId: binding.viewer,
        sourceId: binding.sourceId,
        actionId: choice.actionId,
        messageId,
        status: 'active',
      })
      .run();
}

export function undoChoice(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  target: string,
  undo: string,
  sequence: number,
  scope: string[],
) {
  transition(tx, binding, target, scope, 'undone', undo, sequence);
  const affected = new Set(scope);
  const predecessors = tx.db
    .select()
    .from(coverage)
    .where(
      and(
        eq(coverage.viewerId, binding.viewer),
        eq(coverage.sourceId, binding.sourceId),
        eq(coverage.cause, target),
      ),
    )
    .all()
    .filter(({ messageId }) => affected.has(messageId));
  for (const [prior, members] of byAction(predecessors))
    transition(tx, binding, prior, members, 'restored', undo, sequence);
}

export function reopenChoice(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  target: string,
  sequence: number,
  members: string[],
) {
  transition(tx, binding, target, members, 'reopened', null, sequence);
}
