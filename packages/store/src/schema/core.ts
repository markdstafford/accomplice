import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const meta = sqliteTable(
  'meta',
  {
    id: integer().primaryKey(),
    databaseId: text('database_id').notNull().unique(),
  },
  (table) => [check('meta_singleton', sql`${table.id} = 1`)],
);

export const configRecords = sqliteTable(
  'config_records',
  {
    namespace: text().notNull(),
    key: text().notNull(),
    valueJson: text('value_json').notNull(),
    revision: integer().notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.namespace, table.key] }),
    check('config_valid_json', sql`json_valid(${table.valueJson})`),
    check('config_positive_revision', sql`${table.revision} >= 1`),
  ],
);
