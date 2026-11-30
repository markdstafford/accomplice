import { sql } from 'drizzle-orm';
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const sources = sqliteTable(
  'sources',
  {
    id: text().primaryKey().notNull(),
    kind: text({ enum: ['slack'] })
      .notNull()
      .unique(),
    displayName: text('display_name').notNull(),
    status: text({ enum: ['connected', 'disconnected'] }).notNull(),
    createdAt: integer('created_at_ms').notNull(),
    identityLocked: integer('identity_locked', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (s) => [
    check('source_kind', sql`${s.kind} = 'slack'`),
    check('source_status', sql`${s.status} IN ('connected', 'disconnected')`),
    check('source_identity_locked', sql`${s.identityLocked} IN (0, 1)`),
  ],
);
export const slackConnections = sqliteTable(
  'slack_connections',
  {
    sourceId: text('source_id')
      .primaryKey()
      .notNull()
      .references(() => sources.id),
    workspaceId: text('workspace_id').notNull(),
    workspaceName: text('workspace_name').notNull(),
    workspaceDomain: text('workspace_domain').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    slackUserDisplayName: text('slack_user_display_name'),
    appId: text('app_id').notNull(),
    grantedScopes: text('granted_scopes', { mode: 'json' }).notNull(),
    userSecretRef: text('user_secret_ref').notNull(),
    appSecretRef: text('app_secret_ref').notNull(),
    lastValidatedAt: integer('last_validated_at_ms').notNull(),
  },
  (s) => [
    check('slack_distinct_refs', sql`${s.userSecretRef} != ${s.appSecretRef}`),
    check(
      'slack_granted_scopes',
      sql`json_valid(${s.grantedScopes}) AND json_type(${s.grantedScopes}) = 'array'`,
    ),
  ],
);
export const sourceHealthRows = sqliteTable(
  'source_health',
  {
    sourceId: text('source_id')
      .primaryKey()
      .notNull()
      .references(() => sources.id),
    accessCheckPending: integer('access_check_pending', { mode: 'boolean' }),
    conversationCheckPending: integer('conversation_check_pending', {
      mode: 'boolean',
    }),
    coverageLimits: text('coverage_limits', { mode: 'json' }),
    live: text({ mode: 'json' }).notNull(),
    history: text({ mode: 'json' }).notNull(),
    accessIssue: text('access_issue', { mode: 'json' }),
    validationNotice: text('validation_notice', { mode: 'json' }),
    rateLimitDelay: text('rate_limit_delay', { mode: 'json' }),
    connectorRateLimitDelay: text('connector_rate_limit_delay', {
      mode: 'json',
    }),
    updatedAt: integer('updated_at_ms').notNull(),
  },
  (s) => [
    check(
      'source_live_json',
      sql`json_valid(${s.live}) AND json_type(${s.live}) = 'object'`,
    ),
    check(
      'source_history_json',
      sql`json_valid(${s.history}) AND json_type(${s.history}) = 'object'`,
    ),
    check(
      'source_access_issue_json',
      sql`${s.accessIssue} IS NULL OR (json_valid(${s.accessIssue}) AND json_type(${s.accessIssue}) = 'object')`,
    ),
    check(
      'source_validation_notice_json',
      sql`${s.validationNotice} IS NULL OR (json_valid(${s.validationNotice}) AND json_type(${s.validationNotice}) = 'object')`,
    ),
    check(
      'source_rate_limit_delay_json',
      sql`${s.rateLimitDelay} IS NULL OR (json_valid(${s.rateLimitDelay}) AND json_type(${s.rateLimitDelay}) = 'object')`,
    ),
    check(
      'source_connector_delay_json',
      sql`${s.connectorRateLimitDelay} IS NULL OR (json_valid(${s.connectorRateLimitDelay}) AND json_type(${s.connectorRateLimitDelay}) = 'object')`,
    ),
  ],
);
