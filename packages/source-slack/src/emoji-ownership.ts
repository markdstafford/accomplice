import { sql } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';

export type EmojiIdentity = {
  sourceId: string;
  workspace: string;
  viewer: string;
};
export type EmojiPlace = {
  identifier: string;
  type: string;
  sharing: number | null;
  peer: string | null;
};

// Only the supplied place batch is read. The account joins are exact
// source/native-account lookups; neither aliases nor names establish proof.
export function emojiPlaces(
  db: ReadDatabase,
  identity: EmojiIdentity,
  places: readonly string[],
) {
  if (!places.length) return new Map<string, EmojiPlace>();
  const { sourceId, workspace, viewer } = identity;
  return new Map(
    db
      .all<EmojiPlace>(
        sql`
    SELECT place.identifier, place.type, place.externally_shared AS sharing,
      CASE WHEN peer.home_workspace = ${workspace} AND self.home_workspace = ${workspace}
        THEN place.dm_peer END AS peer
    FROM json_each(${JSON.stringify(places)}) AS key
    CROSS JOIN source_places AS place ON place.source_id = ${sourceId} AND place.identifier = key.value
    JOIN source_place_access AS access ON access.source_id = place.source_id
      AND access.place = place.identifier AND access.viewer = ${viewer} AND access.visible = 1
    LEFT JOIN source_accounts AS self ON self.source_id = place.source_id AND self.identifier = ${viewer}
    LEFT JOIN source_accounts AS peer ON peer.source_id = place.source_id AND peer.identifier = place.dm_peer
    WHERE place.removed = 0 AND place.reference_only = 0
  `,
      )
      .map((place) => [place.identifier, place]),
  );
}
export const sameWorkspaceDm = (
  place: EmojiPlace | undefined,
  acceptedSharing: number | null,
) =>
  place?.type === 'dm' &&
  place.peer !== null &&
  place.sharing !== 1 &&
  acceptedSharing !== 1;
