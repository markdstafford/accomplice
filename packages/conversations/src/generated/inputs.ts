import { and, eq, inArray, sql } from 'drizzle-orm';
import { referenceAddress, type ReferenceTarget } from '@accomplice/markdown';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import {
  messageVersion,
  placeAccessEvidence,
  placeMaterial,
  sourceMessageBodies,
  sourcePlaces,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';

export type ReferenceLookup = (
  tx: DatabaseTransaction,
  sourceId: string,
  viewer: string,
  target: ReferenceTarget,
) => readonly MaterialEvidence[] | undefined;

export const normalizedBodyFields = {
  markdown: sourceMessageBodies.markdown,
  revision: sql<
    string | null
  >`json_extract(${sourceMessageBodies.evidence}, '$.revision')`,
  occurrences: sql<string>`(
    SELECT json_group_array(json(value))
    FROM json_each(${sourceMessageBodies.evidence}, '$.translation.occurrences')
    WHERE CASE WHEN type = 'object' THEN
      json_type(value, '$.target') = 'object' AND
      json_extract(value, '$.kind') = json_extract(value, '$.target.kind')
    ELSE 0 END
  )`,
};

export type BodyBasis = {
  markdown: string | null;
  revision: string | null;
  occurrences: string;
};

export function normalizedBodyRevision(revision: string | null) {
  const parsed = revision && messageVersion.safeParse(JSON.parse(revision));
  return parsed && parsed.success ? parsed.data : null;
}

export function occurrenceTargets(raw: string) {
  return new Set(
    (JSON.parse(raw) as { target: ReferenceTarget }[])
      .map(({ target }) => referenceAddress(target))
      .filter((address): address is string => address !== undefined),
  );
}

/** Read paired bodies by admitted member ID. A missing map entry is not an empty body. */
export function captureNormalizedBodies(
  db: ReadDatabase,
  ids: readonly string[],
) {
  const bodies = new Map<string, BodyBasis>();
  for (let offset = 0; offset < ids.length; offset += 300) {
    const batch = db
      .select({ id: sourceMessageBodies.messageId, ...normalizedBodyFields })
      .from(sourceMessageBodies)
      .where(
        inArray(sourceMessageBodies.messageId, ids.slice(offset, offset + 300)),
      )
      .all();
    for (const { id, ...body } of batch) bodies.set(id, body);
  }
  return bodies;
}

export function coveredBodiesCurrent(
  db: ReadDatabase,
  captured: ReadonlyMap<string, BodyBasis>,
  extent?: number,
) {
  const live =
    extent === undefined
      ? captureNormalizedBodies(db, [...captured.keys()])
      : new Map(
          db
            .select({
              id: sourceMessageBodies.messageId,
              ...normalizedBodyFields,
              markdown: sql<
                string | null
              >`substr(${sourceMessageBodies.markdown}, 1, ${extent})`,
            })
            .from(sourceMessageBodies)
            .where(inArray(sourceMessageBodies.messageId, [...captured.keys()]))
            .all()
            .map(({ id, ...body }) => [id, body]),
        );
  return (
    live.size === captured.size &&
    [...live].every(([id, body]) => {
      const before = captured.get(id)!;
      return (
        body.markdown === before.markdown &&
        body.revision === before.revision &&
        body.occurrences === before.occurrences
      );
    })
  );
}

/** Current-source exact target permission, with the edges its owners withdraw. */
export function generatedReferencePermits(
  tx: DatabaseTransaction,
  properties: Properties,
  sourceId: string,
  viewer: string,
  lookup?: ReferenceLookup,
) {
  const permits = new Map<string, readonly MaterialEvidence[] | undefined>();
  const capture = (ref: string) => properties.captureLastKnownMaterial(tx, ref);
  return (target: ReferenceTarget) => {
    const address = referenceAddress(target);
    if (!address || address.length > 128 || target.kind === 'emoji') return;
    if (!permits.has(address)) {
      let proof: readonly MaterialEvidence[] | undefined;
      try {
        if (target.kind === 'place') {
          const place = tx.db
            .select({ identifier: sourcePlaces.identifier })
            .from(sourcePlaces)
            .where(
              and(
                eq(sourcePlaces.id, target.id),
                eq(sourcePlaces.sourceId, sourceId),
                eq(sourcePlaces.removed, false),
              ),
            )
            .get();
          if (
            place &&
            placeAccessEvidence(tx.db, { sourceId, ...place }, viewer)?.visible
          )
            proof = [
              capture('source-place:' + target.id),
              capture(placeMaterial({ sourceId, ...place })),
            ];
        } else if (target.kind === 'account') {
          proof = lookup?.(tx, sourceId, viewer, target);
        }
        if (proof?.length) {
          proof = [
            ...proof,
            capture('conversation-source-access:' + sourceId),
            ...proof.flatMap(({ materialRef }) => {
              const parent = properties.materialVisibility(tx.db, materialRef);
              return parent ? [capture(parent)] : [];
            }),
          ];
        }
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        proof = undefined;
      }
      permits.set(address, proof);
    }
    return permits.get(address);
  };
}
