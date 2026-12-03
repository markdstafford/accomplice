import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { ConversationBinding } from '@accomplice/conversations';
import type { ReadDatabase } from '@accomplice/store';
import {
  attentionActions as actions,
  attentionActionMembers as members,
} from './schema.js';

export function lastOpenedAt(
  db: ReadDatabase,
  binding: ConversationBinding,
  readable: readonly string[],
) {
  let latest: number | null = null;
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
