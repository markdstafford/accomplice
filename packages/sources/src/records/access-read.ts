import { and, eq, inArray } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import {
  sourceAccounts,
  sourceActivities,
  sourceMessages,
  sourcePlaceAccess,
  sourcePlaces,
  sourceWorkItems,
} from './tables.js';
import { sourceAccountAccess, sourceEvidence } from './evidence.js';
import type { RecordIdentity } from './types.js';

/** Current per-viewer authorization for a set of place references. */
export function lastKnownPlaceAccess(
  db: ReadDatabase,
  refs: Iterable<{ place: RecordIdentity; viewer: string }>,
) {
  const grouped = new Map<string, Set<string>>();
  for (const { place, viewer } of refs) {
    const key = JSON.stringify([place.sourceId, viewer]);
    const group = grouped.get(key) ?? new Set<string>();
    group.add(place.identifier);
    grouped.set(key, group);
  }
  const permits = new Set<string>();
  for (const [key, group] of grouped) {
    const [sourceId, viewer] = JSON.parse(key) as [string, string];
    const places = [...group];
    for (let i = 0; i < places.length; i += 512)
      for (const { place } of db
        .select({ place: sourcePlaceAccess.place })
        .from(sourcePlaceAccess)
        .where(
          and(
            eq(sourcePlaceAccess.sourceId, sourceId),
            eq(sourcePlaceAccess.viewer, viewer),
            eq(sourcePlaceAccess.visible, true),
            inArray(sourcePlaceAccess.place, places.slice(i, i + 512)),
          ),
        )
        .all())
        permits.add(JSON.stringify([sourceId, viewer, place]));
  }
  return (place: RecordIdentity, viewer: string) =>
    permits.has(JSON.stringify([place.sourceId, viewer, place.identifier]));
}

const accountPermit = 'participant-account-access:';

/** Raw record grants supplement projection material clocks. A private edit may
 * withdraw the grant without changing a clock or triggering projection hooks. */
export function sourceMaterialPermissions(
  db: ReadDatabase,
  binding: { sourceId: string; viewer: string },
  refs: Iterable<string>,
) {
  const { sourceId, viewer } = binding;
  const keys = [...new Set(refs)];
  type Scope = { place: RecordIdentity; viewer: string };
  const scopes = new Map<string, Scope | boolean>();
  const read = <T>(
    prefix: string,
    fetch: (ids: string[]) => T[],
    admit: (row: T) => void,
  ) => {
    const ids = keys.flatMap((ref) => {
      if (!ref.startsWith(prefix)) return [];
      scopes.set(ref, false);
      return [ref.slice(prefix.length)];
    });
    for (let i = 0; i < ids.length; i += 512)
      for (const row of fetch(ids.slice(i, i + 512))) admit(row);
  };
  for (const ref of keys) {
    const prefix = 'source-place-access:';
    if (!ref.startsWith(prefix)) continue;
    const [encodedSource, encodedPlace] = ref.slice(prefix.length).split(':');
    if (!encodedSource || !encodedPlace) {
      scopes.set(ref, false);
      continue;
    }
    const place = {
      sourceId: decodeURIComponent(encodedSource),
      identifier: decodeURIComponent(encodedPlace),
    };
    scopes.set(ref, { place, viewer });
  }
  const accounts = new Map<string, boolean>();
  // Account permits stand in for the account itself in model support, so both
  // need the grant. A permit also honors the viewer's own denial elsewhere.
  const denied = new Set<string>();
  for (const prefix of ['source-account:', accountPermit])
    read(
      prefix,
      (ids) =>
        db
          .select({
            id: sourceAccounts.id,
            sourceId: sourceAccounts.sourceId,
            viewer: sourceAccountAccess.viewer,
            permit: sourceAccountAccess.visible,
          })
          .from(sourceAccounts)
          .leftJoin(
            sourceAccountAccess,
            and(
              eq(sourceAccountAccess.accountId, sourceAccounts.id),
              inArray(sourceAccountAccess.viewer, [
                ...new Set(['local', viewer]),
              ]),
            ),
          )
          .where(inArray(sourceAccounts.id, ids))
          .all(),
      (row) => {
        const key = prefix + row.id;
        if (prefix === accountPermit && row.permit === false) denied.add(key);
        const admit =
          row.sourceId === sourceId
            ? row.permit !== false
            : row.permit === true && row.viewer === 'local';
        const result =
          row.sourceId === sourceId
            ? (accounts.get(key) ?? true) && admit
            : (accounts.get(key) ?? false) || admit;
        accounts.set(key, result);
        scopes.set(key, result && !denied.has(key));
      },
    );
  read(
    'source-message:',
    (ids) =>
      db
        .select({
          id: sourceMessages.id,
          sourceId: sourceMessages.sourceId,
          identifier: sourceMessages.placeId,
        })
        .from(sourceMessages)
        .where(inArray(sourceMessages.id, ids))
        .all(),
    (row) => {
      scopes.set('source-message:' + row.id, { place: row, viewer });
    },
  );
  read(
    'source-place:',
    (ids) =>
      db
        .select({
          id: sourcePlaces.id,
          sourceId: sourcePlaces.sourceId,
          identifier: sourcePlaces.identifier,
        })
        .from(sourcePlaces)
        .where(inArray(sourcePlaces.id, ids))
        .all(),
    (row) => {
      scopes.set('source-place:' + row.id, { place: row, viewer });
    },
  );
  const scoped = (
    ref: string,
    scope: (typeof sourceWorkItems.$inferSelect)['visibility'],
  ) => {
    scopes.set(
      ref,
      !!scope && (scope.viewer === viewer || scope.viewer === 'local')
        ? scope.place
          ? { place: scope.place, viewer: scope.viewer }
          : true
        : false,
    );
  };
  read(
    'source-work-item:',
    (ids) =>
      db
        .select({
          id: sourceWorkItems.id,
          visibility: sourceWorkItems.visibility,
        })
        .from(sourceWorkItems)
        .where(inArray(sourceWorkItems.id, ids))
        .all(),
    (row) => scoped('source-work-item:' + row.id, row.visibility),
  );
  read(
    'source-activity:',
    (ids) =>
      db
        .select({
          id: sourceActivities.id,
          visibility: sourceActivities.visibility,
        })
        .from(sourceActivities)
        .where(inArray(sourceActivities.id, ids))
        .all(),
    (row) => scoped('source-activity:' + row.id, row.visibility),
  );
  read(
    'source-evidence:',
    (ids) =>
      db
        .select({
          id: sourceEvidence.id,
          visibility: sourceEvidence.visibility,
        })
        .from(sourceEvidence)
        .where(inArray(sourceEvidence.id, ids))
        .all(),
    (row) => scoped('source-evidence:' + row.id, row.visibility),
  );
  const allowed = lastKnownPlaceAccess(
    db,
    [...scopes.values()].flatMap((scope) =>
      typeof scope === 'object' ? [scope] : [],
    ),
  );
  return (ref: string) => {
    const scope = scopes.get(ref);
    return (
      scope === undefined ||
      (typeof scope === 'boolean' ? scope : allowed(scope.place, scope.viewer))
    );
  };
}
