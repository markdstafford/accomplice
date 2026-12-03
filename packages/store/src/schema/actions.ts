import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const actionRequests = sqliteTable(
  'action_requests',
  {
    scope: text().notNull(),
    identity: text().notNull(),
    route: text().notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBodyJson: text('response_body_json'),
    durable: integer({ mode: 'boolean' }).notNull().default(false),
    recordedAtMs: integer('recorded_at_ms').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.identity] }),
    index('action_requests_recorded_at').on(t.recordedAtMs),
  ],
);

export const scratchItems = sqliteTable(
  'scratch_items',
  {
    id: text().primaryKey().notNull(),
    title: text().notNull(),
    rank: integer().notNull(),
    visible: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [
    index('scratch_items_visible_rank_id').on(t.visible, t.rank, t.id),
    check('scratch_visible_bool', sql`${t.visible} IN (0, 1)`),
  ],
);
