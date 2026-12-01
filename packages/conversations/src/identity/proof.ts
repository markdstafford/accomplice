import { eq } from 'drizzle-orm';
import {
  canReadPlace,
  evidenceMaterial,
  placeAccessEvidence,
  slackAccessOpen,
  sourceEvidence,
  sourceMessages,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { Proof, SupportFact } from '../visibility/facts.js';

export class InvalidConversationOperation extends Error {
  constructor() {
    super('Invalid conversation operation');
  }
}
export const messageRef = (id: string) => `source-message:${id}`;
export const messageIdOf = (ref: string) =>
  ref.startsWith('source-message:') ? ref.slice(15) : undefined;

type FactRow = Pick<
  typeof sourceEvidence.$inferSelect,
  'id' | 'sourceId' | 'visibility' | 'assertion'
>;
export function groupingFact({
  id,
  sourceId,
  visibility,
  assertion,
}: FactRow): SupportFact | undefined {
  if (assertion.state !== 'asserted' || assertion.value.kind !== 'grouping')
    return;
  if (visibility.place && visibility.place.sourceId !== sourceId) return;
  return {
    ref: evidenceMaterial(id),
    sourceId,
    placeId: visibility.place?.identifier ?? null,
    viewer: visibility.viewer,
    version: 1,
    deletion: 'none',
  };
}
export function currentGroupingFact(
  db: ReadDatabase,
  ref: string,
): SupportFact | undefined {
  if (!ref.startsWith('source-evidence:')) return;
  const item = db
    .select()
    .from(sourceEvidence)
    .where(eq(sourceEvidence.id, ref.slice(16)))
    .get();
  return item?.current ? groupingFact(item) : undefined;
}

export function captureProof(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  input: MaterialEvidence,
  lastKnown = false,
): MaterialEvidence | undefined {
  const canRead = (place: Parameters<typeof canReadPlace>[1]) =>
    lastKnown
      ? placeAccessEvidence(tx.db, place, viewer)?.visible === true
      : canReadPlace(tx.db, place, viewer);
  const { materialRef, observedVersion } = input;
  const id = messageIdOf(materialRef);
  if (id) {
    const row = tx.db
      .select({
        sourceId: sourceMessages.sourceId,
        placeId: sourceMessages.placeId,
        deleted: sourceMessages.deleted,
      })
      .from(sourceMessages)
      .where(eq(sourceMessages.id, id))
      .get();
    if (
      !row ||
      row.deleted ||
      !canRead({ sourceId: row.sourceId, identifier: row.placeId })
    )
      return;
  } else {
    const fact = currentGroupingFact(tx.db, materialRef);
    if (
      !fact ||
      fact.viewer !== viewer ||
      (!lastKnown && !slackAccessOpen(tx.db, fact.sourceId)) ||
      (fact.placeId !== null &&
        !canRead({ sourceId: fact.sourceId, identifier: fact.placeId }))
    )
      return;
  }
  try {
    const actual = lastKnown
      ? properties.captureLastKnownMaterial(tx, materialRef)
      : properties.captureMaterial(tx, materialRef);
    if (actual.observedVersion === observedVersion) return actual;
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}

/** Only source messages and current CommonRecords grouping facts can carry
 * trusted formation proof. Recheck transient access stamps for each viewer. */
export function admitProof(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  bundles: readonly (readonly MaterialEvidence[])[],
): Proof {
  if (!bundles.length) throw new InvalidConversationOperation();
  return bundles.map((bundle) => {
    if (!bundle.length) throw new InvalidConversationOperation();
    const evidence = new Map<string, MaterialEvidence>();
    for (const input of bundle) {
      const actual = captureProof(tx, properties, viewer, input);
      if (!actual || actual.accessEpoch !== input.accessEpoch)
        throw new InvalidConversationOperation();
      evidence.set(input.materialRef, {
        materialRef: actual.materialRef,
        observedVersion: actual.observedVersion,
        accessEpoch: actual.accessEpoch,
      });
    }
    return [...evidence.values()];
  });
}
