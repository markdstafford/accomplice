import { and, eq } from 'drizzle-orm';
import {
  canReadPlace,
  evidenceMaterial,
  placeAccessEvidence,
  slackAccessOpen,
  sourceEvidence,
  sourceMessages,
  sourceAccounts,
  sourceAccountAccess,
  sourcePlaces,
  knownPlaceType,
  readSlackSource,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { Proof, ProofMaterial, SupportFact } from '../visibility/facts.js';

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

/** Scope metadata to its own authority, not to whichever message happened to
 * introduce it in the prompt. Shared account/participant facts have no place. */
export function metadataScope(
  db: ReadDatabase,
  ref: string,
  viewer: string,
  lastKnown = false,
) {
  const source = readSlackSource(db);
  if (
    source?.identity.slackUserId !== viewer ||
    source.status !== 'connected' ||
    source.health.accessIssue ||
    (!lastKnown && !slackAccessOpen(db, source.id))
  )
    return;
  const global = { sourceId: source.id, placeId: null };
  if (ref.startsWith('source-place:')) {
    const place = db
      .select()
      .from(sourcePlaces)
      .where(eq(sourcePlaces.id, ref.slice(13)))
      .get();
    if (
      place &&
      !place.removed &&
      knownPlaceType(place) &&
      place.sourceId === source.id &&
      (lastKnown
        ? placeAccessEvidence(db, place, viewer)?.visible
        : canReadPlace(db, place, viewer))
    )
      return { sourceId: source.id, placeId: place.identifier };
  } else if (
    ref.startsWith('source-account:') ||
    ref.startsWith('participant-account-access:')
  ) {
    const account = db
      .select()
      .from(sourceAccounts)
      .where(eq(sourceAccounts.id, ref.slice(ref.indexOf(':') + 1)))
      .get();
    if (!account) return;
    if (
      ref.startsWith('participant-account-access:') &&
      db
        .select({ id: sourceAccountAccess.accountId })
        .from(sourceAccountAccess)
        .where(
          and(
            eq(sourceAccountAccess.accountId, account.id),
            eq(sourceAccountAccess.viewer, viewer),
            eq(sourceAccountAccess.visible, false),
          ),
        )
        .get()
    )
      return;
    const access = db
      .select()
      .from(sourceAccountAccess)
      .where(
        and(
          eq(sourceAccountAccess.accountId, account.id),
          eq(sourceAccountAccess.viewer, 'local'),
        ),
      )
      .get();
    if (
      account.sourceId === source.id
        ? access?.visible !== false
        : access?.visible === true
    )
      return global;
  } else if (ref.startsWith('source-evidence:')) {
    const evidence = db
      .select()
      .from(sourceEvidence)
      .where(eq(sourceEvidence.id, ref.slice(16)))
      .get();
    const scope = evidence?.visibility;
    if (
      evidence?.current &&
      scope &&
      evidence.assertion.state === 'asserted' &&
      (scope.viewer === viewer ||
        (scope.viewer === 'local' &&
          evidence.assertion.value.kind !== 'grouping')) &&
      (!scope.place ||
        (scope.place.sourceId === source.id &&
          (lastKnown
            ? placeAccessEvidence(db, scope.place, scope.viewer)?.visible
            : canReadPlace(db, scope.place, scope.viewer))))
    )
      return { ...global, placeId: scope.place?.identifier ?? null };
  } else if (ref.startsWith('participant-view:')) return global;
}

export function captureProof(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  input: MaterialEvidence,
  lastKnown = false,
): MaterialEvidence | undefined {
  return captureProofFrom(tx.db, viewer, input, lastKnown, (ref) =>
    lastKnown
      ? properties.captureLastKnownMaterial(tx, ref)
      : properties.captureMaterial(tx, ref),
  );
}

export function captureLastKnownProof(
  db: ReadDatabase,
  properties: Properties,
  viewer: string,
  input: MaterialEvidence,
): MaterialEvidence | undefined {
  return captureProofFrom(db, viewer, input, true, (ref) =>
    properties.captureLastKnownEvidence(db, ref),
  );
}

function captureProofFrom(
  db: ReadDatabase,
  viewer: string,
  input: MaterialEvidence,
  lastKnown: boolean,
  capture: (ref: string) => MaterialEvidence,
): MaterialEvidence | undefined {
  const canRead = (place: Parameters<typeof canReadPlace>[1]) =>
    lastKnown
      ? placeAccessEvidence(db, place, viewer)?.visible === true
      : canReadPlace(db, place, viewer);
  const { materialRef, observedVersion } = input;
  const id = messageIdOf(materialRef);
  if (id) {
    const row = db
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
    const fact = currentGroupingFact(db, materialRef);
    if (!fact && !metadataScope(db, materialRef, viewer, lastKnown)) return;
    if (
      fact &&
      (fact.viewer !== viewer ||
        (!lastKnown && !slackAccessOpen(db, fact.sourceId)) ||
        (fact.placeId !== null &&
          !canRead({ sourceId: fact.sourceId, identifier: fact.placeId })))
    )
      return;
  }
  try {
    const actual = capture(materialRef);
    if (
      actual.observedVersion === observedVersion &&
      (!materialRef.startsWith('participant-account-access:') ||
        actual.accessEpoch === input.accessEpoch)
    )
      return actual;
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
  disclose?: readonly string[],
  committed = false,
): Proof {
  if (!bundles.length) throw new InvalidConversationOperation();
  const witnesses = disclose && new Set(disclose.map(messageRef));
  return bundles.map((bundle) => {
    if (!bundle.length) throw new InvalidConversationOperation();
    const evidence = new Map<string, ProofMaterial>();
    for (const input of bundle) {
      const actual = captureProof(tx, properties, viewer, input, committed);
      if (
        !actual ||
        actual.accessEpoch !== input.accessEpoch ||
        (input.sourceGateGeneration !== undefined &&
          actual.sourceGateGeneration !== input.sourceGateGeneration) ||
        (input.visibilityEpoch !== undefined &&
          actual.visibilityEpoch !== input.visibilityEpoch)
      )
        throw new InvalidConversationOperation();
      evidence.set(input.materialRef, {
        materialRef: actual.materialRef,
        observedVersion: actual.observedVersion,
        accessEpoch: actual.accessEpoch,
        ...(witnesses && { disclose: witnesses.has(input.materialRef) }),
      });
    }
    return [...evidence.values()];
  });
}
