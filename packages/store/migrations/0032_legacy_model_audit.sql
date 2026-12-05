CREATE TABLE `ai_dead_audit` (
	`version` integer PRIMARY KEY NOT NULL,
	`through` integer NOT NULL,
	`cursor` integer DEFAULT 0 NOT NULL,
	`population` integer DEFAULT 0 NOT NULL,
	`complete` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_dead_dispositions` (
	`job_id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text NOT NULL,
	CONSTRAINT "ai_dead_dispositions_outcome" CHECK(outcome IN ('no-replacement', 'domain-recovery', 'review-needed', 'budget-held'))
);
--> statement-breakpoint
ALTER TABLE `ai_input_budgets` ADD `job_key` text NOT NULL;--> statement-breakpoint
CREATE INDEX `ai_input_space` ON `ai_input_budgets` (`space_id`);--> statement-breakpoint
CREATE INDEX `ai_input_recovery_binding` ON `ai_input_budgets` (`recovery_binding`);--> statement-breakpoint
CREATE INDEX `ai_usage_job` ON `ai_usage` (`job_id`);--> statement-breakpoint
CREATE INDEX `jobs_history_key` ON `jobs` (`key`,`id`);--> statement-breakpoint
CREATE INDEX `jobs_dead_audit` ON `jobs` (`id`) WHERE "jobs"."state" = 'dead';
--> statement-breakpoint
INSERT INTO ai_dead_audit (version, through, complete)
VALUES (1, COALESCE((SELECT MAX(id) FROM jobs), 0),
  NOT EXISTS (SELECT 1 FROM jobs WHERE state = 'dead'));
