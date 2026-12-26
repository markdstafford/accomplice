import { sources } from '@accomplice/sources';
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

export const slackEmojiRefresh = sqliteTable('slack_emoji_refresh', {
  sourceId: text('source_id')
    .primaryKey()
    .notNull()
    .references(() => sources.id, { onDelete: 'cascade' }),
  binding: text().notNull(),
  workspace: text().notNull(),
  granted: integer({ mode: 'boolean' }).notNull().default(false),
  generation: integer().notNull().default(0),
  lastFinished: integer('last_finished'),
  started: integer(),
  recovered: integer({ mode: 'boolean' }).notNull().default(false),
  pending: integer({ mode: 'boolean' }).notNull().default(false),
  usableList: integer('usable_list', { mode: 'boolean' })
    .notNull()
    .default(false),
  nextDue: integer('next_due').notNull().default(0),
  revalidateAt: integer('revalidate_at').notNull().default(0),
  notBefore: integer('not_before').notNull().default(0),
  scanAfter: integer('scan_after').notNull().default(0),
  scanThrough: integer('scan_through'),
  nextDiscovery: integer('next_discovery').notNull().default(0),
  reconcile: integer({ mode: 'boolean' }).notNull().default(false),
  capacityStop: integer('capacity_stop', { mode: 'boolean' })
    .notNull()
    .default(false),
  nextVersion: integer('next_version').notNull().default(1),
  matched: integer().notNull().default(0),
  checked: integer().notNull().default(0),
  published: integer().notNull().default(0),
  refusedHosts: integer('refused_hosts').notNull().default(0),
  listOutcome: text('list_outcome'),
});

export const slackEmojiCatalog = sqliteTable(
  'slack_emoji_catalog',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    shortcode: text().notNull(),
    assetKey: text('asset_key'),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.shortcode] }),
    index('slack_emoji_catalog_asset').on(t.sourceId, t.assetKey),
  ],
);

export const slackEmojiPicture = sqliteTable(
  'slack_emoji_picture',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    assetKey: text('asset_key').notNull(),
    version: integer(),
    mediaType: text('media_type', {
      enum: ['image/png', 'image/gif', 'image/jpeg'],
    }),
    originalSize: integer('original_size').notNull().default(0),
    stillSize: integer('still_size').notNull().default(0),
    original: blob({ mode: 'buffer' }),
    still: blob({ mode: 'buffer' }),
    etag: text(),
    modified: text(),
    outcome: text().notNull(),
    tryAgainAfter: integer('try_again_after').notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.assetKey] })],
);
