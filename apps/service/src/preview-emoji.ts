import { sql } from 'drizzle-orm';
import {
  emojiBatchBytes,
  emojiPreviewBytes,
  emojiPreviewVersions,
  type EmojiDescriptor,
  type PreviewEmojiInput,
  type PreviewEmojiOutput,
} from '@accomplice/contract';
import type { ConversationBinding } from '@accomplice/conversations';
import type { DisplayBody } from '@accomplice/markdown';
import { emojiPlaces, sameWorkspaceDm } from '@accomplice/source-slack';
import type { ReadDatabase } from '@accomplice/store';

type Candidate = {
  messageId: string;
  emojiId: string;
  shortcode: string;
  version?: number;
};
const pairKey = (messageId: string, emojiId: string) =>
  JSON.stringify([messageId, emojiId]);
const proofKey = (entry: Candidate) => pairKey(entry.messageId, entry.emojiId);
type Metadata = EmojiDescriptor & {
  place: string;
  workspace: string | null;
  scopeSource: string | null;
  scopePlace: string | null;
  acceptedSharing: number | null;
};

// Calls are confined to admitted preview attempts. This asks only about
// canonical occurrences from the caller's proved message pairs.
function pictures(
  db: ReadDatabase,
  binding: ConversationBinding,
  candidates: Candidate[],
) {
  if (!candidates.length || !binding.workspaceId) return [];
  const rows = db.all<Metadata>(sql`
    WITH wanted AS MATERIALIZED (
      SELECT json_extract(value, '$.messageId') AS message,
        json_extract(value, '$.emojiId') AS emoji, json_extract(value, '$.version') AS version,
        json_extract(value, '$.shortcode') AS shortcode
      FROM json_each(${JSON.stringify(candidates)})
    )
    SELECT message.id AS messageId, anchor.id AS emojiId,
      ':' || anchor.shortcode || ':' AS shortcode, pic.version,
      pic.original_size + pic.still_size AS encodedBytes, pic.still_size > 0 AS animated,
      message.place_id AS place, anchor.workspace_id AS workspace,
      anchor.source_id AS scopeSource, anchor.place_identifier AS scopePlace,
      json_extract(body.evidence, '$.context.place.is_ext_shared') AS acceptedSharing
    FROM wanted
    CROSS JOIN source_messages AS message ON message.id = wanted.message AND message.source_id = ${binding.sourceId}
      AND message.deleted = 0 AND message.original_missing = 0
    JOIN source_message_bodies AS body ON body.message_id = message.id
    JOIN source_emoji AS anchor ON anchor.id = wanted.emoji AND ':' || anchor.shortcode || ':' = wanted.shortcode
    JOIN slack_emoji_catalog AS name ON name.source_id = message.source_id AND name.shortcode = anchor.shortcode
    JOIN slack_emoji_picture AS pic ON pic.source_id = name.source_id AND pic.asset_key = name.asset_key
      AND pic.version IS NOT NULL AND (wanted.version IS NULL OR pic.version = wanted.version)
    JOIN slack_emoji_refresh AS state ON state.source_id = name.source_id AND state.granted
      AND state.workspace = ${binding.workspaceId}
    JOIN sources AS source ON source.id = state.source_id AND source.status = 'connected'
    JOIN source_health AS health ON health.source_id = source.id AND health.access_issue IS NULL
    JOIN slack_connections AS bound ON bound.source_id = state.source_id AND bound.workspace_id = state.workspace
      AND bound.slack_user_id = ${binding.viewer}
      AND 'emoji:read' IN (SELECT value FROM json_each(bound.granted_scopes))
    WHERE EXISTS (
      SELECT 1 FROM json_each(body.evidence, '$.translation.occurrences') AS occurrence
      WHERE json_extract(occurrence.value, '$.kind') = 'emoji'
        AND json_extract(occurrence.value, '$.target.kind') = 'emoji'
        AND json_extract(occurrence.value, '$.target.id') = anchor.id
        AND json_extract(occurrence.value, '$.shortcode') = anchor.shortcode
    )
    AND json_extract(body.evidence, '$.context.sourceId') = state.source_id
    AND json_extract(body.evidence, '$.context.workspaceId') = state.workspace
    AND json_extract(body.evidence, '$.context.placeId') = message.place_id
  `);
  return currentOwnership(db, binding, rows);
}

function currentOwnership(
  db: ReadDatabase,
  binding: ConversationBinding,
  rows: Metadata[],
) {
  if (!rows.length || !binding.workspaceId) return [];
  const places = [...new Set(rows.map((row) => row.place))];
  const identity = {
    sourceId: binding.sourceId,
    workspace: binding.workspaceId,
    viewer: binding.viewer,
  };
  const facts = new Map<
    string,
    ReturnType<typeof emojiPlaces> extends Map<string, infer Place>
      ? Place
      : never
  >();
  for (let i = 0; i < places.length; i += 32)
    for (const [id, row] of emojiPlaces(db, identity, places.slice(i, i + 32)))
      facts.set(id, row);
  return rows.filter((row) => {
    const place = facts.get(row.place);
    return row.workspace !== null
      ? row.workspace === binding.workspaceId &&
          row.acceptedSharing === 0 &&
          place?.sharing === 0
      : row.scopeSource === binding.sourceId &&
          row.scopePlace === row.place &&
          sameWorkspaceDm(place, row.acceptedSharing);
  });
}

export function previewArtwork(
  db: () => ReadDatabase,
  binding: ConversationBinding,
) {
  const available = new Map<string, Metadata>();
  const admitted = new Map<string, Metadata>();
  const versions = new Set<number>();
  let bytes = 0;
  return {
    *load(window: readonly { key: string; display?: DisplayBody }[]) {
      available.clear();
      let page: Candidate[] = [];
      const seen = new Set<string>();
      for (const message of window) {
        for (const occurrence of message.display?.emoji.values() ?? []) {
          const entry = {
            messageId: message.key,
            emojiId: occurrence.id,
            shortcode: occurrence.shortcode,
          };
          const key = JSON.stringify([proofKey(entry), entry.shortcode]);
          if (seen.has(key)) continue;
          seen.add(key);
          page.push(entry);
          if (page.length < 32) continue;
          for (const row of pictures(db(), binding, page))
            available.set(proofKey(row), row);
          page = [];
          yield;
        }
        yield;
      }
      for (const row of pictures(db(), binding, page))
        available.set(proofKey(row), row);
      yield;
    },
    message(messageId: string) {
      const selected = new Map<string, Metadata>();
      const reserved = new Set<number>();
      let more = 0;
      return {
        approve(id: string, shortcode: string) {
          const key = pairKey(messageId, id);
          const row = available.get(key);
          if (!row || row.shortcode !== shortcode) return false;
          if (!versions.has(row.version) && !reserved.has(row.version)) {
            if (
              versions.size + reserved.size >= emojiPreviewVersions ||
              bytes + more + row.encodedBytes > emojiPreviewBytes
            )
              return false;
            reserved.add(row.version);
            more += row.encodedBytes;
          }
          selected.set(key, row);
          return true;
        },
        discard() {
          selected.clear();
          reserved.clear();
          more = 0;
        },
        admit() {
          for (const [key, row] of selected) admitted.set(key, row);
          for (const version of reserved) versions.add(version);
          bytes += more;
        },
      };
    },
    final(snapshot: ReadDatabase) {
      if (!admitted.size) return [];
      // The shared fence covers membership and the exact stored occurrence.
      // Recheck current place/account facts and each private catalog target.
      // Use only distinct shortcode/version tuples, not every repeated use.
      const unique = new Map<string, Metadata>();
      const key = ({ shortcode, version }: Metadata) =>
        JSON.stringify([shortcode.slice(1, -1), version]);
      for (const row of admitted.values()) unique.set(key(row), row);
      const live = new Set(
        snapshot
          .all<{ shortcode: string; version: number }>(
            sql`
        SELECT name.shortcode, pic.version
        FROM json_each(${'[' + [...unique.keys()].join(',') + ']'}) AS wanted
        CROSS JOIN slack_emoji_catalog AS name ON name.source_id = ${binding.sourceId}
          AND name.shortcode = json_extract(wanted.value, '$[0]')
        JOIN slack_emoji_picture AS pic ON pic.source_id = name.source_id AND pic.asset_key = name.asset_key
          AND pic.version = json_extract(wanted.value, '$[1]')
        JOIN slack_emoji_refresh AS state ON state.source_id = name.source_id AND state.granted
          AND state.workspace = ${binding.workspaceId}
        JOIN slack_connections AS bound ON bound.source_id = state.source_id AND bound.workspace_id = state.workspace
          AND bound.slack_user_id = ${binding.viewer}
          AND 'emoji:read' IN (SELECT value FROM json_each(bound.granted_scopes))
      `,
          )
          .map((row) => JSON.stringify([row.shortcode, row.version])),
      );
      return currentOwnership(
        snapshot,
        binding,
        [...admitted.values()].filter((row) => live.has(key(row))),
      ).map(descriptor);
    },
  };
}

function descriptor(row: Metadata): EmojiDescriptor {
  const { messageId, emojiId, version, shortcode, encodedBytes, animated } =
    row;
  return {
    messageId,
    emojiId,
    version,
    shortcode,
    encodedBytes,
    animated: !!animated,
  };
}

export function releasePreviewEmoji(
  db: ReadDatabase,
  binding: ConversationBinding,
  candidates: Candidate[],
): PreviewEmojiOutput {
  const rows = new Map(
    pictures(db, binding, candidates).map((row) => [proofKey(row), row]),
  );
  let additional = emojiBatchBytes;
  const selected: Metadata[] = [];
  for (const requested of candidates) {
    const row = rows.get(proofKey(requested));
    if (
      !row ||
      row.version !== requested.version ||
      row.encodedBytes > additional
    )
      continue;
    additional -= row.encodedBytes;
    selected.push(row);
  }
  if (!selected.length) return { pictures: [] };
  const bytes = new Map(
    db
      .all<{
        version: number;
        mediaType: PreviewEmojiOutput['pictures'][number]['mediaType'];
        original: Buffer;
        still: Buffer | null;
      }>(
        sql`
    WITH approved AS MATERIALIZED (
      SELECT DISTINCT name.asset_key, json_extract(value, '$[1]') AS version
      FROM json_each(${JSON.stringify(selected.map((row) => [row.shortcode.slice(1, -1), row.version]))})
      CROSS JOIN slack_emoji_catalog AS name ON name.source_id = ${binding.sourceId}
        AND name.shortcode = json_extract(value, '$[0]')
    )
    SELECT pic.version, pic.media_type AS mediaType, pic.original, pic.still
    FROM approved
    CROSS JOIN slack_emoji_picture AS pic ON pic.source_id = ${binding.sourceId} AND pic.asset_key = approved.asset_key
      AND pic.version = approved.version AND length(pic.original) = pic.original_size
      AND coalesce(length(pic.still), 0) = pic.still_size
      AND pic.original_size BETWEEN 1 AND 131072 AND pic.still_size BETWEEN 0 AND 131072
  `,
      )
      .map(({ version, mediaType, original, still }) => [
        version,
        {
          mediaType,
          originalBase64: original.toString('base64'),
          ...(still && { stillBase64: still.toString('base64') }),
        },
      ]),
  );
  return {
    pictures: selected.flatMap(({ messageId, emojiId, version }) => {
      const image = bytes.get(version);
      return image ? [{ messageId, emojiId, version, ...image }] : [];
    }),
  };
}

export function emojiCandidates(
  input: PreviewEmojiInput,
  bodies: ReadonlyMap<string, DisplayBody>,
): Candidate[] {
  return input.entries.flatMap((entry) => {
    for (const occurrence of bodies.get(entry.messageId)?.emoji.values() ?? [])
      if (occurrence.id === entry.emojiId)
        return [{ ...entry, shortcode: occurrence.shortcode }];
    return [];
  });
}
