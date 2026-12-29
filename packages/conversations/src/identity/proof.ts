import { and, eq, inArray } from 'drizzle-orm';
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
  lastKnownPlaceAccess,
  type RecordIdentity,
  knownPlaceType,
  readSlackSource,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type {
  BrowseInputLookup,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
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

const accountPermit = 'participant-account-access:';

/** Scope metadata to its own authority, not to whichever message happened to
 * introduce it in the prompt. Shared account/participant facts have no place. */
export function metadataScope(
  db: ReadDatabase,
  ref: string,
  viewer: string,
  lastKnown = false,
  lookup?: BrowseInputLookup,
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
  const placeGrant = (place: RecordIdentity, viewer: string) => {
    lookup?.('grant', place.sourceId, viewer, place.identifier);
    return placeAccessEvidence(db, place, viewer)?.visible;
  };
  if (ref.startsWith('source-place:')) {
    lookup?.('place', ref.slice(13));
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
      (lastKnown ? placeGrant(place, viewer) : canReadPlace(db, place, viewer))
    )
      return { sourceId: source.id, placeId: place.identifier };
  } else if (
    ref.startsWith('source-account:') ||
    ref.startsWith(accountPermit)
  ) {
    const id = ref.slice(ref.indexOf(':') + 1);
    lookup?.('account', id);
    const account = db
      .select()
      .from(sourceAccounts)
      .where(eq(sourceAccounts.id, id))
      .get();
    if (!account) return;
    if (ref.startsWith(accountPermit))
      lookup?.('account-grant', account.id, viewer);
    if (
      ref.startsWith(accountPermit) &&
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
    lookup?.('account-grant', account.id, 'local');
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
    lookup?.('evidence', ref.slice(16));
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
            ? placeGrant(scope.place, scope.viewer)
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
      (!materialRef.startsWith(accountPermit) ||
        actual.accessEpoch === input.accessEpoch)
    )
      return actual;
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}

export function lastKnownProofs(
  db: ReadDatabase,
  viewer: string,
  refs: readonly MaterialEvidence[],
  material: ReturnType<Properties['lastKnownMaterials']>,
) {
  const keys = [...new Set(refs.map(({ materialRef }) => materialRef))];
  const source = readSlackSource(db);
  const bound =
    source?.identity.slackUserId === viewer &&
    source.status === 'connected' &&
    !source.health.accessIssue
      ? source.id
      : undefined;
  const scopes = new Map<
    string,
    { place: RecordIdentity; viewer: string } | null
  >();
  const read = <T>(
    prefix: string,
    fetch: (ids: string[]) => T[],
    add: (row: T) => void,
  ) => {
    const ids = keys.flatMap((key) =>
      key.startsWith(prefix) ? [key.slice(prefix.length)] : [],
    );
    for (let i = 0; i < ids.length; i += 512)
      for (const row of fetch(ids.slice(i, i + 512))) add(row);
  };
  read(
    'source-message:',
    (ids) =>
      db
        .select({
          id: sourceMessages.id,
          sourceId: sourceMessages.sourceId,
          identifier: sourceMessages.placeId,
          deleted: sourceMessages.deleted,
        })
        .from(sourceMessages)
        .where(inArray(sourceMessages.id, ids))
        .all(),
    (row) => {
      if (!row.deleted) scopes.set(messageRef(row.id), { place: row, viewer });
    },
  );
  read(
    'source-evidence:',
    (ids) =>
      db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            inArray(sourceEvidence.id, ids),
            eq(sourceEvidence.current, true),
          ),
        )
        .all(),
    (row) => {
      const fact = groupingFact(row);
      if (fact) {
        if (fact.viewer === viewer)
          scopes.set(
            fact.ref,
            fact.placeId === null
              ? null
              : {
                  place: { sourceId: fact.sourceId, identifier: fact.placeId },
                  viewer,
                },
          );
        return;
      }
      const scope = row.visibility;
      if (
        bound &&
        row.assertion.state === 'asserted' &&
        (scope.viewer === viewer ||
          (scope.viewer === 'local' &&
            row.assertion.value.kind !== 'grouping')) &&
        (!scope.place || scope.place.sourceId === bound)
      )
        scopes.set(
          evidenceMaterial(row.id),
          scope.place ? { place: scope.place, viewer: scope.viewer } : null,
        );
    },
  );
  if (bound) {
    read(
      'source-place:',
      (ids) =>
        db
          .select()
          .from(sourcePlaces)
          .where(inArray(sourcePlaces.id, ids))
          .all(),
      (row) => {
        if (row.sourceId === bound && !row.removed && knownPlaceType(row))
          scopes.set('source-place:' + row.id, { place: row, viewer });
      },
    );
    // A permit also honors the viewer's own denial, as metadataScope does.
    const denied = new Set<string>();
    read(
      accountPermit,
      (ids) =>
        db
          .select({ id: sourceAccountAccess.accountId })
          .from(sourceAccountAccess)
          .where(
            and(
              inArray(sourceAccountAccess.accountId, ids),
              eq(sourceAccountAccess.viewer, viewer),
              eq(sourceAccountAccess.visible, false),
            ),
          )
          .all(),
      (row) => denied.add(accountPermit + row.id),
    );
    for (const prefix of ['source-account:', accountPermit])
      read(
        prefix,
        (ids) =>
          db
            .select({
              id: sourceAccounts.id,
              sourceId: sourceAccounts.sourceId,
              allowed: sourceAccountAccess.visible,
            })
            .from(sourceAccounts)
            .leftJoin(
              sourceAccountAccess,
              and(
                eq(sourceAccountAccess.accountId, sourceAccounts.id),
                eq(sourceAccountAccess.viewer, 'local'),
              ),
            )
            .where(inArray(sourceAccounts.id, ids))
            .all(),
        (row) => {
          if (
            !denied.has(prefix + row.id) &&
            (row.sourceId === bound
              ? row.allowed !== false
              : row.allowed === true)
          )
            scopes.set(prefix + row.id, null);
        },
      );
    for (const key of keys)
      if (key.startsWith('participant-view:')) scopes.set(key, null);
  }
  const visible = lastKnownPlaceAccess(
    db,
    [...scopes.values()].flatMap((scope) => scope ?? []),
  );
  const admitted = new Map<string, MaterialEvidence>();
  for (const [ref, scope] of scopes) {
    if (scope && !visible(scope.place, scope.viewer)) continue;
    try {
      admitted.set(ref, material.capture(ref));
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
    }
  }
  return (input: MaterialEvidence) => {
    const actual = admitted.get(input.materialRef);
    return actual?.observedVersion === input.observedVersion &&
      (!input.materialRef.startsWith(accountPermit) ||
        actual.accessEpoch === input.accessEpoch)
      ? actual
      : undefined;
  };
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
