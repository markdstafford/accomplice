CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`key` text NOT NULL,
	`payload` text NOT NULL,
	`state` text NOT NULL,
	`priority_class` text NOT NULL,
	`base_priority` integer NOT NULL,
	`run_after` integer NOT NULL,
	`first_triggered_at` integer NOT NULL,
	`max_wait_until` integer NOT NULL,
	`last_trigger_seq` integer NOT NULL,
	`not_before` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`current_attempt_id` text,
	`lease_expires_at` integer,
	`blocked_reason` text,
	`last_error` text,
	`execution_mode` text NOT NULL,
	CONSTRAINT "jobs_payload_json" CHECK(json_valid("jobs"."payload")),
	CONSTRAINT "jobs_state" CHECK("jobs"."state" IN ('pending', 'running', 'blocked', 'done', 'dead')),
	CONSTRAINT "jobs_class" CHECK("jobs"."priority_class" IN ('live', 'user-visible', 'normal', 'background')),
	CONSTRAINT "jobs_attempt_count" CHECK("jobs"."attempts" >= 0),
	CONSTRAINT "jobs_claim_fields" CHECK(("jobs"."state" = 'running') = ("jobs"."current_attempt_id" IS NOT NULL)
    AND ("jobs"."state" = 'running') = ("jobs"."lease_expires_at" IS NOT NULL)),
	CONSTRAINT "jobs_block_field" CHECK(("jobs"."state" = 'blocked') = ("jobs"."blocked_reason" IS NOT NULL)),
	CONSTRAINT "jobs_mode" CHECK("jobs"."execution_mode" IN ('handler', 'reconcile'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_pending_key` ON `jobs` (`key`) WHERE "jobs"."state" = 'pending';
--> statement-breakpoint

CREATE UNIQUE INDEX `jobs_running_key` ON `jobs` (`key`) WHERE "jobs"."state" = 'running';
--> statement-breakpoint

CREATE INDEX `jobs_pending_due` ON `jobs` (max(run_after, not_before)) WHERE "jobs"."state" = 'pending';
--> statement-breakpoint

CREATE INDEX `jobs_running_expiry` ON `jobs` (`lease_expires_at`) WHERE "jobs"."state" = 'running';
--> statement-breakpoint

CREATE INDEX `jobs_block_reason` ON `jobs` (`blocked_reason`) WHERE "jobs"."state" = 'blocked';
--> statement-breakpoint

CREATE TABLE `job_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`started` integer NOT NULL,
	`finished` integer,
	`outcome` text,
	`error` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "job_attempts_finished_outcome" CHECK(("job_attempts"."finished" IS NULL) = ("job_attempts"."outcome" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `job_attempts_job_history` ON `job_attempts` (`job_id`,`started`);
--> statement-breakpoint

CREATE TABLE `change_log` (
	`position` integer PRIMARY KEY NOT NULL,
	`committed_at` integer NOT NULL,
	`kind` text NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`view_hints` text,
	`withdrawal` integer NOT NULL,
	`requires_resnapshot` integer NOT NULL,
	`data` text NOT NULL,
	CONSTRAINT "change_log_positive_position" CHECK("change_log"."position" > 0),
	CONSTRAINT "change_log_withdrawal_bool" CHECK("change_log"."withdrawal" IN (0, 1)),
	CONSTRAINT "change_log_resnapshot_bool" CHECK("change_log"."requires_resnapshot" IN (0, 1)),
	CONSTRAINT "change_log_data_object" CHECK(json_type("change_log"."data") = 'object'),
	CONSTRAINT "change_log_view_hints_array" CHECK("change_log"."view_hints" IS NULL OR json_type("change_log"."view_hints") = 'array')
);
--> statement-breakpoint
-- Add columns in place so existing data and database identity are not rewritten.
ALTER TABLE `meta` ADD `change_log_head` integer DEFAULT 0 NOT NULL
  CONSTRAINT "meta_log_head" CHECK(typeof(change_log_head) = 'integer' AND change_log_head >= 0);
--> statement-breakpoint
ALTER TABLE `meta` ADD `change_log_oldest_retained` integer DEFAULT 1 NOT NULL
  CONSTRAINT "meta_log_oldest" CHECK(typeof(change_log_oldest_retained) = 'integer' AND change_log_oldest_retained >= 1);
--> statement-breakpoint
ALTER TABLE `meta` ADD `change_log_last_committed_at` integer DEFAULT 0 NOT NULL
  CONSTRAINT "meta_log_timestamp" CHECK(typeof(change_log_last_committed_at) = 'integer' AND change_log_last_committed_at >= 0);
--> statement-breakpoint
ALTER TABLE `meta` ADD `job_trigger_seq` integer DEFAULT 0 NOT NULL
  CONSTRAINT "meta_job_trigger" CHECK(typeof(job_trigger_seq) = 'integer' AND job_trigger_seq >= 0);
--> statement-breakpoint
ALTER TABLE `meta` ADD `job_unblock_seq` integer DEFAULT 0 NOT NULL
  CONSTRAINT "meta_job_unblock" CHECK(typeof(job_unblock_seq) = 'integer' AND job_unblock_seq >= 0);
--> statement-breakpoint
CREATE TRIGGER jobs_identity_immutable BEFORE UPDATE OF type, key ON jobs
  WHEN NEW.type <> OLD.type OR NEW.key <> OLD.key
BEGIN
  SELECT RAISE(ABORT, 'job identity is immutable');
END;
