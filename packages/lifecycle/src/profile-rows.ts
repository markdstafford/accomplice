import { conversationProjectedMembers as members } from '@accomplice/conversations';
import {
  sourceActivities as activity,
  sourceEvidence as evidence,
  sourceMessages as messages,
  sourcePlaceAccess as access,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import type { Binding } from './inputs.js';

/** Reverse lookup for activity authors, matching the two routes into visibleActivities. */
export function activityRowsForActor(
  db: ReadDatabase,
  binding: Binding,
  identifier: string,
  page: { after: string; limit: number },
) {
  return db
    .all<{ address: string }>(
      sql`
    WITH inputs AS (
      SELECT a.affected_source_id AS source, a.affected_identifier AS message
      FROM ${activity} AS a
      WHERE a.affected_kind = 'message'
        AND json_extract(a.actor, '$.sourceId') = ${binding.sourceId}
        AND json_extract(a.actor, '$.identifier') = ${identifier}
        AND json_extract(a.visibility, '$.viewer') = ${binding.viewer}
      UNION
      SELECT json_extract(e.assertion, '$.value.message.sourceId'),
             json_extract(e.assertion, '$.value.message.identifier')
      FROM ${activity} AS a
      JOIN ${evidence} AS e ON e.subject_source_id = a.affected_source_id AND e.subject_identifier = a.affected_identifier
      WHERE a.affected_kind = 'work-item' AND e.subject_kind = 'work-item' AND e.current = 1
        AND json_extract(a.actor, '$.sourceId') = ${binding.sourceId}
        AND json_extract(a.actor, '$.identifier') = ${identifier}
        AND json_extract(a.visibility, '$.viewer') = ${binding.viewer}
        AND json_extract(e.visibility, '$.viewer') = ${binding.viewer}
        AND json_extract(e.assertion, '$.value.kind') = 'conversation-about-work-item'
    )
    SELECT DISTINCT m.address
    FROM inputs AS i
    JOIN ${messages} AS s ON s.source_id = i.source AND s.identifier = i.message
    JOIN ${members} AS m ON m.message_id = s.id AND m.viewer = ${binding.viewer}
    JOIN ${access} AS p ON p.source_id = s.source_id AND p.place = s.place_id AND p.viewer = m.viewer
    WHERE s.source_id = ${binding.sourceId} AND s.deleted = 0 AND p.visible = 1
      AND m.address > ${page.after}
    ORDER BY m.address LIMIT ${page.limit}
  `,
    )
    .map(({ address }) => address);
}
