import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Binding, SubscriptionState } from '../subscription.js';

export const aiSubscription = sqliteTable('ai_subscription', {
  id: text().primaryKey(),
  state: text({ mode: 'json' }).$type<SubscriptionState>().notNull(),
});

export const aiSubscriptionBindings = sqliteTable('ai_subscription_bindings', {
  revision: integer().primaryKey({ autoIncrement: false }),
  binding: text({ mode: 'json' }).$type<Binding>().notNull(),
});

export const aiSubscriptionCalls = sqliteTable(
  'ai_subscription_calls',
  {
    id: text().primaryKey(),
    binding: integer()
      .notNull()
      .references(() => aiSubscriptionBindings.revision, {
        onDelete: 'restrict',
      }),
    generation: integer().notNull(),
    basis: text().notNull(),
    input: text().notNull(),
    recipe: text().notNull(),
    handoff: text({ enum: ['confirmed', 'not-sent', 'indeterminate'] }),
    continuation: integer({ mode: 'boolean' }),
    status: text({ enum: ['possible', 'held', 'settled'] }).notNull(),
  },
  (t) => [index('ai_subscription_calls_input').on(t.input)],
);
