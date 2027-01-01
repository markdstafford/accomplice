import { displayBodyBytes } from '@accomplice/markdown';
import type { RecordIdentity } from '@accomplice/sources';
import type { ReferenceInput } from './reference-resolution.js';
import { sql } from 'drizzle-orm';
import {
  currentConversationPlace,
  type ConversationBinding,
} from '@accomplice/conversations';
import { browseMemberActivity, timestampMs } from '@accomplice/lifecycle';
import { lastOpenedAt } from '@accomplice/attention';
import type { ReadDatabase } from '@accomplice/store';
import {
  hasActivitySinceOpened,
  known,
  pending,
  type ViewValue,
} from '@accomplice/views';

export function cohortMessage(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  return db.get<{
    id: string;
    at: number;
    placeId: string;
    timestamp: string;
    identifier: string;
    edited: string | null;
    qualifyingEdit: string | null;
    qualifyingPost: 0 | 1;
    missing: 0 | 1;
  }>(sql`
    SELECT message.id, message.source_time_ms AS at, message.place_id AS placeId,
      message.timestamp, message.identifier, message.edited,
      message.qualifying_post AS qualifyingPost, message.qualifying_edit AS qualifyingEdit,
      message.original_missing AS missing
    FROM source_messages AS message
    WHERE message.id = ${id} AND message.source_id = ${binding.sourceId} AND message.deleted = 0
      AND EXISTS (
        SELECT 1 FROM source_place_access AS access
        WHERE access.source_id = ${binding.sourceId} AND access.place = message.place_id
          AND access.viewer = ${binding.viewer} AND access.visible = 1
      )
  `);
}

// The same proof guards both fallback staging and the later bounded body read.
const pairedMessage = (
  binding: ConversationBinding,
  filter: ReturnType<typeof sql>,
) => sql`
  FROM source_messages AS message
  LEFT JOIN source_message_bodies AS body ON body.message_id = message.id
  WHERE ${filter} AND message.source_id = ${binding.sourceId}
    AND message.deleted = 0 AND message.original_missing = 0
    AND EXISTS (
      SELECT 1 FROM sources AS source
      JOIN slack_connections AS connection ON connection.source_id = source.id
      JOIN source_health AS health ON health.source_id = source.id
      WHERE source.id = message.source_id AND source.status = 'connected'
        AND health.access_issue IS NULL AND connection.slack_user_id = ${binding.viewer}
    )
    AND EXISTS (
      SELECT 1 FROM source_place_access AS access
      WHERE access.source_id = message.source_id AND access.place = message.place_id
        AND access.viewer = ${binding.viewer} AND access.visible = 1
    )
`;

export function previewMessageSlot(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  return db.get<{
    at: number;
    bytes: number | null;
    author: string | null;
    place: string;
    timestamp: string;
  }>(sql`
    SELECT message.source_time_ms AS at, message.place_id AS place, message.timestamp, message.author, length(CAST(body.markdown AS BLOB)) AS bytes
    ${pairedMessage(binding, sql`message.id = ${id}`)}
  `);
}

export function previewMessageInput(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
): ReferenceInput | undefined {
  return previewMessageInputs(db, binding, [id])[0];
}

export function previewMessageInputs(
  db: ReadDatabase,
  binding: ConversationBinding,
  ids: readonly string[],
  pairedOnly = true,
): ReferenceInput[] {
  const rows = db.all<{
    id: string;
    prefix: Uint8Array | null;
    clipped: 0 | 1 | null;
    author: string | null;
    place: string;
    timestamp: string;
  }>(sql`
    SELECT message.id, CASE WHEN body.markdown = '' THEN NULL
      ELSE substr(CAST(body.markdown AS BLOB), 1, ${displayBodyBytes}) END AS prefix,
      length(CAST(body.markdown AS BLOB)) > ${displayBodyBytes} AS clipped,
      message.author, message.place_id AS place, message.timestamp
    ${pairedMessage(binding, sql`message.id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`)}
    ${pairedOnly ? sql`AND body.message_id IS NOT NULL` : sql``}
  `);
  return rows.map((row) => ({
    key: row.id,
    markdown: row.prefix
      ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(row.prefix, {
          stream: !!row.clipped,
        })
      : '',
    clipped: !!row.clipped,
    ...(row.author !== null && {
      sourceAuthor: JSON.parse(row.author) as RecordIdentity,
    }),
    containingPlace: { sourceId: binding.sourceId, identifier: row.place },
    timestamp: row.timestamp,
  }));
}

export function* readCohortValues(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  members: readonly string[],
) {
  let started: number | null = null;
  let activity: number | null = null;
  let qualifying: number | null = null;
  let activityPending = false;
  let opened: number | null = null;
  let hasUncoveredMember = false;
  let firstEligible: string | undefined;
  let leadPlace: string | undefined;
  const places = new Map<string, ReturnType<typeof currentConversationPlace>>();
  const locationRefs: { itemKind: 'source-place'; itemId: string }[] = [];
  for (const id of members) {
    const message = cohortMessage(db(), binding, id);
    yield;
    if (!message) return;
    leadPlace ??= message.placeId;
    if (!message.missing && !firstEligible) {
      firstEligible = id;
      leadPlace = message.placeId;
    }
    if (!places.has(message.placeId)) {
      const place = currentConversationPlace(db(), binding, message.placeId);
      places.set(message.placeId, place);
      if (place)
        locationRefs.push({ itemKind: 'source-place', itemId: place.id });
      yield;
    }
    started ??= message.at;
    activity = Math.max(
      activity ?? 0,
      message.at,
      message.edited ? timestampMs(message.edited) : 0,
    );
    const last = yield* browseMemberActivity(db, binding, message);
    if (last === undefined) activityPending = true;
    else if (last !== null) qualifying = Math.max(qualifying ?? 0, last);
    const lastOpen = lastOpenedAt(db(), binding, [id]);
    if (lastOpen !== null) opened = Math.max(opened ?? 0, lastOpen);
    yield;
    if (!hasUncoveredMember)
      hasUncoveredMember = !db().get(sql`
        SELECT 1 FROM attention_choice_coverage WHERE viewer_id = ${binding.viewer}
          AND source_binding = ${binding.sourceId} AND message_id = ${id} AND status = 'active'
        LIMIT 1
      `);
    yield;
  }
  const last = activityPending ? pending() : known(qualifying);
  const unread = hasActivitySinceOpened(last, known(opened));
  const values: ReadonlyMap<string, ViewValue> = new Map([
    ['startedAt', known(started)],
    ['lastActivityAt', known(activity)],
    ['lastQualifyingActivityAt', last],
    ['hasActivitySinceOpened', unread],
    ['messageCount', known(members.length)],
    ['places', known(locationRefs.length ? locationRefs : null)],
    ...(hasUncoveredMember ? [['activeChoice', known(null)] as const] : []),
  ]);
  return {
    // Full choice coverage without exact-cohort breakthrough evidence is
    // not proof of unsuppression. An uncovered member proves partial/no coverage.
    unsuppressed: hasUncoveredMember,
    firstEligible,
    leadPlace,
    places,
    value: (name: string) => values.get(name) ?? pending(),
    unread: unread.state === 'set' && unread.value === true,
  };
}
