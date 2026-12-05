CREATE TABLE `ai_endpoint_runtime` (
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
	CONSTRAINT "ai_runtime_state" CHECK("ai_endpoint_runtime"."state" IN ('ready', 'paused', 'checking')),
	CONSTRAINT "ai_runtime_failure" CHECK("ai_endpoint_runtime"."failure_class" IN ('quota', 'unauthorized', 'rate-limited', 'server-error', 'network', 'configuration', 'request-rejected', 'provider-rejected')),
	CONSTRAINT "ai_runtime_task" CHECK("ai_endpoint_runtime"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_runtime_operation" CHECK("ai_endpoint_runtime"."operation" IN ('language', 'embedding'))
);
--> statement-breakpoint
CREATE TABLE `ai_input_budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`logical_key` text NOT NULL,
	`task` text NOT NULL,
	`revision_id` text NOT NULL,
	`space_id` text,
	`reservations` integer NOT NULL,
	`stop` text,
	`recovery_binding` text,
	`recovery_generation` integer,
	CONSTRAINT "ai_input_task" CHECK("ai_input_budgets"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_input_stop" CHECK("ai_input_budgets"."stop" IN ('refusal', 'truncated', 'empty', 'schema-mismatch', 'request-rejected', 'budget-held')),
	CONSTRAINT "ai_input_reservations" CHECK(typeof("ai_input_budgets"."reservations") = 'integer' AND "ai_input_budgets"."reservations" BETWEEN 0 AND 2)
);
--> statement-breakpoint
CREATE INDEX `ai_input_logical_key` ON `ai_input_budgets` (`logical_key`);--> statement-breakpoint
CREATE INDEX `ai_input_revision` ON `ai_input_budgets` (`revision_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` integer,
	`attempt_kind` text DEFAULT 'job' NOT NULL,
	`attempt_id` text NOT NULL,
	`task` text NOT NULL,
	`profile_revision_id` text NOT NULL,
	`endpoint_id` text,
	`started_at_ms` integer NOT NULL,
	`finished_at_ms` integer,
	`outcome` text NOT NULL,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_read_tokens` integer,
	`cache_write_tokens` integer,
	`cost_kind` text NOT NULL,
	`amount_millionths` integer,
	`currency` text,
	`failure_class` text,
	`http_status` integer,
	`provider_error_code` text,
	`retry_after_ms` integer,
	`invalid_output_reason` text,
	`effective_output_limit` integer,
	`reasoning_output_tokens` integer,
	`failure_detail` text,
	FOREIGN KEY (`profile_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_usage_attempt" CHECK(("__new_ai_usage"."attempt_kind" = 'job' AND "__new_ai_usage"."job_id" IS NOT NULL) OR ("__new_ai_usage"."attempt_kind" IN ('maintenance', 'probe') AND "__new_ai_usage"."job_id" IS NULL)),
	CONSTRAINT "ai_usage_task" CHECK("__new_ai_usage"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_usage_outcome" CHECK("__new_ai_usage"."outcome" IN ('started', 'success', 'invalid-output', 'failed', 'indeterminate')),
	CONSTRAINT "ai_usage_cost" CHECK("__new_ai_usage"."cost_kind" IN ('reported', 'estimate', 'unknown', 'local-zero')),
	CONSTRAINT "ai_usage_failure_class" CHECK("__new_ai_usage"."failure_class" IN ('quota', 'unauthorized', 'rate-limited', 'server-error', 'network', 'configuration', 'request-rejected', 'provider-rejected')),
	CONSTRAINT "ai_usage_invalid_output_reason" CHECK("__new_ai_usage"."invalid_output_reason" IN ('refusal', 'truncated', 'empty', 'schema-mismatch')),
	CONSTRAINT "ai_usage_http_status" CHECK(typeof("__new_ai_usage"."http_status") = 'integer' AND "__new_ai_usage"."http_status" BETWEEN 100 AND 599 OR "__new_ai_usage"."http_status" IS NULL),
	CONSTRAINT "ai_usage_diagnostic_counters" CHECK(
      ("__new_ai_usage"."retry_after_ms" IS NULL OR typeof("__new_ai_usage"."retry_after_ms") = 'integer' AND "__new_ai_usage"."retry_after_ms" >= 0)
      AND ("__new_ai_usage"."effective_output_limit" IS NULL OR typeof("__new_ai_usage"."effective_output_limit") = 'integer' AND "__new_ai_usage"."effective_output_limit" >= 0)
      AND ("__new_ai_usage"."reasoning_output_tokens" IS NULL OR typeof("__new_ai_usage"."reasoning_output_tokens") = 'integer' AND "__new_ai_usage"."reasoning_output_tokens" >= 0)),
	CONSTRAINT "ai_usage_failure_detail" CHECK("__new_ai_usage"."failure_detail" = 'repeat-after-healthy-probe')
);
--> statement-breakpoint
INSERT INTO `__new_ai_usage`("id", "job_id", "attempt_kind", "attempt_id", "task", "profile_revision_id", "endpoint_id", "started_at_ms", "finished_at_ms", "outcome", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_kind", "amount_millionths", "currency", "failure_class", "http_status", "provider_error_code", "retry_after_ms", "invalid_output_reason", "effective_output_limit", "reasoning_output_tokens", "failure_detail") SELECT "id", "job_id", "attempt_kind", "attempt_id", "task", "profile_revision_id", "endpoint_id", "started_at_ms", "finished_at_ms", "outcome", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_kind", "amount_millionths", "currency", NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM `ai_usage`;--> statement-breakpoint
DROP TABLE `ai_usage`;--> statement-breakpoint
ALTER TABLE `__new_ai_usage` RENAME TO `ai_usage`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ai_usage_truncations` ON `ai_usage` (`profile_revision_id`) WHERE "ai_usage"."invalid_output_reason" = 'truncated';--> statement-breakpoint
CREATE INDEX `ai_usage_time_task` ON `ai_usage` (`started_at_ms`,`task`);--> statement-breakpoint
CREATE INDEX `ai_usage_time_revision` ON `ai_usage` (`started_at_ms`,`profile_revision_id`);