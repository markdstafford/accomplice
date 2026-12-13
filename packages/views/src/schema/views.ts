import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { BuiltinViewKey } from '@accomplice/contract';

export const views = sqliteTable(
  'views',
  {
    id: text('id').primaryKey().notNull(),
    ownerId: text('owner_id').notNull(),
    builtinKey: text('builtin_key').$type<BuiltinViewKey>(),
    json: text('definition_json', { mode: 'json' }).notNull(),
  },
  (t) => [
    uniqueIndex('view_owner_builtin').on(t.ownerId, t.builtinKey),
    index('view_owner').on(t.ownerId),
    check('known_builtin', sql`${t.builtinKey} in ('todo', 'catch-up', 'all')`),
  ],
);
export const membership = sqliteTable(
  'view_membership',
  {
    viewId: text('view_id')
      .notNull()
      .references(() => views.id, { onDelete: 'cascade' }),
    itemKind: text('item_kind').notNull(),
    itemId: text('item_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    unread: integer('unread', { mode: 'boolean' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewId, t.itemKind, t.itemId] }),
    uniqueIndex('view_membership_order').on(t.viewId, t.ordinal),
    index('view_membership_ref').on(t.itemKind, t.itemId, t.viewId),
    check('view_ordinal_nonnegative', sql`${t.ordinal} >= 0`),
    check('view_unread_flag', sql`${t.unread} IN (0,1)`),
  ],
);
export const projectionState = sqliteTable(
  'view_projection_state',
  {
    viewId: text('view_id')
      .primaryKey()
      .notNull()
      .references(() => views.id, { onDelete: 'cascade' }),
    ready: integer('ready', { mode: 'boolean' }).notNull(),
    input: integer('input_revision').notNull(),
    applied: integer('applied_revision').notNull(),
  },
  (t) => [
    check('view_ready_flag', sql`${t.ready} IN (0,1)`),
    check(
      'view_revision_order',
      sql`${t.input} >= ${t.applied} AND ${t.applied} >= 0`,
    ),
  ],
);

export const viewGroups = sqliteTable(
  'view_groups',
  {
    viewId: text('view_id')
      .notNull()
      .references(() => views.id, { onDelete: 'cascade' }),
    groupId: text('group_id').notNull(),
    ordinal: integer('ordinal').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewId, t.groupId] }),
    uniqueIndex('view_group_order').on(t.viewId, t.ordinal),
    check('view_group_ordinal_nonnegative', sql`${t.ordinal} >= 0`),
  ],
);

export const viewGroupMembership = sqliteTable(
  'view_group_membership',
  {
    viewId: text('view_id').notNull(),
    groupId: text('group_id').notNull(),
    itemKind: text('item_kind').notNull(),
    itemId: text('item_id').notNull(),
    ordinal: integer('ordinal').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.viewId, t.groupId, t.itemKind, t.itemId] }),
    foreignKey({
      columns: [t.viewId, t.groupId],
      foreignColumns: [viewGroups.viewId, viewGroups.groupId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.viewId, t.itemKind, t.itemId],
      foreignColumns: [
        membership.viewId,
        membership.itemKind,
        membership.itemId,
      ],
    }).onDelete('cascade'),
    index('view_group_member_ref').on(t.viewId, t.itemKind, t.itemId),
    uniqueIndex('view_group_member_order').on(t.viewId, t.groupId, t.ordinal),
  ],
);

export const dirtyViewRefs = sqliteTable('view_dirty_refs', {
  itemId: text('item_id').primaryKey().notNull(),
  opened: integer('opened', { mode: 'boolean' }).notNull(),
});
