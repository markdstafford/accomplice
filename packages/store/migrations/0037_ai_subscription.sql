CREATE TABLE `ai_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_subscription_bindings` (
	`revision` integer PRIMARY KEY NOT NULL,
	`binding` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_subscription_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`binding` integer NOT NULL,
	`generation` integer NOT NULL,
	`basis` text NOT NULL,
	`input` text NOT NULL,
	`recipe` text NOT NULL,
	`handoff` text,
	`continuation` integer,
	`status` text NOT NULL,
	FOREIGN KEY (`binding`) REFERENCES `ai_subscription_bindings`(`revision`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `ai_subscription_calls_input` ON `ai_subscription_calls` (`input`);--> statement-breakpoint
-- The writer wraps migration batches in a transaction, so foreign_keys=OFF
-- would be ignored. Defer the references during the rebuild and check actual
-- integrity after recreating the parent indexes, before clearing the deferrals.
PRAGMA defer_foreign_keys=ON;--> statement-breakpoint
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
    (json_extract("__new_ai_profile_revisions"."target", '$.kind') = 'remote' AND "__new_ai_profile_revisions"."endpoint_id" IS NOT NULL AND "__new_ai_profile_revisions"."endpoint_id" = json_extract("__new_ai_profile_revisions"."target", '$.endpointId')))
);
--> statement-breakpoint
INSERT INTO `__new_ai_profile_revisions`("id", "profile_id", "revision_number", "name", "created_at_ms", "model", "settings", "target", "endpoint_id") SELECT "id", "profile_id", "revision_number", "name", "created_at_ms", "model", "settings", "target", "endpoint_id" FROM `ai_profile_revisions`;--> statement-breakpoint
DROP TABLE `ai_profile_revisions`;--> statement-breakpoint
ALTER TABLE `__new_ai_profile_revisions` RENAME TO `ai_profile_revisions`;--> statement-breakpoint
CREATE INDEX `ai_revision_endpoint` ON `ai_profile_revisions` (`endpoint_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_revision_number_unique` ON `ai_profile_revisions` (`profile_id`,`revision_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_id_unique` ON `ai_profile_revisions` (`profile_id`,`id`);
--> statement-breakpoint
CREATE TEMP TABLE check_ai_revision_rebuild (violations INTEGER NOT NULL CHECK (violations = 0));
--> statement-breakpoint
INSERT INTO check_ai_revision_rebuild SELECT count(*) FROM pragma_foreign_key_check;
--> statement-breakpoint
DROP TABLE check_ai_revision_rebuild;
--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;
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
