CREATE TABLE `ai_call_intents` (
	`call_id` text PRIMARY KEY NOT NULL,
	`endpoint_id` text NOT NULL,
	`endpoint_version` integer NOT NULL,
	`credential_version` integer,
	`binding` text NOT NULL,
	`generation` integer NOT NULL,
	`revision_id` text NOT NULL,
	`task` text NOT NULL,
	`operation` text NOT NULL,
	`basis_id` text,
	`deadline_ms` integer NOT NULL,
	`recheck_at_ms` integer,
	`headroom_wait` integer DEFAULT false NOT NULL,
	CONSTRAINT "ai_call_task" CHECK("ai_call_intents"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_call_operation" CHECK("ai_call_intents"."operation" IN ('language', 'embedding'))
);
--> statement-breakpoint
CREATE INDEX `ai_call_deadline` ON `ai_call_intents` (`deadline_ms`,`call_id`);--> statement-breakpoint
CREATE INDEX `ai_call_basis` ON `ai_call_intents` (`basis_id`,`deadline_ms`,`call_id`);--> statement-breakpoint
CREATE INDEX `ai_call_binding_deadline` ON `ai_call_intents` (`binding`,`operation`,`deadline_ms`,`call_id`);--> statement-breakpoint
CREATE INDEX `ai_call_endpoint_recheck` ON `ai_call_intents` (`endpoint_id`,`recheck_at_ms`) WHERE "ai_call_intents"."recheck_at_ms" IS NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ai_endpoint_runtime` (
	`endpoint_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`endpoint_version` integer NOT NULL,
	`credential_version` integer,
	`generation` integer NOT NULL,
	`state` text NOT NULL,
	`failure_class` text,
	`http_status` integer,
	`provider_error_code` text,
	`since_ms` integer,
	`last_failure_ms` integer,
	`revision_id` text NOT NULL,
	`task` text NOT NULL,
	`operation` text NOT NULL,
	`delay_ms` integer NOT NULL,
	`next_check_at_ms` integer,
	`recovered_at_ms` integer,
	`trigger` text,
	`streaks` text,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_runtime_state" CHECK("__new_ai_endpoint_runtime"."state" IN ('ready', 'paused', 'checking')),
	CONSTRAINT "ai_runtime_failure" CHECK("__new_ai_endpoint_runtime"."failure_class" IN ('quota', 'unauthorized', 'rate-limited', 'server-error', 'network', 'configuration', 'request-rejected', 'provider-rejected', 'settlement-unconfirmed')),
	CONSTRAINT "ai_runtime_task" CHECK("__new_ai_endpoint_runtime"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_runtime_operation" CHECK("__new_ai_endpoint_runtime"."operation" IN ('language', 'embedding'))
);
--> statement-breakpoint
INSERT INTO `__new_ai_endpoint_runtime`("endpoint_id", "binding", "endpoint_version", "credential_version", "generation", "state", "failure_class", "http_status", "provider_error_code", "since_ms", "last_failure_ms", "revision_id", "task", "operation", "delay_ms", "next_check_at_ms", "recovered_at_ms", "trigger", "streaks") SELECT "endpoint_id", "binding", "endpoint_version", "credential_version", "generation", "state", "failure_class", "http_status", "provider_error_code", "since_ms", "last_failure_ms", "revision_id", "task", "operation", "delay_ms", "next_check_at_ms", "recovered_at_ms", "trigger", "streaks" FROM `ai_endpoint_runtime`;--> statement-breakpoint
DROP TABLE `ai_endpoint_runtime`;--> statement-breakpoint
ALTER TABLE `__new_ai_endpoint_runtime` RENAME TO `ai_endpoint_runtime`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_ai_input_budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`logical_key` text NOT NULL,
	`job_key` text NOT NULL,
	`task` text NOT NULL,
	`revision_id` text NOT NULL,
	`space_id` text,
	`reservations` integer NOT NULL,
	`stop` text,
	`recovery_binding` text,
	`recovery_generation` integer,
	`ambiguous_failures` integer DEFAULT 0 NOT NULL,
	`ambiguity` text,
	`ambiguity_binding` text,
	`ambiguity_operation` text,
	`ambiguity_after` integer,
	CONSTRAINT "ai_input_task" CHECK("__new_ai_input_budgets"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_input_stop" CHECK("__new_ai_input_budgets"."stop" IN ('refusal', 'truncated', 'empty', 'schema-mismatch', 'request-rejected', 'budget-held')),
	CONSTRAINT "ai_input_reservations" CHECK(typeof("__new_ai_input_budgets"."reservations") = 'integer' AND "__new_ai_input_budgets"."reservations" BETWEEN 0 AND 3),
	CONSTRAINT "ai_input_ambiguity" CHECK("__new_ai_input_budgets"."ambiguity" IN ('waiting', 'allowed', 'spent', 'terminal')),
	CONSTRAINT "ai_input_ambiguity_operation" CHECK("__new_ai_input_budgets"."ambiguity_operation" IN ('language', 'embedding'))
);
--> statement-breakpoint
INSERT INTO `__new_ai_input_budgets`("id", "logical_key", "job_key", "task", "revision_id", "space_id", "reservations", "stop", "recovery_binding", "recovery_generation", "ambiguous_failures", "ambiguity", "ambiguity_binding", "ambiguity_operation", "ambiguity_after") SELECT "id", "logical_key", "job_key", "task", "revision_id", "space_id", "reservations", "stop", "recovery_binding", "recovery_generation", 0, CASE WHEN "reservations" >= 2 AND "stop" IS NULL THEN 'terminal' END, NULL, NULL, NULL FROM `ai_input_budgets`;--> statement-breakpoint
DROP TABLE `ai_input_budgets`;--> statement-breakpoint
ALTER TABLE `__new_ai_input_budgets` RENAME TO `ai_input_budgets`;--> statement-breakpoint
CREATE INDEX `ai_input_logical_key` ON `ai_input_budgets` (`logical_key`);--> statement-breakpoint
CREATE INDEX `ai_input_revision` ON `ai_input_budgets` (`revision_id`);--> statement-breakpoint
CREATE INDEX `ai_input_space` ON `ai_input_budgets` (`space_id`);--> statement-breakpoint
CREATE INDEX `ai_input_recovery_binding` ON `ai_input_budgets` (`recovery_binding`);--> statement-breakpoint
CREATE INDEX `ai_input_ambiguity_wait` ON `ai_input_budgets` (`ambiguity_binding`,`ambiguity_operation`,`ambiguity`,`ambiguity_after`,`id`);--> statement-breakpoint
CREATE INDEX `ai_input_ambiguity_counts` ON `ai_input_budgets` (`revision_id`,`task`,`ambiguity`,`logical_key`);--> statement-breakpoint
CREATE TABLE `ai_legacy_holds` (
	`logical_key` text NOT NULL,
	`job_key` text NOT NULL,
	`job_id` integer NOT NULL,
	`task` text NOT NULL,
	`revision_id` text NOT NULL,
	PRIMARY KEY(`revision_id`, `task`, `logical_key`, `job_key`),
	CONSTRAINT "ai_legacy_hold_task" CHECK("ai_legacy_holds"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding'))
);
--> statement-breakpoint
CREATE INDEX `ai_legacy_hold_job_revision` ON `ai_legacy_holds` (`job_key`,`revision_id`);--> statement-breakpoint
ALTER TABLE `ai_dead_audit` ADD `legacy_cursor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `ai_revision_model` ON `ai_profile_revisions` (`model`,`created_at_ms`,`id`);
