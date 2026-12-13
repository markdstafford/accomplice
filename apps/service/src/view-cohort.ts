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
  let firstText: string | undefined;
  const places = new Map<
    string,
    { itemKind: 'source-place'; itemId: string } | null
  >();
  for (const id of members) {
    const message = cohortMessage(db(), binding, id);
    yield;
    if (!message) return;
    if (!message.missing) firstText ??= id;
    if (!places.has(message.placeId)) {
      const place = currentConversationPlace(db(), binding, message.placeId);
      places.set(
        message.placeId,
        place ? { itemKind: 'source-place', itemId: place.id } : null,
      );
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
  const locationRefs = [...places.values()].filter((place) => place !== null);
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
    firstText,
    value: (name: string) => values.get(name) ?? pending(),
    unread: unread.state === 'set' && unread.value === true,
  };
}
