import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import type { BindingEvidence } from '../connections.js';
import type { LanguageCapabilities } from '../models.js';
import { aiEndpoints, aiProfiles } from '../schema.js';
import type { Availability, ConnectionPause } from '../sessions.js';
import type { SignIn } from '../sign-ins.js';

const connectionStates = ['setup', 'active', 'disconnected'] as const;
export const billingModes = [
  'subscription',
  'pay-as-you-go',
  'unknown',
] as const;
const oneOf = (column: AnySQLiteColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.raw(values.map((value) => "'" + value + "'").join(', '))})`;

/** One signed-in account or API provider. It names no model. */
export const aiConnections = sqliteTable(
  'ai_connections',
  {
    id: text().primaryKey(),
    /** The adapter that runs this connection. Not a closed list. */
    kind: text().notNull(),
    label: text().notNull(),
    endpointId: text('endpoint_id').references(() => aiEndpoints.id, {
      onDelete: 'restrict',
    }),
    state: text({ enum: connectionStates }).notNull(),
    billing: text({ enum: billingModes }).notNull(),
    /** Fences an owner's edit. */
    version: integer().notNull().default(1),
    /** Changes when a permit issued before now must not be used. */
    generation: integer().notNull().default(1),
    activeBinding: integer('active_binding'),
    pause: text({ mode: 'json' }).$type<ConnectionPause>(),
    availability: text({ mode: 'json' }).$type<Availability>(),
    nextCheckAtMs: integer('next_check_at_ms'),
    trialCall: text('trial_call'),
    /** The attempt to sign in that is under way, or how the last one ended. */
    signIn: text('sign_in', { mode: 'json' }).$type<SignIn>(),
    listsModels: integer('lists_models', { mode: 'boolean' })
      .notNull()
      .default(true),
    catalogVersion: integer('catalog_version').notNull().default(0),
    catalogCheckedAtMs: integer('catalog_checked_at_ms'),
  },
  (t) => [
    foreignKey({
      name: 'ai_connections_active_binding',
      columns: [t.id, t.activeBinding],
      foreignColumns: [
        aiSubscriptionBindings.connectionId,
        aiSubscriptionBindings.id,
      ],
    }).onDelete('restrict'),
    uniqueIndex('ai_connection_endpoint')
      .on(t.endpointId)
      .where(sql`${t.state} <> 'disconnected'`),
    check('ai_connections_state', oneOf(t.state, connectionStates)),
    check('ai_connections_billing', oneOf(t.billing, billingModes)),
    check(
      'ai_connections_active',
      sql`${t.state} <> 'active' OR ${t.activeBinding} IS NOT NULL`,
    ),
    check(
      'ai_connections_versions',
      sql`${t.version} >= 1 AND ${t.generation} >= 1`,
    ),
  ],
);

/** What the owner approved: an account, or an address and key. Append only. */
export const aiSubscriptionBindings = sqliteTable(
  'ai_subscription_bindings',
  {
    id: integer('revision').primaryKey({ autoIncrement: false }),
    connectionId: text('connection_id')
      .notNull()
      .references((): AnySQLiteColumn => aiConnections.id, {
        onDelete: 'restrict',
      }),
    ordinal: integer().notNull(),
    evidence: text('binding', { mode: 'json' })
      .$type<BindingEvidence>()
      .notNull(),
  },
  (t) => [
    unique('ai_binding_ordinal').on(t.connectionId, t.ordinal),
    unique('ai_binding_connection').on(t.connectionId, t.id),
    check('ai_binding_ordinal_positive', sql`${t.ordinal} >= 1`),
  ],
);

/** One row for each send on any connection, saved before the send starts. */
export const aiSubscriptionCalls = sqliteTable(
  'ai_subscription_calls',
  {
    id: text().primaryKey(),
    connectionId: text('connection_id').notNull(),
    binding: integer().notNull(),
    generation: integer().notNull(),
    basis: text().notNull(),
    input: text().notNull(),
    /** The language step, or `probe`. */
    recipe: text().notNull(),
    handoff: text({ enum: ['confirmed', 'not-sent', 'indeterminate'] }),
    continuation: integer({ mode: 'boolean' }),
    status: text({ enum: ['possible', 'held', 'settled'] }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ai_subscription_calls_binding',
      columns: [t.connectionId, t.binding],
      foreignColumns: [
        aiSubscriptionBindings.connectionId,
        aiSubscriptionBindings.id,
      ],
    }).onDelete('restrict'),
    index('ai_subscription_calls_input').on(t.input),
    index('ai_subscription_calls_connection').on(t.connectionId, t.status),
  ],
);

export const aiConnectionModels = sqliteTable(
  'ai_connection_models',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => aiConnections.id, { onDelete: 'restrict' }),
    type: text({ enum: ['language', 'embedding'] }).notNull(),
    modelId: text('model_id').notNull(),
    source: text({ enum: ['listed', 'typed'] }).notNull(),
    capabilities: text({ mode: 'json' }).$type<ModelCapabilities>().notNull(),
    binding: integer().notNull(),
    catalogVersion: integer('catalog_version').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.connectionId, t.type, t.modelId] }),
    foreignKey({
      name: 'ai_connection_models_binding',
      columns: [t.connectionId, t.binding],
      foreignColumns: [
        aiSubscriptionBindings.connectionId,
        aiSubscriptionBindings.id,
      ],
    }).onDelete('restrict'),
    check(
      'ai_connection_models_type',
      oneOf(t.type, ['language', 'embedding']),
    ),
    check('ai_connection_models_source', oneOf(t.source, ['listed', 'typed'])),
  ],
);
export type ModelCapabilities = LanguageCapabilities & {
  nativeSchema?: boolean | undefined;
};

/** One row: the main model and the switch for every language check. */
export const aiLanguageSettings = sqliteTable(
  'ai_language_settings',
  {
    id: integer().primaryKey({ autoIncrement: false }),
    mainProfileId: text('main_profile_id').references(() => aiProfiles.id, {
      onDelete: 'restrict',
    }),
    enabled: integer({ mode: 'boolean' }).notNull().default(false),
    version: integer().notNull().default(1),
    /** How many checks all connections together may send in one local day. */
    dailyCheckLimit: integer('daily_check_limit').notNull().default(1000),
  },
  (t) => [
    check(
      'ai_language_settings_daily_limit',
      sql`${t.dailyCheckLimit} BETWEEN 1 AND 999999999`,
    ),
    check('ai_language_settings_one', sql`${t.id} = 1`),
    check(
      'ai_language_settings_enabled',
      sql`${t.enabled} = 0 OR ${t.mainProfileId} IS NOT NULL`,
    ),
    check('ai_language_settings_version', sql`${t.version} >= 1`),
  ],
);

/** The model each step uses. A follower holds a copy of the main choice. */
export const aiCheckRoutes = sqliteTable(
  'ai_check_routes',
  {
    check: text('check_kind').notNull(),
    step: text('step_key').notNull(),
    profileId: text('profile_id').references(() => aiProfiles.id, {
      onDelete: 'restrict',
    }),
    followsMain: integer('follows_main', { mode: 'boolean' })
      .notNull()
      .default(true),
    version: integer().notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.check, t.step] }),
    check(
      'ai_check_routes_choice',
      sql`${t.followsMain} = 1 OR ${t.profileId} IS NOT NULL`,
    ),
    check('ai_check_routes_version', sql`${t.version} >= 1`),
  ],
);
