import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { z } from 'zod';
import { sources } from '../schema/sources.js';
import type {
  accountKind,
  activityInput,
  SourceObservation,
  DisplaySeed,
  identity,
  mention,
  placeType,
  reaction,
  recordVisibility,
  visibleLink,
  SourceVersion,
  MessageVersion,
  ParsedMessageBody,
} from './types.js';
type Identity = z.infer<typeof identity>;
function base<V>() {
  return {
    id: text().primaryKey().notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    identifier: text().notNull(),
    link: text(),
    sourceVersion: text('source_version', { mode: 'json' })
      .$type<V>()
      .notNull(),
    materialVersion: integer('material_version').notNull(),
  };
}
export const sourceAccounts = sqliteTable(
  'source_accounts',
  {
    ...base<SourceVersion>(),
    name: text(),
    handle: text(),
    kind: text().$type<z.infer<typeof accountKind>>().notNull(),
    ordered: integer({ mode: 'boolean' }).notNull().default(true),
    photo: text(),
    nameSeed: text('name_seed', { mode: 'json' }).$type<DisplaySeed>(),
    photoSeed: text('photo_seed', { mode: 'json' }).$type<DisplaySeed>(),
    kindObservation: text('kind_observation', {
      mode: 'json',
    }).$type<SourceObservation>(),
    nameObservation: text('name_observation', {
      mode: 'json',
    }).$type<SourceObservation>(),
    photoObservation: text('photo_observation', {
      mode: 'json',
    }).$type<SourceObservation>(),
    destinationObservation: text('destination_observation', {
      mode: 'json',
    }).$type<SourceObservation>(),
    deactivated: integer({ mode: 'boolean' }),
    homeWorkspace: text('home_workspace'),
  },
  (t) => [unique().on(t.sourceId, t.identifier)],
);
export const sourcePlaces = sqliteTable(
  'source_places',
  {
    ...base<SourceVersion>(),
    type: text().$type<z.infer<typeof placeType> | 'unknown'>().notNull(),
    ordered: integer({ mode: 'boolean' }).notNull().default(true),
    referenceOnly: integer('reference_only', { mode: 'boolean' })
      .notNull()
      .default(false),
    destinationObservation: text('destination_observation', {
      mode: 'json',
    }).$type<SourceObservation>(),
    dmPeer: text('dm_peer'),
    archived: integer({ mode: 'boolean' }).notNull().default(false),
    removed: integer({ mode: 'boolean' }).notNull().default(false),
    name: text(),
    externallyShared: integer('externally_shared', { mode: 'boolean' }),
  },
  (t) => [unique().on(t.sourceId, t.identifier)],
);
export const sourcePlaceAccess = sqliteTable(
  'source_place_access',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    place: text().notNull(),
    viewer: text().notNull(),
    visible: integer({ mode: 'boolean' }).notNull(),
    epoch: integer().notNull().default(0),
    sourceVersion: text('source_version', { mode: 'json' })
      .$type<SourceVersion>()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.place, t.viewer] })],
);
export const sourceMessages = sqliteTable(
  'source_messages',
  {
    ...base<MessageVersion>(),
    placeId: text('place_id').notNull(),
    author: text({ mode: 'json' }).$type<Identity>(),
    parentId: text('parent_id'),
    timestamp: text().notNull(),
    sourceTime: integer('source_time_ms').notNull(),
    text: text(),
    mentions: text({ mode: 'json' })
      .$type<z.infer<typeof mention>[]>()
      .notNull(),
    links: text({ mode: 'json' })
      .$type<z.infer<typeof visibleLink>[]>()
      .notNull(),
    reactions: text({ mode: 'json' })
      .$type<z.infer<typeof reaction>[]>()
      .notNull(),
    attachmentNames: text('attachment_names', { mode: 'json' })
      .$type<string[]>()
      .notNull(),
    edited: text(),
    qualifyingEdit: text('qualifying_edit'),
    qualifyingPost: integer('qualifying_post', { mode: 'boolean' })
      .notNull()
      .default(true),
    deleted: integer({ mode: 'boolean' }).notNull(),
    originalMissing: integer('original_missing', { mode: 'boolean' })
      .notNull()
      .default(false),
    observation: integer(),
  },
  (t) => [
    unique().on(t.sourceId, t.identifier),
    index('source_messages_place_time').on(t.sourceId, t.placeId, t.sourceTime),
    index('source_messages_parent').on(t.sourceId, t.parentId),
    index('source_messages_activity').on(t.sourceId, t.sourceTime),
    index('source_messages_author_time').on(
      t.sourceId,
      sql`json_extract(author,'$.identifier')`,
      t.sourceTime,
    ),
  ],
);
// Kept apart from reader-facing records: a read of the legacy original must
// not fetch or decode the translation payload.
export const sourceMessageBodies = sqliteTable('source_message_bodies', {
  messageId: text('message_id')
    .primaryKey()
    .notNull()
    .references(() => sourceMessages.id, { onDelete: 'cascade' }),
  markdown: text().notNull(),
  evidence: text({ mode: 'json' })
    .$type<{
      revision: MessageVersion;
      original: ParsedMessageBody;
      context: object;
      translation: unknown;
    }>()
    .notNull(),
});
export const sourceEmoji = sqliteTable(
  'source_emoji',
  {
    id: text().primaryKey().notNull(),
    shortcode: text().notNull(),
    workspaceId: text('workspace_id'),
    sourceId: text('source_id').references(() => sources.id),
    placeIdentifier: text('place_identifier'),
  },
  (t) => [
    check(
      'source_emoji_scope',
      sql`(${t.workspaceId} IS NOT NULL AND ${t.sourceId} IS NULL AND ${t.placeIdentifier} IS NULL)
        OR (${t.workspaceId} IS NULL AND ${t.sourceId} IS NOT NULL AND ${t.placeIdentifier} IS NOT NULL)`,
    ),
    uniqueIndex('source_emoji_workspace')
      .on(t.workspaceId, t.shortcode)
      .where(sql`${t.workspaceId} IS NOT NULL`),
    uniqueIndex('source_emoji_place')
      .on(t.sourceId, t.placeIdentifier, t.shortcode)
      .where(sql`${t.workspaceId} IS NULL`),
  ],
);
export const sourceMessageThreads = sqliteTable(
  'source_message_thread',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    identifier: text().notNull(),
    revision: text().notNull(),
    sequence: integer().notNull(),
    activity: integer('activity_ms').notNull(),
    latest: text(),
    count: integer(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.identifier] }),
    index('source_threads_activity').on(t.sourceId, t.activity),
  ],
);
export const sourceReactionOrder = sqliteTable(
  'source_reaction_order',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    identifier: text().notNull(),
    reaction: text().notNull(),
    user: text().notNull(),
    revision: text().notNull(),
    sequence: integer().notNull(),
    present: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.identifier, t.reaction, t.user] }),
  ],
);
export const sourceActivities = sqliteTable(
  'source_activities',
  {
    ...base<SourceVersion>(),
    visibility: text({ mode: 'json' }).$type<
      z.infer<typeof recordVisibility>
    >(),
    affectedKind: text('affected_kind')
      .$type<z.infer<typeof activityInput>['affectedKind']>()
      .notNull(),
    affectedSourceId: text('affected_source_id').notNull(),
    affectedIdentifier: text('affected_identifier').notNull(),
    actor: text({ mode: 'json' }).$type<Identity>(),
    sourceTime: integer('source_time_ms').notNull(),
    type: text().notNull(),
    result: text({ mode: 'json' })
      .$type<z.infer<typeof activityInput>['result']>()
      .notNull(),
  },
  (t) => [
    unique().on(t.sourceId, t.identifier),
    index('source_activities_actor').on(
      sql`json_extract(actor, '$.sourceId')`,
      sql`json_extract(actor, '$.identifier')`,
    ),
    index('source_activities_affected_time').on(
      t.affectedKind,
      t.affectedSourceId,
      t.affectedIdentifier,
      t.sourceTime,
    ),
  ],
);
export const sourceWorkItems = sqliteTable(
  'source_work_items',
  {
    ...base<SourceVersion>(),
    visibility: text({ mode: 'json' }).$type<
      z.infer<typeof recordVisibility>
    >(),
    title: text().notNull(),
    state: text().notNull(),
    assignee: text({ mode: 'json' }).$type<Identity>(),
    requestedActors: text('requested_actors', { mode: 'json' })
      .$type<Identity[]>()
      .notNull(),
  },
  (t) => [unique().on(t.sourceId, t.identifier)],
);

// Native stream identities are immutable; version counts changes to adjacency and eligibility.
export const sourceStreamVersions = sqliteTable(
  'source_stream_versions',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => sources.id),
    place: text().notNull(),
    stream: text().notNull(),
    version: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.place, t.stream] })],
);
