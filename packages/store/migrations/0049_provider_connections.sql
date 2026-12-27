-- AI settings start over: AI is off, no model is chosen, and earlier sign-ins and
-- models are history. Work that was waiting keeps its place and its retry time.
--
-- The writer runs this in one transaction, so references are deferred during the
-- rebuilds and checked before the end.
PRAGMA defer_foreign_keys=ON;
--> statement-breakpoint
CREATE TABLE `ai_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`endpoint_id` text,
	`state` text NOT NULL,
	`billing` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`generation` integer DEFAULT 1 NOT NULL,
	`active_binding` integer,
	`pause` text,
	`availability` text,
	`next_check_at_ms` integer,
	`trial_call` text,
	`sign_in` text,
	`lists_models` integer DEFAULT true NOT NULL,
	`catalog_version` integer DEFAULT 0 NOT NULL,
	`catalog_checked_at_ms` integer,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`id`,`active_binding`) REFERENCES `ai_subscription_bindings`(`connection_id`,`revision`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_connections_state" CHECK("ai_connections"."state" IN ('setup', 'active', 'disconnected')),
	CONSTRAINT "ai_connections_billing" CHECK("ai_connections"."billing" IN ('subscription', 'pay-as-you-go', 'unknown')),
	CONSTRAINT "ai_connections_active" CHECK("ai_connections"."state" <> 'active' OR "ai_connections"."active_binding" IS NOT NULL),
	CONSTRAINT "ai_connections_versions" CHECK("ai_connections"."version" >= 1 AND "ai_connections"."generation" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_connection_endpoint` ON `ai_connections` (`endpoint_id`) WHERE "ai_connections"."state" <> 'disconnected';
--> statement-breakpoint
CREATE TABLE `__new_ai_subscription_bindings` (
	`revision` integer PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`binding` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_binding_ordinal_positive" CHECK("__new_ai_subscription_bindings"."ordinal" >= 1)
);
--> statement-breakpoint
INSERT INTO __new_ai_subscription_bindings (revision, connection_id, ordinal, binding)
SELECT revision, 'claude-team-history', revision, binding FROM ai_subscription_bindings;
--> statement-breakpoint
DROP TABLE `ai_subscription_bindings`;
--> statement-breakpoint
ALTER TABLE `__new_ai_subscription_bindings` RENAME TO `ai_subscription_bindings`;
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_binding_ordinal` ON `ai_subscription_bindings` (`connection_id`,`ordinal`);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_binding_connection` ON `ai_subscription_bindings` (`connection_id`,`revision`);
--> statement-breakpoint
-- Earlier Claude Team approvals belong to one disconnected connection.
INSERT INTO ai_connections (id, kind, label, state, billing)
SELECT 'claude-team-history', 'claude-subscription', 'Claude Team', 'disconnected', 'subscription'
WHERE EXISTS (SELECT 1 FROM ai_subscription_bindings);
--> statement-breakpoint
CREATE TABLE `__new_ai_subscription_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`binding` integer NOT NULL,
	`generation` integer NOT NULL,
	`basis` text NOT NULL,
	`input` text NOT NULL,
	`recipe` text NOT NULL,
	`handoff` text,
	`continuation` integer,
	`status` text NOT NULL,
	FOREIGN KEY (`connection_id`,`binding`) REFERENCES `ai_subscription_bindings`(`connection_id`,`revision`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
INSERT INTO __new_ai_subscription_calls
  (id, connection_id, binding, generation, basis, input, recipe, handoff, continuation, status)
SELECT id, 'claude-team-history', binding, generation, basis, input, recipe, handoff, continuation, status
FROM ai_subscription_calls;
--> statement-breakpoint
DROP TABLE `ai_subscription_calls`;
--> statement-breakpoint
ALTER TABLE `__new_ai_subscription_calls` RENAME TO `ai_subscription_calls`;
--> statement-breakpoint
CREATE INDEX `ai_subscription_calls_input` ON `ai_subscription_calls` (`input`);
--> statement-breakpoint
CREATE INDEX `ai_subscription_calls_connection` ON `ai_subscription_calls` (`connection_id`,`status`);
--> statement-breakpoint
CREATE TABLE `__new_ai_profile_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`profile_id` text NOT NULL,
	`revision_number` integer NOT NULL,
	`name` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`model` text NOT NULL,
	`settings` text NOT NULL,
	`target` text NOT NULL,
	`endpoint_id` text,
	FOREIGN KEY (`profile_id`) REFERENCES `ai_profiles`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_revision_number" CHECK("__new_ai_profile_revisions"."revision_number" >= 1),
	CONSTRAINT "ai_revision_target_json" CHECK(json_valid("__new_ai_profile_revisions"."target")),
	CONSTRAINT "ai_revision_settings_json" CHECK(json_valid("__new_ai_profile_revisions"."settings")),
	CONSTRAINT "ai_revision_target_ref" CHECK((json_extract("__new_ai_profile_revisions"."target", '$.kind') IN ('local', 'subscription') AND "__new_ai_profile_revisions"."endpoint_id" IS NULL) OR
    (json_extract("__new_ai_profile_revisions"."target", '$.kind') = 'remote' AND "__new_ai_profile_revisions"."endpoint_id" IS NOT NULL AND "__new_ai_profile_revisions"."endpoint_id" IS json_extract("__new_ai_profile_revisions"."target", '$.endpointId')) OR
    (json_extract("__new_ai_profile_revisions"."target", '$.kind') = 'remote' AND "__new_ai_profile_revisions"."endpoint_id" IS NULL AND json_extract("__new_ai_profile_revisions"."target", '$.connectionId') IS NOT NULL AND json_extract("__new_ai_profile_revisions"."target", '$.endpointId') IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_ai_profile_revisions`("id", "profile_id", "revision_number", "name", "created_at_ms", "model", "settings", "target", "endpoint_id") SELECT "id", "profile_id", "revision_number", "name", "created_at_ms", "model", "settings", "target", "endpoint_id" FROM `ai_profile_revisions`;
--> statement-breakpoint
DROP TABLE `ai_profile_revisions`;
--> statement-breakpoint
ALTER TABLE `__new_ai_profile_revisions` RENAME TO `ai_profile_revisions`;
--> statement-breakpoint
CREATE INDEX `ai_revision_endpoint` ON `ai_profile_revisions` (`endpoint_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_revision_number_unique` ON `ai_profile_revisions` (`profile_id`,`revision_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_id_unique` ON `ai_profile_revisions` (`profile_id`,`id`);
--> statement-breakpoint
CREATE TABLE `ai_connection_models` (
	`connection_id` text NOT NULL,
	`type` text NOT NULL,
	`model_id` text NOT NULL,
	`source` text NOT NULL,
	`capabilities` text NOT NULL,
	`binding` integer NOT NULL,
	`catalog_version` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `type`, `model_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`connection_id`,`binding`) REFERENCES `ai_subscription_bindings`(`connection_id`,`revision`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_connection_models_type" CHECK("ai_connection_models"."type" IN ('language', 'embedding')),
	CONSTRAINT "ai_connection_models_source" CHECK("ai_connection_models"."source" IN ('listed', 'typed'))
);
--> statement-breakpoint
CREATE TABLE `ai_language_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`main_profile_id` text,
	`enabled` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`main_profile_id`) REFERENCES `ai_profiles`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_language_settings_one" CHECK("ai_language_settings"."id" = 1),
	CONSTRAINT "ai_language_settings_enabled" CHECK("ai_language_settings"."enabled" = 0 OR "ai_language_settings"."main_profile_id" IS NOT NULL),
	CONSTRAINT "ai_language_settings_version" CHECK("ai_language_settings"."version" >= 1)
);
--> statement-breakpoint
INSERT INTO ai_language_settings (id) VALUES (1);
--> statement-breakpoint
CREATE TABLE `ai_check_routes` (
	`check_kind` text NOT NULL,
	`step_key` text NOT NULL,
	`profile_id` text,
	`follows_main` integer DEFAULT true NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`check_kind`, `step_key`),
	FOREIGN KEY (`profile_id`) REFERENCES `ai_profiles`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_check_routes_choice" CHECK("ai_check_routes"."follows_main" = 1 OR "ai_check_routes"."profile_id" IS NOT NULL),
	CONSTRAINT "ai_check_routes_version" CHECK("ai_check_routes"."version" >= 1)
);
--> statement-breakpoint
INSERT INTO ai_check_routes (check_kind, step_key) VALUES
  ('grouping', 'pair'), ('grouping', 'split'), ('grouping', 'cut-recheck'),
  ('details', 'properties'), ('summary', 'summary'), ('outcome', 'evidence'),
  ('topics', 'assignment'), ('new-requests', 'generation'),
  ('answered-requests', 'reply'), ('attention', 'rules');
--> statement-breakpoint
ALTER TABLE `ai_credentials` ADD `key_version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE ai_credentials SET key_version = version;
--> statement-breakpoint
-- Only Search keeps its model and the proof that it runs here.
DROP TABLE `ai_subscription`;
--> statement-breakpoint
DELETE FROM ai_routes WHERE task <> 'embedding';
--> statement-breakpoint
DELETE FROM ai_target_checks WHERE revision_id IN (
  SELECT r.id FROM ai_profile_revisions r JOIN ai_profiles p ON p.id = r.profile_id
  WHERE p.kind = 'language'
);
--> statement-breakpoint
ALTER TABLE `ai_target_checks` ADD `binding` integer;
--> statement-breakpoint
ALTER TABLE `ai_target_checks` DROP COLUMN `endpoint_version`;
--> statement-breakpoint
ALTER TABLE `ai_target_checks` DROP COLUMN `credential_version`;
--> statement-breakpoint
DELETE FROM ai_endpoint_runtime;
--> statement-breakpoint
DELETE FROM ai_timeout_diagnostics
WHERE operation = 'language' OR destination IN (SELECT id FROM ai_endpoints);
--> statement-breakpoint
-- A model was asked and no answer was saved. Give back one reservation for each
-- such send. The ledger names the budget when there is a ledger row.
WITH unresolved AS (
  SELECT basis FROM ai_subscription_calls WHERE status IN ('possible', 'held')
  UNION ALL
  SELECT r.basis FROM ai_check_retry r
  WHERE r.task <> 'embedding' AND r.state = 'sending' AND r.mode <> 'next-day'
    AND NOT EXISTS (SELECT 1 FROM ai_subscription_calls c WHERE c.id = r.call_id)
), released AS (
  SELECT basis, count(*) AS sends FROM unresolved GROUP BY basis
)
UPDATE ai_input_budgets SET reservations = max(0, reservations - released.sends)
FROM released WHERE ai_input_budgets.id = released.basis;
--> statement-breakpoint
-- Work that waited for old setup, for a review, for an endpoint to recover or for a
-- new model looks again at its current input. It then waits for its own step, so
-- nothing is sent from a saved request. A saved retry keeps its place and its time.
UPDATE jobs SET state = 'pending', blocked_reason = NULL
WHERE state = 'blocked' AND (
  (blocked_reason LIKE 'needs-setup:route:%' AND blocked_reason <> 'needs-setup:route:embedding')
  OR blocked_reason LIKE 'ai-subscription-hold:%'
  OR (type <> 'embed' AND (
    blocked_reason LIKE 'ai-endpoint-paused:%'
    OR (blocked_reason LIKE 'ai-failed-input:%' AND NOT EXISTS (
      SELECT 1 FROM ai_check_retry r WHERE r.state <> 'inline'
        AND 'ai-failed-input:' || r.logical_key = jobs.blocked_reason
    ))
  ))
) AND NOT EXISTS (
  SELECT 1 FROM jobs other WHERE other.key = jobs.key AND other.state = 'pending'
);
--> statement-breakpoint
DELETE FROM job_wakes WHERE reason LIKE 'ai-subscription-hold:%'
  OR reason LIKE 'ai-endpoint-paused:%'
  OR (reason LIKE 'needs-setup:route:%' AND reason <> 'needs-setup:route:embedding');
--> statement-breakpoint
UPDATE ai_subscription_calls SET status = 'settled',
  handoff = CASE WHEN handoff = 'not-sent' THEN 'not-sent' ELSE 'indeterminate' END
WHERE status IN ('possible', 'held');
--> statement-breakpoint
UPDATE ai_usage SET outcome = 'indeterminate'
WHERE outcome = 'started' AND task <> 'embedding';
--> statement-breakpoint
-- The service that owned a running model job is gone. End its lease now.
UPDATE jobs SET lease_expires_at = 0
WHERE state = 'running' AND (
  id IN (SELECT job_id FROM ai_check_retry WHERE task <> 'embedding' AND state <> 'stopped')
  OR id IN (SELECT job_id FROM ai_job_resolutions WHERE task <> 'embedding')
);
--> statement-breakpoint
DELETE FROM ai_job_resolutions WHERE task <> 'embedding' AND EXISTS (
  SELECT 1 FROM jobs j WHERE j.id = ai_job_resolutions.job_id
    AND j.state IN ('pending', 'running', 'blocked')
);
--> statement-breakpoint
ALTER TABLE `attention_refresh` DROP COLUMN `route_identity`;
--> statement-breakpoint
ALTER TABLE `ai_check_retry` ADD `recipe` text;
--> statement-breakpoint
UPDATE ai_check_retry SET recipe = CASE task
  WHEN 'conversation-properties' THEN 'properties'
  WHEN 'conversation-summary' THEN 'summary'
  WHEN 'outcome-evidence' THEN 'outcome-evidence'
  WHEN 'topic-assignment' THEN 'topic-assignment'
  WHEN 'attention' THEN CASE check_kind
    WHEN 'new-requests' THEN 'ask-generation'
    WHEN 'answered-requests' THEN 'ask-reply'
    ELSE 'unstructured-rules' END
  WHEN 'grouping-judge' THEN (
    SELECT CASE
      WHEN j.payload ->> '$.kind' = 'pair' THEN 'grouping-pair'
      WHEN j.payload ->> '$.cut' IS NOT NULL THEN 'grouping-cut-recheck'
      ELSE 'grouping-split' END
    FROM jobs j WHERE j.id = ai_check_retry.job_id)
  END;
--> statement-breakpoint
-- An interrupted send waits as long as any other unanswered send. Its first retry
-- is prompt and later ones follow 1, 2, 4, 8, 16 and 24 hours.
UPDATE ai_check_retry SET
  state = 'waiting',
  reason = 'send-unknown',
  due_at = sent_at + CASE WHEN phase = 0 THEN 0 ELSE 3600000 * min(1 << (phase - 1), 24) END,
  phase = min(phase + 1, 6)
WHERE task <> 'embedding' AND state = 'sending';
--> statement-breakpoint
UPDATE ai_check_retry SET
  state = CASE state WHEN 'released' THEN 'waiting' ELSE state END,
  reason = CASE reason
    WHEN 'team-permission' THEN 'needs-setup'
    WHEN 'team-review' THEN 'send-unknown'
    ELSE reason END,
  due_at = CASE WHEN state IN ('waiting', 'released') THEN coalesce(due_at, changed_at) ELSE due_at END,
  destination = 'needs-setup',
  batch = 0,
  call_id = NULL,
  attempt = NULL,
  diagnostic = NULL
WHERE task <> 'embedding';
--> statement-breakpoint
CREATE TRIGGER ai_revision_immutable_update BEFORE UPDATE ON ai_profile_revisions
BEGIN SELECT RAISE(ABORT, 'AI revisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_revision_immutable_delete BEFORE DELETE ON ai_profile_revisions
BEGIN SELECT RAISE(ABORT, 'AI revisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_subscription_binding_immutable_update BEFORE UPDATE ON ai_subscription_bindings
BEGIN SELECT RAISE(ABORT, 'Subscription bindings are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_subscription_binding_immutable_delete BEFORE DELETE ON ai_subscription_bindings
BEGIN SELECT RAISE(ABORT, 'Subscription bindings are immutable'); END;
--> statement-breakpoint
CREATE TEMP TABLE check_ai_connections (violations INTEGER NOT NULL CHECK (violations = 0));
--> statement-breakpoint
INSERT INTO check_ai_connections SELECT count(*) FROM pragma_foreign_key_check;
--> statement-breakpoint
DROP TABLE check_ai_connections;
--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;
