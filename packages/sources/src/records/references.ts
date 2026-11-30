import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sourceMessages } from './tables.js';
import { recordReferenceInput } from './types.js';
export { recordReferenceInput };
export const recordReference = recordReferenceInput.extend({
  messageId: z.uuid(),
});
type Reference = z.infer<typeof recordReferenceInput>;
export const sourceReferences = sqliteTable(
  'source_references',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => sourceMessages.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    namespace: text().$type<Reference['namespace']>().notNull(),
    identifier: text().notNull(),
    label: text(),
    resolution: text().$type<'unresolved'>().notNull(),
    nativeEvent: text('native_event'),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.position] }),
    index('source_references_target').on(t.namespace, t.identifier),
    check('source_reference_unresolved', sql`${t.resolution} = 'unresolved'`),
  ],
);
