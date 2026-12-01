CREATE TABLE ai_usage_next (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` integer,
	`attempt_kind` text NOT NULL DEFAULT 'job',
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
	FOREIGN KEY (`profile_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_usage_task" CHECK("task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_usage_outcome" CHECK("outcome" IN ('started', 'success', 'invalid-output', 'failed', 'indeterminate')),
	CONSTRAINT "ai_usage_cost" CHECK("cost_kind" IN ('reported', 'estimate', 'unknown', 'local-zero')),
	CONSTRAINT ai_usage_attempt CHECK ((attempt_kind = 'job' AND job_id IS NOT NULL) OR (attempt_kind = 'maintenance' AND job_id IS NULL))
);
--> statement-breakpoint
INSERT INTO ai_usage_next (id, job_id, attempt_id, task, profile_revision_id, endpoint_id, started_at_ms, finished_at_ms, outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_kind, amount_millionths, currency) SELECT id, job_id, attempt_id, task, profile_revision_id, endpoint_id, started_at_ms, finished_at_ms, outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_kind, amount_millionths, currency FROM ai_usage;
--> statement-breakpoint
DROP TABLE ai_usage;
--> statement-breakpoint
ALTER TABLE ai_usage_next RENAME TO ai_usage;
--> statement-breakpoint
CREATE INDEX `ai_usage_time_task` ON `ai_usage` (`started_at_ms`,`task`);--> statement-breakpoint
CREATE INDEX `ai_usage_time_revision` ON `ai_usage` (`started_at_ms`,`profile_revision_id`);
