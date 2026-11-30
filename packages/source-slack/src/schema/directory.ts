import { sources } from '@accomplice/sources';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const slackDirectoryCycles = sqliteTable(
  'slack_directory_cycles',
  {
    sourceId: text('source_id')
      .primaryKey()
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    binding: text().notNull(),
    caption: text(),
    generation: integer().notNull(),
    nextDue: integer('next_due').notNull(),
    phase: text({
      enum: ['fields', 'self', 'profiles', 'vip', 'idle'],
    }).notNull(),
    field: text(),
    selectionSequence: integer('selection_sequence').notNull(),
    scanAfter: integer('scan_after').notNull(),
  },
  (t) => [
    check(
      'slack_directory_phase',
      sql`${t.phase} IN ('fields','self','profiles','vip','idle')`,
    ),
  ],
);
