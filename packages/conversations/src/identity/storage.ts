import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { MaterialEvidence } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { sourceMessages } from '@accomplice/sources';
import {
  conversationCutScope as cutScope,
  conversationHistory,
  conversationHistoryMembers,
  conversationMembership,
  conversationMergeEdges,
  conversationMergeEdgeAnchors,
  conversationMergeEdgeSupport,
  conversationScopeMarks,
  conversations,
} from '../schema/conversations.js';
import { groupingCuts } from '../schema/grouping.js';
import type {
  Delta,
  Edge,
  MessageFact,
  Proof,
  ProofMaterial,
} from '../visibility/facts.js';
import type { Assignment, PartIdentity } from './components.js';
import { grouped, placeKey } from '../units/partition.js';
import { cuts } from '../units/boundaries.js';
import { messageRef } from './proof.js';

export const uncertifiedScope = '@all';

export const actionProofKey = (reference: string) => 'proof:' + reference;
const actionCutKey = (id: string) => 'cut:' + id;

/** Keep the cut's anchor places through withdrawal so a retained row can
 * discover the withdrawal mark. Proofs follow the current authority only. */
function markCutScope(tx: DatabaseTransaction, delta: Delta) {
  const revised = new Set(delta.withdrawnCuts ?? []);
  for (const cut of delta.modelCuts ?? []) {
    revised.add(cut.id);
    const anchor = (reference: string) => ({
      cut: cut.id,
      role: 'anchor' as const,
      reference,
    });
    const places = new Set(
      (delta.facts ?? []).flatMap((item) =>
        cuts(item.part).some(([label]) => label.startsWith(cut.id + ':'))
          ? [placeKey(item)]
          : [],
      ),
    );
    const ids = [...new Set(cut.cohort)];
    for (let i = 0; i < ids.length; i += 100) {
      const members = tx.db
        .selectDistinct({
          sourceId: sourceMessages.sourceId,
          placeId: sourceMessages.placeId,
        })
        .from(sourceMessages)
        .where(inArray(sourceMessages.id, ids.slice(i, i + 100)))
        .all();
      for (const member of members) places.add(placeKey(member));
    }
    for (const place of places)
      tx.db.insert(cutScope).values(anchor(place)).onConflictDoNothing().run();
  }
  for (const id of revised)
    tx.db
      .delete(cutScope)
      .where(and(eq(cutScope.cut, id), eq(cutScope.role, 'proof')))
      .run();
  for (const cut of delta.modelCuts ?? [])
    for (const ref of new Set(
      cut.proof.flat().map((proof) => proof.materialRef),
    ))
      tx.db
        .insert(cutScope)
        .values({ cut: cut.id, role: 'proof', reference: ref })
        .onConflictDoNothing()
        .run();
  return revised;
}

function markScope(
  tx: DatabaseTransaction,
  operation: Operation,
  localMembers?: Iterable<string>,
) {
  const { kind, delta, sequence } = operation;
  if (kind === 'link') return;
  const revised = markCutScope(tx, delta);
  const references = new Set([
    ...(delta.tuning ? [delta.tuning.key] : []),
    ...(delta.access ?? []).map(({ key }) => key),
    ...(delta.facts ?? []).flatMap((fact) => [
      (localMembers ? 'placement:' : '') + placeKey(fact),
      actionProofKey(messageRef(fact.id)),
    ]),
    ...(delta.proofs ?? []).map(({ ref }) => actionProofKey(ref)),
    ...(delta.removedProofs ?? []).map(actionProofKey),
    ...[...revised].map(actionCutKey),
  ]);
  if (localMembers)
    for (const id of localMembers) references.add('member:' + id);
  const anchors = [
    ...new Set([
      ...(delta.opened ?? []).flatMap(({ left, right }) => [...left, ...right]),
    ]),
  ];
  for (let i = 0; i < anchors.length; i += 100)
    for (const row of tx.db
      .selectDistinct({
        sourceId: sourceMessages.sourceId,
        placeId: sourceMessages.placeId,
      })
      .from(sourceMessages)
      .where(inArray(sourceMessages.id, anchors.slice(i, i + 100)))
      .all())
      references.add(placeKey(row));

  const closed = delta.closed ?? [];
  for (let i = 0; i < closed.length; i += 100)
    for (const row of tx.db
      .selectDistinct({
        sourceId: sourceMessages.sourceId,
        placeId: sourceMessages.placeId,
      })
      .from(conversationMergeEdgeAnchors)
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, conversationMergeEdgeAnchors.messageId),
      )
      .where(
        inArray(conversationMergeEdgeAnchors.edgeId, closed.slice(i, i + 100)),
      )
      .all())
      references.add(placeKey(row));

  // A cut written before its dependency index was installed is not evidence
  // of an unchanged scope. Preserve the guard for those legacy cuts only.
  if (
    !references.size ||
    ((revised.size ||
      delta.access?.length ||
      delta.facts?.length ||
      delta.proofs?.length ||
      delta.removedProofs?.length) &&
      tx.db.get(sql`SELECT 1 FROM ${groupingCuts} c
        WHERE NOT EXISTS (
          SELECT 1 FROM ${cutScope} s WHERE s.cut=c.id AND s.role='anchor'
        ) LIMIT 1`))
  )
    references.add(uncertifiedScope);
  for (const reference of references)
    tx.db
      .insert(conversationScopeMarks)
      .values({ reference, sequence })
      .onConflictDoUpdate({
        target: conversationScopeMarks.reference,
        set: { sequence },
      })
      .run();
}

const event = {
  placement: 'conversation.membership.changed',
  merge: 'conversation.merged',
  split: 'conversation.split',
  link: 'conversation.link.changed',
  visibility: 'conversation.visibility.changed',
} as const;
export const conversationEvents = Object.values(event);
export type Operation = typeof conversationHistory.$inferSelect;
export type Membership = typeof conversationMembership.$inferSelect;
export type StoredMessage = typeof sourceMessages.$inferSelect;

export function fact(row: StoredMessage, part: string | null): MessageFact {
  return {
    id: row.id,
    sourceId: row.sourceId,
    placeId: row.placeId,
    identifier: row.identifier,
    timestamp: row.timestamp,
    parentId: row.parentId,
    part,
    version: row.materialVersion,
    deletion:
      row.sourceVersion.kind === 'inferred-deleted'
        ? 'inferred'
        : row.deleted
          ? 'explicit'
          : 'none',
  };
}

export function recordOperation(
  tx: DatabaseTransaction,
  kind: Operation['kind'],
  reason: string,
  now: number,
  affected: string[],
  delta: Delta,
  support: MaterialEvidence[] = [],
  judgment: string | null = null,
  /** Old and new members from the exact raw structural neighborhood. Only
   * the placement owner can certify this footprint at intake. */
  localMembers?: Iterable<string>,
): Operation {
  const id = randomUUID();
  const logPosition = tx.recordChange({
    kind: event[kind],
    subjectKind: 'conversation-operation',
    viewHints: [],
    subjectId: id,
    data: {},
  });
  const operation = tx.db
    .insert(conversationHistory)
    .values({
      id,
      logPosition,
      time: now,
      kind,
      reason,
      affected,
      delta,
      support,
      judgment,
    })
    .returning()
    .get();
  markScope(tx, operation, localMembers);
  return operation;
}

export function nextCreationOrder(db: ReadDatabase): number {
  return db.get<{ value: number }>(
    sql`SELECT COALESCE(MAX(creation_order), 0) + 1 AS value FROM conversations`,
  )!.value;
}

export function recordAssignments(
  tx: DatabaseTransaction,
  operation: Operation,
  assignments: Assignment[],
  before: ReadonlyMap<string, Membership>,
  placement: ReadonlyMap<string, { unitId: string; part: string | null }>,
  audit: ReadonlySet<string>,
): void {
  const insert = (identity: PartIdentity) => {
    tx.db
      .insert(conversations)
      .values({
        id: identity.id,
        created: operation.time,
        creation: operation.sequence,
        creationOrder: identity.born,
        splitFrom: identity.splitFrom ?? null,
      })
      .onConflictDoNothing({ target: conversations.id })
      .run();
  };
  for (const assignment of assignments) {
    const { id, mergedFrom, members } = assignment;
    insert(assignment);
    for (const previous of mergedFrom) {
      insert(previous);
      tx.db
        .update(conversations)
        .set({ retired: operation.sequence, mergedInto: id })
        .where(eq(conversations.id, previous.id))
        .run();
    }
    for (const messageId of members) {
      const prior = before.get(messageId);
      const { unitId, part } = placement.get(messageId) ?? prior!;
      const changed =
        !prior ||
        prior.unitId !== unitId ||
        prior.part !== part ||
        prior.conversationId !== id;
      if (changed) {
        const row = { messageId, unitId, conversationId: id, part };
        tx.db
          .insert(conversationMembership)
          .values(row)
          .onConflictDoUpdate({
            target: conversationMembership.messageId,
            set: row,
          })
          .run();
      }
      if (changed || audit.has(messageId))
        tx.db
          .insert(conversationHistoryMembers)
          .values({
            sequence: operation.sequence,
            messageId,
            beforeUnit: prior?.unitId ?? null,
            beforeConversation: prior?.conversationId ?? null,
            afterUnit: unitId,
            afterConversation: id,
          })
          .run();
    }
  }
}

export const proofBundles = (
  items: { bundle: number; evidence: ProofMaterial }[],
): Proof =>
  [...grouped(items, ({ bundle }) => bundle).values()].map((bundle) =>
    bundle.map((item) => item.evidence),
  );

export function activeEdges(
  db: ReadDatabase,
  conversationIds: string[],
): Edge[] {
  if (!conversationIds.length) return [];
  const rows = db
    .select()
    .from(conversationMergeEdges)
    .where(
      and(
        isNull(conversationMergeEdges.closed),
        sql`EXISTS (
      SELECT 1 FROM ${conversationMergeEdgeAnchors}
      JOIN ${conversationMembership} USING(message_id)
      WHERE ${conversationMergeEdgeAnchors.edgeId} = ${conversationMergeEdges.id}
        AND ${inArray(conversationMembership.conversationId, conversationIds)}
    )`,
      ),
    )
    .orderBy(conversationMergeEdges.opened)
    .all();
  return rows.map(({ id, left, right }) => ({
    id,
    left,
    right,
    proof: proofBundles(
      db
        .select()
        .from(conversationMergeEdgeSupport)
        .where(eq(conversationMergeEdgeSupport.edgeId, id))
        .all(),
    ),
  }));
}
export function openEdges(
  tx: DatabaseTransaction,
  operation: Operation,
  edges: Edge[],
): void {
  for (const { id, left, right, proof } of edges) {
    tx.db
      .insert(conversationMergeEdges)
      .values({ id, opened: operation.sequence, left, right })
      .run();
    for (const messageId of new Set([...left, ...right]))
      tx.db
        .insert(conversationMergeEdgeAnchors)
        .values({ edgeId: id, messageId })
        .run();
    for (const [bundle, refs] of proof.entries())
      for (const evidence of refs)
        tx.db
          .insert(conversationMergeEdgeSupport)
          .values({ edgeId: id, bundle, ref: evidence.materialRef, evidence })
          .run();
  }
}
