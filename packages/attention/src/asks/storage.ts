import { and, desc, eq, inArray } from 'drizzle-orm';
import { rowItemId } from '@accomplice/conversations';
import type { Ask } from '@accomplice/contract';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  attentionAsks as asks,
  attentionAskRowState as states,
  attentionAskSupport as support,
  attentionAskTransitions as transitions,
} from './schema.js';

export type StoredAsk = typeof asks.$inferSelect;
export type RowState = typeof states.$inferSelect;
export type Edge = typeof support.$inferSelect;
export const ref = (address: string) => ({
  itemKind: 'conversation',
  itemId: rowItemId(address),
});
export const stateKey = (viewer: string, address: string) =>
  and(eq(states.viewerId, viewer), eq(states.rowItemId, rowItemId(address)));
export const askKey = (viewer: string, id: string) =>
  and(eq(asks.viewerId, viewer), eq(asks.askId, id));
export const rowState = (db: ReadDatabase, viewer: string, address: string) =>
  db.select().from(states).where(stateKey(viewer, address)).get();
export const rowAsks = (db: ReadDatabase, viewer: string, address: string) =>
  db
    .select()
    .from(asks)
    .where(
      and(eq(asks.viewerId, viewer), eq(asks.rowItemId, rowItemId(address))),
    )
    .orderBy(asks.rank, asks.askId)
    .all();
export const introducedIn = (
  db: ReadDatabase,
  viewer: string,
  address: string,
  messageId: string,
) =>
  db
    .select()
    .from(asks)
    .where(
      and(
        eq(asks.viewerId, viewer),
        eq(asks.introductionId, messageId),
        eq(asks.rowItemId, rowItemId(address)),
        eq(asks.introductionKind, 'message'),
      ),
    )
    .all();
export const supportFor = (db: ReadDatabase, ask: StoredAsk, ordinal = 0) =>
  db
    .select()
    .from(support)
    .where(
      and(
        eq(support.viewerId, ask.viewerId),
        eq(support.askId, ask.askId),
        eq(support.ownerOrdinal, ordinal),
      ),
    )
    .all();
export const evidenceOf = (edge: Edge): MaterialEvidence => ({
  materialRef: edge.materialRef,
  observedVersion: edge.observedVersion,
  accessEpoch: edge.accessEpoch,
  ...(edge.visibilityEpoch === null
    ? {}
    : { visibilityEpoch: edge.visibilityEpoch }),
});
export const handlingFor = (db: ReadDatabase, ask: StoredAsk) =>
  ask.handlingOrdinal === null
    ? undefined
    : db
        .select()
        .from(transitions)
        .where(
          and(
            eq(transitions.viewerId, ask.viewerId),
            eq(transitions.askId, ask.askId),
            eq(transitions.kind, 'handled'),
            eq(transitions.ordinal, ask.handlingOrdinal),
          ),
        )
        .get();

export function replaceSupport(
  tx: DatabaseTransaction,
  ask: StoredAsk,
  ordinal: number,
  edges: readonly (MaterialEvidence & {
    role: Edge['role'];
    semanticHash?: string;
  })[],
) {
  tx.db
    .delete(support)
    .where(
      and(
        eq(support.viewerId, ask.viewerId),
        eq(support.askId, ask.askId),
        eq(support.ownerOrdinal, ordinal),
      ),
    )
    .run();
  for (const edge of new Map(
    edges.map((edge) => [edge.materialRef, edge]),
  ).values()) {
    tx.db
      .insert(support)
      .values({
        viewerId: ask.viewerId,
        askId: ask.askId,
        ownerOrdinal: ordinal,
        materialRef: edge.materialRef,
        role: edge.role,
        observedVersion: edge.observedVersion,
        accessEpoch: edge.accessEpoch,
        visibilityEpoch: edge.visibilityEpoch ?? null,
        semanticHash: edge.semanticHash ?? null,
      })
      .run();
  }
}
export function transition(
  tx: DatabaseTransaction,
  ask: StoredAsk,
  kind: (typeof transitions.$inferSelect)['kind'],
  at: number,
  options: {
    handledReason?: NonNullable<
      (typeof transitions.$inferSelect)['handledReason']
    >;
    operationRef?: string;
  } = {},
) {
  const key = and(
    eq(transitions.viewerId, ask.viewerId),
    eq(transitions.askId, ask.askId),
  );
  const after =
    tx.db
      .select({ ordinal: transitions.ordinal })
      .from(transitions)
      .where(key)
      .orderBy(desc(transitions.ordinal))
      .limit(1)
      .get()?.ordinal ?? 0;
  tx.db
    .insert(transitions)
    .values({
      viewerId: ask.viewerId,
      askId: ask.askId,
      ordinal: after + 1,
      kind,
      at,
      ...options,
    })
    .run();
  return after + 1;
}

export function handlingEvidence(
  db: ReadDatabase,
  properties: Properties,
  ask: StoredAsk,
  model: {
    witnesses: ReadonlyMap<string, string>;
    legacyWitness(id: string): string | undefined;
    continuity: ReadonlyMap<string, string>;
    unavailableWitnesses: ReadonlyMap<string, number>;
  },
) {
  const handled = handlingFor(db, ask);
  if (!handled?.handledReason) return;
  const edges = supportFor(db, ask, handled.ordinal);
  const witnesses = edges.filter(({ role }) => role === 'witness');
  const witnessIds = witnesses.map(({ materialRef }) =>
    materialRef.slice('source-message:'.length),
  );
  if (
    !witnessIds.length ||
    !witnessIds.every((id, index) => {
      const { semanticHash, observedVersion } = witnesses[index]!;
      if (semanticHash?.startsWith('normalized-v1:')) {
        const [, witness, lineage] = semanticHash.split(':');
        // A missing body supplies no new evidence. Preserve an accepted
        // witness on the same source revision even after reaction bookkeeping.
        return (
          model.witnesses.get(id) === witness ||
          (model.unavailableWitnesses.has(id) &&
            model.continuity.get(id) === lineage)
        );
      }
      return (
        semanticHash === model.legacyWitness(id) ||
        model.unavailableWitnesses.get(id) === observedVersion ||
        (semanticHash === null && model.witnesses.has(id))
      );
    })
  )
    return;
  const evidence = edges.map(evidenceOf);
  if (
    !properties.materialSnapshotAccessible(db, evidence, { lastKnown: true }) ||
    (witnesses.some(({ semanticHash }) => semanticHash === null) &&
      !properties.materialSnapshotCurrent(db, evidence))
  )
    return;
  return { reason: handled.handledReason, witnessIds, evidence };
}

export function asWire(
  ask: StoredAsk,
  reason?: NonNullable<(typeof transitions.$inferSelect)['handledReason']>,
): Ask {
  const base = {
    id: ask.askId,
    kind: ask.kind,
    asker: { itemKind: 'participant', itemId: ask.asker } as const,
    since: ask.since,
    text: ask.text,
    restored: ask.restored,
    mergeOrigin: ask.mergeOrigin,
  };
  return reason
    ? { ...base, status: 'handled', handledReason: reason }
    : { ...base, status: 'outstanding' };
}

export function eraseUnsupportedHistory(
  tx: DatabaseTransaction,
  ask: StoredAsk,
  ordinals: number[],
) {
  if (!ordinals.length) return;
  tx.db
    .delete(support)
    .where(
      and(
        eq(support.viewerId, ask.viewerId),
        eq(support.askId, ask.askId),
        inArray(support.ownerOrdinal, ordinals),
      ),
    )
    .run();
  tx.db
    .delete(transitions)
    .where(
      and(
        eq(transitions.viewerId, ask.viewerId),
        eq(transitions.askId, ask.askId),
        inArray(transitions.ordinal, ordinals),
      ),
    )
    .run();
}
