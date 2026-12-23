import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { ConversationBinding } from '@accomplice/conversations';
import type { ReadDatabase } from '@accomplice/store';
import {
  attentionActions as actions,
  attentionActionMembers as members,
  attentionReplySpans as spans,
} from './schema.js';

export function lastOpenedAt(
  db: ReadDatabase,
  binding: ConversationBinding,
  readable: readonly string[],
) {
  if (!readable.length) return null;
  // With the same end, the earliest matching start covers all later ones.
  // In an unbroken growing conversation this leaves one indexed time
  // lookup, rather than a join enumerating every reply/member pair.
  const compact = db.get<{ at: number | null }>(sql`
    WITH coverage AS (
      SELECT item_id, until_sequence, min(from_sequence) AS first
      FROM json_each(${JSON.stringify(readable)}) AS ids
      CROSS JOIN ${spans}
      WHERE viewer_id = ${binding.viewer} AND source_binding = ${binding.sourceId}
        AND kind = 'member' AND attention_reply_spans.value = ids.value
      GROUP BY item_id, until_sequence
    )
    SELECT max((
      SELECT occurred_at FROM ${actions} AS action
      WHERE action.viewer_id = ${binding.viewer}
        AND action.source_binding = ${binding.sourceId}
        AND action.item_id = coverage.item_id
        AND action.reply_scope_sequence IS NOT NULL
        AND action.reply_scope_sequence >= coverage.first
        AND (coverage.until_sequence IS NULL OR action.reply_scope_sequence < coverage.until_sequence)
      ORDER BY occurred_at DESC LIMIT 1
    )) AS at FROM coverage
  `);
  let latest = compact?.at ?? null;
  for (let start = 0; start < readable.length; start += 100) {
    const row = db
      .select({ at: sql<number | null>`max(${actions.occurredAt})` })
      .from(members)
      .innerJoin(
        actions,
        and(
          eq(actions.viewerId, members.viewerId),
          eq(actions.actionId, members.actionId),
        ),
      )
      .where(
        and(
          eq(members.viewerId, binding.viewer),
          eq(members.sourceId, binding.sourceId),
          inArray(members.messageId, readable.slice(start, start + 100)),
          ne(actions.kind, 'undo'),
        ),
      )
      .get();
    if (row?.at != null) latest = Math.max(latest ?? row.at, row.at);
  }
  return latest;
}
