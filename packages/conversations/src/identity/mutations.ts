import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { sourceMessages } from '@accomplice/sources';
import { type MaterialEvidence, type Properties } from '@accomplice/properties';
import type { DatabaseTransaction } from '@accomplice/store';
import {
  conversationMembership,
  conversationMergeEdges,
  conversations,
} from '../schema/conversations.js';
import { grouped, compareSource } from '../units/partition.js';
import {
  admitProof,
  messageIdOf,
  InvalidConversationOperation,
} from './proof.js';
import { Components, continueIdentities } from './components.js';
import {
  activeEdges,
  fact,
  nextCreationOrder,
  openEdges,
  recordAssignments,
  recordOperation,
} from './storage.js';
import { cutPart } from '../units/boundaries.js';
import type { Edge } from '../visibility/facts.js';

export interface JoinEvidence {
  left: string;
  right: string;
  bundles: readonly (readonly MaterialEvidence[])[];
}

function activeMembers(tx: DatabaseTransaction, ids: string[]) {
  const rows = tx.db
    .select({
      identity: conversations,
      member: conversationMembership,
      row: sourceMessages,
    })
    .from(conversations)
    .innerJoin(
      conversationMembership,
      eq(conversations.id, conversationMembership.conversationId),
    )
    .innerJoin(
      sourceMessages,
      eq(conversationMembership.messageId, sourceMessages.id),
    )
    .where(and(inArray(conversations.id, ids), isNull(conversations.retired)))
    .all();
  const byConversation = grouped(rows, ({ identity }) => identity.id);
  if (byConversation.size !== ids.length)
    throw new InvalidConversationOperation();
  return {
    rows,
    byConversation,
    before: new Map(rows.map(({ member }) => [member.messageId, member])),
    messages: new Map(rows.map(({ row }) => [row.id, row])),
    identities: new Map(
      rows.map(({ row, identity }) => [
        row.id,
        { id: identity.id, born: identity.creationOrder },
      ]),
    ),
  };
}

export function merge(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  ids: string[],
  evidence: readonly JoinEvidence[],
  now: number,
  judgment?: string,
): string {
  if (ids.length < 2 || new Set(ids).size !== ids.length)
    throw new InvalidConversationOperation();
  const { rows, byConversation, before, messages, identities } = activeMembers(
    tx,
    ids,
  );
  const graph = new Components();
  const opened = evidence.map(({ left, right, bundles }): Edge => {
    const a = byConversation.get(left);
    const b = byConversation.get(right);
    if (!a || !b || left === right) throw new InvalidConversationOperation();
    const proof = admitProof(tx, properties, viewer, bundles);
    graph.join(left, right);
    return {
      id: randomUUID(),
      left: a
        .map(({ row }) => row)
        .sort(compareSource)
        .map(({ id }) => id),
      right: b
        .map(({ row }) => row)
        .sort(compareSource)
        .map(({ id }) => id),
      proof,
    };
  });
  if (new Set(ids.map((id) => graph.root(id))).size !== 1)
    throw new InvalidConversationOperation();
  const assignments = continueIdentities(
    identities,
    [rows.map(({ row }) => row.id)],
    messages,
    () => {
      throw new Error('Unexpected birth in merge');
    },
  );
  const operation = recordOperation(
    tx,
    'merge',
    'explicit',
    now,
    ids,
    { opened },
    opened.flatMap((e) => e.proof.flat()),
    judgment,
  );
  openEdges(tx, operation, opened);
  recordAssignments(
    tx,
    operation,
    assignments,
    before,
    new Map(),
    new Set(messages.keys()),
  );
  return assignments[0]!.id;
}

export function split(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  id: string,
  messageIds: string[],
  bundles: readonly (readonly MaterialEvidence[])[],
  now: number,
  judgment?: string,
): string[] {
  const { rows, before, messages, identities } = activeMembers(tx, [id]);
  const subset = new Set(messageIds);
  if (
    !subset.size ||
    subset.size !== messageIds.length ||
    subset.size >= rows.length ||
    messageIds.some((m) => !messages.has(m))
  )
    throw new InvalidConversationOperation();
  const proof = admitProof(tx, properties, viewer, bundles);
  const placement = new Map<string, { unitId: string; part: string | null }>();
  const boundary = randomUUID();
  for (const { row, member } of rows)
    placement.set(row.id, {
      unitId: member.unitId,
      part: cutPart(member.part, boundary, subset.has(row.id) ? 1 : 0),
    });
  const closed: string[] = [];
  const opened: Edge[] = [];
  for (const edge of activeEdges(tx.db, [id])) {
    const anchors = [...edge.left, ...edge.right];
    if (
      anchors.every((m) => subset.has(m)) ||
      anchors.every((m) => !subset.has(m))
    )
      continue;
    closed.push(edge.id);
    for (const side of [false, true]) {
      const left = edge.left.filter((m) => subset.has(m) === side);
      const right = edge.right.filter((m) => subset.has(m) === side);
      const samePrimary =
        left[0] === edge.left[0] && right[0] === edge.right[0];
      const internal = edge.proof.filter(
        (bundle) =>
          bundle.every((s) => {
            const ref = messageIdOf(s.materialRef);
            return !ref || !messages.has(ref) || subset.has(ref) === side;
          }) &&
          (samePrimary ||
            (bundle.some((s) =>
              left.includes(messageIdOf(s.materialRef) ?? ''),
            ) &&
              bundle.some((s) =>
                right.includes(messageIdOf(s.materialRef) ?? ''),
              ))),
      );
      if (left.length && right.length && internal.length)
        opened.push({ id: randomUUID(), left, right, proof: internal });
    }
  }
  const fresh = randomUUID();
  const assignments = continueIdentities(
    identities,
    [[...subset], [...messages.keys()].filter((m) => !subset.has(m))],
    messages,
    () => ({ id: fresh, born: nextCreationOrder(tx.db) }),
  );
  const operation = recordOperation(
    tx,
    'split',
    'explicit',
    now,
    [id, fresh],
    {
      facts: [...placement].map(([member, value]) =>
        fact(messages.get(member)!, value.part),
      ),
      closed,
      opened,
    },
    proof.flat(),
    judgment,
  );
  if (closed.length)
    tx.db
      .update(conversationMergeEdges)
      .set({ closed: operation.sequence })
      .where(inArray(conversationMergeEdges.id, closed))
      .run();
  openEdges(tx, operation, opened);
  recordAssignments(
    tx,
    operation,
    assignments,
    before,
    placement,
    new Set(messages.keys()),
  );
  return assignments.map((a) => a.id);
}
