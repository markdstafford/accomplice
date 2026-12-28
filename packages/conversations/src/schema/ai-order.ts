import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const aiConversationOrder = sqliteTable(
  'ai_conversation_order',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    liveMessage: text('live_message'),
    liveSequence: integer('live_sequence').notNull().default(0),
    latestMs: integer('latest_ms'),
    frontMs: integer('front_ms').notNull().default(0),
    cohort: integer(),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.address] })],
);

export const aiGroupingChannels = sqliteTable(
  'ai_grouping_channels',
  {
    source: text().notNull(),
    place: text().notNull(),
    inputFrontier: integer('input_frontier').notNull().default(0),
    coveredFrontier: integer('covered_frontier').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.source, t.place] })],
);

export const aiOrderClock = sqliteTable('ai_order_clock', {
  id: integer().primaryKey().notNull(),
  front: text(),
  viewer: text(),
  judgeMs: integer('judge_ms').notNull().default(0),
  vectorMs: integer('vector_ms').notNull().default(0),
  judgeProgress: integer('judge_progress').notNull().default(0),
  vectorProgress: integer('vector_progress').notNull().default(0),
  judgeRoute: text('judge_route').notNull().default(''),
  seeded: integer({ mode: 'boolean' }).notNull().default(false),
});
