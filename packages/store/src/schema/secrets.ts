import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const secretSlots = sqliteTable('secret_slots', {
  slot: text().primaryKey().notNull(),
  createdAtMs: integer('created_at_ms').notNull(),
});

export const secretBindings = sqliteTable(
  'secret_bindings',
  {
    scope: text().notNull(),
    name: text().notNull(),
    slot: text().references(() => secretSlots.slot),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.name] }),
    index('secret_bindings_slot').on(t.slot),
  ],
);

export const secretLegacyCleanup = sqliteTable(
  'secret_legacy_cleanup',
  {
    scope: text().notNull(),
    name: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.name] })],
);
