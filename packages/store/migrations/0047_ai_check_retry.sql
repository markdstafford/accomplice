CREATE TABLE `ai_check_retry` (
	`logical_key` text PRIMARY KEY NOT NULL,
	`input` text NOT NULL,
	`basis` text NOT NULL,
	`revision` text NOT NULL,
	`task` text NOT NULL,
	`check_kind` text,
	`viewer` text,
	`source` text,
	`address` text,
	`owner_proof` text,
	`destination` text NOT NULL,
	`binding` text NOT NULL,
	`generation` integer NOT NULL,
	`job_id` integer NOT NULL,
	`job_key` text NOT NULL,
	`trigger` integer NOT NULL,
	`call_id` text,
	`attempt` text,
	`sent_at` integer NOT NULL,
	`changed_at` integer NOT NULL,
	`due_at` integer,
	`batch` integer DEFAULT false NOT NULL,
	`diagnostic` text,
	`phase` integer NOT NULL,
	`mode` text NOT NULL,
	`state` text NOT NULL,
	`reason` text
);
--> statement-breakpoint
CREATE INDEX `ai_retry_due` ON `ai_check_retry` (`destination`,`state`,`due_at`,`job_id`);--> statement-breakpoint
CREATE INDEX `ai_retry_batch` ON `ai_check_retry` (`destination`) WHERE "ai_check_retry"."batch" = 1;--> statement-breakpoint
CREATE INDEX `ai_retry_active` ON `ai_check_retry` (`job_id`) WHERE "ai_check_retry"."state" = 'sending';--> statement-breakpoint
CREATE INDEX `ai_retry_status` ON `ai_check_retry` (`state`,`changed_at`,`logical_key`);--> statement-breakpoint
CREATE INDEX `ai_retry_owner` ON `ai_check_retry` (`viewer`,`source`,`address`);--> statement-breakpoint
CREATE INDEX `ai_retry_revision` ON `ai_check_retry` (`revision`);--> statement-breakpoint
CREATE TABLE `ai_timeout_diagnostics` (
	`id` text PRIMARY KEY NOT NULL,
	`destination` text NOT NULL,
	`binding` text NOT NULL,
	`generation` integer NOT NULL,
	`revision` text NOT NULL,
	`operation` text NOT NULL,
	`task` text NOT NULL,
	`due_at` integer NOT NULL,
	`state` text NOT NULL,
	`call_id` text,
	`result` text
);
--> statement-breakpoint
CREATE INDEX `ai_timeout_binding` ON `ai_timeout_diagnostics` (`binding`,`operation`,`generation`,`state`);