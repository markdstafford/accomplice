CREATE TABLE `source_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`subject_source_id` text NOT NULL,
	`subject_identifier` text NOT NULL,
	`subject_kind` text NOT NULL,
	`fact_key` text NOT NULL,
	`visibility` text NOT NULL,
	`source_version` text NOT NULL,
	`assertion` text NOT NULL,
	`current` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`subject_source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_evidence_current` ON `source_evidence` (`subject_source_id`,`subject_identifier`,`subject_kind`,`current`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_evidence_source_id_subject_source_id_subject_identifier_subject_kind_fact_key_source_version_unique` ON `source_evidence` (`source_id`,`subject_source_id`,`subject_identifier`,`subject_kind`,`fact_key`,`source_version`);--> statement-breakpoint
CREATE TABLE `source_references` (
	`message_id` text NOT NULL,
	`position` integer NOT NULL,
	`namespace` text NOT NULL,
	`identifier` text NOT NULL,
	`label` text,
	`resolution` text NOT NULL,
	`native_event` text,
	PRIMARY KEY(`message_id`, `position`),
	FOREIGN KEY (`message_id`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "source_reference_unresolved" CHECK("source_references"."resolution" = 'unresolved')
);
--> statement-breakpoint
CREATE INDEX `source_references_target` ON `source_references` (`namespace`,`identifier`);--> statement-breakpoint
CREATE TABLE `source_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`link` text,
	`source_version` text NOT NULL,
	`material_version` integer NOT NULL,
	`name` text,
	`handle` text,
	`kind` text NOT NULL,
	`deactivated` integer,
	`home_workspace` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_accounts_source_id_identifier_unique` ON `source_accounts` (`source_id`,`identifier`);--> statement-breakpoint
CREATE TABLE `source_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`link` text,
	`source_version` text NOT NULL,
	`material_version` integer NOT NULL,
	`affected_kind` text NOT NULL,
	`affected_source_id` text NOT NULL,
	`affected_identifier` text NOT NULL,
	`actor` text,
	`source_time_ms` integer NOT NULL,
	`type` text NOT NULL,
	`result` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_activities_affected_time` ON `source_activities` (`affected_kind`,`affected_source_id`,`affected_identifier`,`source_time_ms`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_activities_source_id_identifier_unique` ON `source_activities` (`source_id`,`identifier`);--> statement-breakpoint
CREATE TABLE `source_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`link` text,
	`source_version` text NOT NULL,
	`material_version` integer NOT NULL,
	`place_id` text NOT NULL,
	`author` text,
	`parent_id` text,
	`timestamp` text NOT NULL,
	`source_time_ms` integer NOT NULL,
	`text` text,
	`mentions` text NOT NULL,
	`links` text NOT NULL,
	`reactions` text NOT NULL,
	`attachment_names` text NOT NULL,
	`edited` text,
	`deleted` integer NOT NULL,
	`observation` integer,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_messages_place_time` ON `source_messages` (`source_id`,`place_id`,`source_time_ms`);--> statement-breakpoint
CREATE INDEX `source_messages_parent` ON `source_messages` (`source_id`,`parent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_messages_source_id_identifier_unique` ON `source_messages` (`source_id`,`identifier`);--> statement-breakpoint
CREATE TABLE `source_place_access` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`viewer` text NOT NULL,
	`visible` integer NOT NULL,
	`source_version` text NOT NULL,
	PRIMARY KEY(`source_id`, `place`, `viewer`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `source_places` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`link` text,
	`source_version` text NOT NULL,
	`material_version` integer NOT NULL,
	`type` text NOT NULL,
	`name` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_places_source_id_identifier_unique` ON `source_places` (`source_id`,`identifier`);--> statement-breakpoint
CREATE TABLE `source_work_items` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`identifier` text NOT NULL,
	`link` text,
	`source_version` text NOT NULL,
	`material_version` integer NOT NULL,
	`title` text NOT NULL,
	`state` text NOT NULL,
	`assignee` text,
	`requested_actors` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_work_items_source_id_identifier_unique` ON `source_work_items` (`source_id`,`identifier`);--> statement-breakpoint
CREATE TABLE `slack_history_cursor` (
	`page_id` text NOT NULL,
	`generation` integer NOT NULL,
	`digest` text NOT NULL,
	PRIMARY KEY(`page_id`, `generation`, `digest`),
	FOREIGN KEY (`page_id`) REFERENCES `slack_history_page`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `slack_history_limit` (
	`page_id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`place_id` text,
	`thread_root` text,
	`from_ms` integer NOT NULL,
	`to_ms` integer NOT NULL,
	`reason` text NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `slack_history_page`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`run_id`) REFERENCES `slack_history_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `slack_history_limit_period` ON `slack_history_limit` (`run_id`,`from_ms`,`to_ms`);--> statement-breakpoint
CREATE TABLE `slack_history_page` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`phase` text NOT NULL,
	`place_id` text DEFAULT '' NOT NULL,
	`window_ms` integer DEFAULT 0 NOT NULL,
	`thread_root` text DEFAULT '' NOT NULL,
	`owner_window_ms` integer DEFAULT 0 NOT NULL,
	`cursor` text DEFAULT '' NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`resets` integer DEFAULT 0 NOT NULL,
	`job_id` integer,
	`created_at_ms` integer NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`root_seen` integer DEFAULT false NOT NULL,
	`limited` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `slack_history_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `slack_history_page_pending` ON `slack_history_page` (`run_id`,`phase`,`owner_window_ms`,`job_id`) WHERE "slack_history_page"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `slack_history_page_run_id_phase_place_id_window_ms_thread_root_unique` ON `slack_history_page` (`run_id`,`phase`,`place_id`,`window_ms`,`thread_root`);--> statement-breakpoint
CREATE TABLE `slack_history_place` (
	`run_id` text NOT NULL,
	`place_id` text NOT NULL,
	`oldest_ms` integer NOT NULL,
	`contiguous` integer DEFAULT true NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	PRIMARY KEY(`run_id`, `place_id`),
	FOREIGN KEY (`run_id`) REFERENCES `slack_history_run`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `slack_history_run` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`from_ms` integer NOT NULL,
	`to_ms` integer NOT NULL,
	`depth` integer NOT NULL,
	`phase` text NOT NULL,
	`window_ms` integer NOT NULL,
	`window_to_ms` integer NOT NULL,
	`discovery_complete` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `slack_history_run_source_id_unique` ON `slack_history_run` (`source_id`);--> statement-breakpoint
CREATE TABLE `slack_method_delay` (
	`workspace` text NOT NULL,
	`app` text NOT NULL,
	`method` text NOT NULL,
	`retry_at_ms` integer NOT NULL,
	`failures` integer NOT NULL,
	PRIMARY KEY(`workspace`, `app`, `method`)
);
--> statement-breakpoint
CREATE TABLE `slack_observation` (
	`source_id` text PRIMARY KEY NOT NULL,
	`sequence` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
