import { inArray } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import { sourceMessageBodies } from './tables.js';

/** The caller admits the messages in the same snapshot. No occurrence evidence
 * or original payload is selected by a model body read. */
export function readModelBodies(db: ReadDatabase, ids: readonly string[]) {
  const found = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 128)
    for (const row of db
      .select({
        id: sourceMessageBodies.messageId,
        markdown: sourceMessageBodies.markdown,
      })
      .from(sourceMessageBodies)
      .where(
        inArray(sourceMessageBodies.messageId, ids.slice(offset, offset + 128)),
      )
      .all())
      found.set(row.id, row.markdown);
  return found;
}
