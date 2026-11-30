CREATE TABLE `material_source_gate` (
	`source_id` text PRIMARY KEY NOT NULL,
	`held` integer NOT NULL,
	`generation` integer NOT NULL,
	`valid_from_ms` integer,
	`monotonic_from_ms` integer,
	`valid_until_ms` integer
);
--> statement-breakpoint
CREATE TABLE `source_message_thread` (
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`revision` text NOT NULL,
	`sequence` integer NOT NULL,
	`activity_ms` integer NOT NULL,
	`latest` text,
	`count` integer,
	PRIMARY KEY(`source_id`, `identifier`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_threads_activity` ON `source_message_thread` (`source_id`,`activity_ms`);--> statement-breakpoint
CREATE TABLE `source_reaction_order` (
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`reaction` text NOT NULL,
	`user` text NOT NULL,
	`revision` text NOT NULL,
	`sequence` integer NOT NULL,
	`present` integer NOT NULL,
	PRIMARY KEY(`source_id`, `identifier`, `reaction`, `user`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `slack_access_cursor` (
	`source_id` text NOT NULL,
	`digest` text NOT NULL,
	PRIMARY KEY(`source_id`, `digest`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_access_evidence` (
	`source_id` text NOT NULL,
	`native_id` text NOT NULL,
	`data` text,
	`sequence` integer NOT NULL,
	PRIMARY KEY(`source_id`, `native_id`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_access_scan` (
	`source_id` text PRIMARY KEY NOT NULL,
	`fence` integer NOT NULL,
	`generation` integer NOT NULL,
	`cursor` text DEFAULT '' NOT NULL,
	`processed` text DEFAULT '' NOT NULL,
	`admission` integer NOT NULL,
	`started_at_ms` integer NOT NULL,
	`phase` text DEFAULT 'list' NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_catch_up_run` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`kind` text NOT NULL,
	`reason` text NOT NULL,
	`from_ms` integer NOT NULL,
	`to_ms` integer NOT NULL,
	`scan_from_ms` integer NOT NULL,
	`scan_to_ms` integer NOT NULL,
	`overlap_ms` integer NOT NULL,
	`lookback_ms` integer NOT NULL,
	`generation` integer NOT NULL,
	`state` text NOT NULL,
	`limited` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "slack_catch_up_bounds" CHECK(0 <= "slack_catch_up_run"."scan_from_ms" AND "slack_catch_up_run"."scan_from_ms" <= "slack_catch_up_run"."from_ms" AND "slack_catch_up_run"."from_ms" <= "slack_catch_up_run"."to_ms" AND "slack_catch_up_run"."to_ms" <= "slack_catch_up_run"."scan_to_ms")
);
--> statement-breakpoint
CREATE INDEX `slack_catch_up_open` ON `slack_catch_up_run` (`source_id`,`state`,`kind`);--> statement-breakpoint
CREATE TABLE `slack_catch_up_step` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`kind` text NOT NULL,
	`place` text DEFAULT '' NOT NULL,
	`root` text DEFAULT '' NOT NULL,
	`cursor` text DEFAULT '' NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`resets` integer DEFAULT 0 NOT NULL,
	`job_id` integer,
	`state` text DEFAULT 'pending' NOT NULL,
	`admitted` integer,
	`place_access_epoch` integer,
	`absence_cursor` text,
	`limited` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `slack_catch_up_run`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `slack_catch_up_pending` ON `slack_catch_up_step` (`run_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `slack_catch_up_obligation` ON `slack_catch_up_step` (`run_id`,`kind`,`place`,`root`);--> statement-breakpoint
CREATE TABLE `slack_coverage_limit` (
	`source_id` text NOT NULL,
	`kind` text NOT NULL,
	`from_ms` integer NOT NULL,
	`to_ms` integer NOT NULL,
	PRIMARY KEY(`source_id`, `kind`, `from_ms`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "slack_coverage_interval" CHECK(0 <= "slack_coverage_limit"."from_ms" AND "slack_coverage_limit"."from_ms" <= "slack_coverage_limit"."to_ms")
);
--> statement-breakpoint
CREATE TABLE `slack_event_receipt` (
	`source_id` text NOT NULL,
	`event_id` text NOT NULL,
	`committed_at_ms` integer NOT NULL,
	`expires_at_ms` integer NOT NULL,
	PRIMARY KEY(`source_id`, `event_id`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "slack_receipt_interval" CHECK("slack_event_receipt"."committed_at_ms" <= "slack_event_receipt"."expires_at_ms")
);
--> statement-breakpoint
CREATE INDEX `slack_receipt_expiry` ON `slack_event_receipt` (`expires_at_ms`);--> statement-breakpoint
CREATE TABLE `slack_live_state` (
	`source_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`connection_generation` integer DEFAULT 0 NOT NULL,
	`access_generation` integer DEFAULT 0 NOT NULL,
	`membership_fence` integer DEFAULT 0 NOT NULL,
	`held` integer DEFAULT false NOT NULL,
	`stopped` integer DEFAULT false NOT NULL,
	`opening_ms` integer,
	`confirmed_ms` integer,
	`confirmed_monotonic_ms` integer,
	`gap_start_ms` integer,
	`access_job` integer,
	`gap_run_id` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`gap_run_id`) REFERENCES `slack_catch_up_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `slack_live_pending_event` (
	`source_id` text NOT NULL,
	`event_id` text NOT NULL,
	`binding` text NOT NULL,
	`place` text NOT NULL,
	`payload` text NOT NULL,
	`size` integer NOT NULL,
	`received_at_ms` integer NOT NULL,
	`gap_run_id` text,
	`sequence` integer NOT NULL,
	PRIMARY KEY(`source_id`, `event_id`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`gap_run_id`) REFERENCES `slack_catch_up_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `slack_pending_places` ON `slack_live_pending_event` (`source_id`,`place`);--> statement-breakpoint
CREATE TABLE `slack_place_order` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`membership` text,
	`checked_at_ms` integer,
	`sequence` integer DEFAULT 0 NOT NULL,
	`denied` integer DEFAULT false NOT NULL,
	`initial_excluded` integer DEFAULT false NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`source_id`, `place`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_scan_evidence` (
	`step_id` text NOT NULL,
	`generation` integer NOT NULL,
	`native_id` text NOT NULL,
	`version` integer,
	`observation` integer,
	`seen` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`step_id`, `generation`, `native_id`),
	FOREIGN KEY (`step_id`) REFERENCES `slack_catch_up_step`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `material_state` ADD `source_id` text;--> statement-breakpoint
ALTER TABLE `material_state` ADD `visibility_ref` text;--> statement-breakpoint
ALTER TABLE `source_place_access` ADD `epoch` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `source_places` ADD `archived` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_places` ADD `removed` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_health` ADD `access_check_pending` integer;--> statement-breakpoint
ALTER TABLE `source_health` ADD `conversation_check_pending` integer;--> statement-breakpoint
ALTER TABLE `source_health` ADD `coverage_limits` text;--> statement-breakpoint
CREATE INDEX `source_messages_activity` ON `source_messages` (`source_id`,`source_time_ms`);
--> statement-breakpoint
-- Bind existing Property material to source visibility without rewriting content or epochs.
UPDATE material_state SET source_id = (
  SELECT source_id FROM (
    SELECT 'source-account:' || id AS ref, source_id FROM source_accounts
    UNION ALL SELECT 'source-place:' || id, source_id FROM source_places
    UNION ALL SELECT 'source-message:' || id, source_id FROM source_messages
    UNION ALL SELECT 'source-activity:' || id, source_id FROM source_activities
    UNION ALL SELECT 'source-work-item:' || id, source_id FROM source_work_items
    UNION ALL SELECT 'source-place-access:' || source_id || ':' || place, source_id FROM source_place_access
  ) WHERE ref = material_state.material_ref LIMIT 1
) WHERE substr(material_ref, 1, 7) = 'source-';
--> statement-breakpoint
UPDATE material_state SET visibility_ref = (
  SELECT visibility_ref FROM (
    SELECT 'source-place:' || id AS ref, 'source-place-access:' || source_id || ':' || identifier AS visibility_ref FROM source_places
    UNION ALL SELECT 'source-message:' || id, 'source-place-access:' || source_id || ':' || place_id FROM source_messages
    UNION ALL SELECT 'source-activity:' || id, 'source-place-access:' || affected_source_id || ':' || affected_identifier FROM source_activities WHERE affected_kind = 'place'
  ) WHERE ref = material_state.material_ref LIMIT 1
) WHERE source_id IS NOT NULL;
