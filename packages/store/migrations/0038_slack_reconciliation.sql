CREATE TABLE `slack_reconciliation` (
	`source_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`started_ms` integer NOT NULL,
	`recovered` integer DEFAULT 0 NOT NULL,
	`hourly_ms` integer NOT NULL,
	`daily_ms` integer,
	`target_ms` integer,
	`frozen` integer DEFAULT false NOT NULL,
	`successor_ms` integer,
	`recent_id` integer DEFAULT 0 NOT NULL,
	`last_target_ms` integer,
	`seed_after` text,
	`recent_checked` text,
	`recent_partial` integer DEFAULT false NOT NULL,
	`discovery_turn` integer DEFAULT 0 NOT NULL,
	`discovery_floor` integer DEFAULT 0 NOT NULL,
	`history_floor` integer DEFAULT 0 NOT NULL,
	`replies_floor` integer DEFAULT 0 NOT NULL,
	`deep_floor` integer DEFAULT 0 NOT NULL,
	`history_turn` integer DEFAULT 0 NOT NULL,
	`place_turn` integer DEFAULT 0 NOT NULL,
	`preferred_after` text DEFAULT '' NOT NULL,
	`ordinary_after` text DEFAULT '' NOT NULL,
	`deep_after` text DEFAULT '' NOT NULL,
	`replies_after` text DEFAULT '' NOT NULL,
	`deep_id` integer DEFAULT 0 NOT NULL,
	`deep_target_ms` integer,
	`deep_admitted_ms` integer,
	`deep_successor_ms` integer,
	`deep_seed_after` text,
	`deep_checked` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_reconciliation_cursor` (
	`unit` text NOT NULL,
	`generation` integer NOT NULL,
	`digest` text NOT NULL,
	PRIMARY KEY(`unit`, `generation`, `digest`),
	FOREIGN KEY (`unit`) REFERENCES `slack_reconciliation_unit`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_reconciliation_place` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`epoch` integer NOT NULL,
	`floor_ms` integer NOT NULL,
	`frontier_ms` integer NOT NULL,
	`start_ms` integer NOT NULL,
	`through_ms` integer NOT NULL,
	`next_ms` integer,
	`recent_id` integer DEFAULT 0 NOT NULL,
	`deep_id` integer DEFAULT 0 NOT NULL,
	`preferred` integer DEFAULT false NOT NULL,
	`retry_turn` integer DEFAULT false NOT NULL,
	`bucket_ms` integer,
	`root` text,
	PRIMARY KEY(`source_id`, `place`),
	FOREIGN KEY (`source_id`) REFERENCES `slack_reconciliation`(`source_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `slack_reconciliation_place_ready` ON `slack_reconciliation_place` (`source_id`,`preferred`,`place`,`next_ms`);--> statement-breakpoint
CREATE TABLE `slack_reconciliation_unit` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`lane` text NOT NULL,
	`place` text DEFAULT '' NOT NULL,
	`root` text DEFAULT '' NOT NULL,
	`from_ms` integer DEFAULT 0 NOT NULL,
	`to_ms` integer DEFAULT 0 NOT NULL,
	`inclusive` integer DEFAULT false NOT NULL,
	`cycle` integer DEFAULT 0 NOT NULL,
	`epoch` integer DEFAULT 0 NOT NULL,
	`access_generation` integer,
	`membership_fence` integer,
	`cursor` text DEFAULT '' NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`resets` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`slice_attempts` integer DEFAULT 0 NOT NULL,
	`deadline_ms` integer DEFAULT 0 NOT NULL,
	`observed_ms` integer,
	`due_ms` integer DEFAULT 0 NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`reason` text,
	`limited` integer DEFAULT false NOT NULL,
	`root_seen` integer DEFAULT false NOT NULL,
	`owner` text,
	FOREIGN KEY (`source_id`) REFERENCES `slack_reconciliation`(`source_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `slack_reconciliation_unit_ready` ON `slack_reconciliation_unit` (`source_id`,`lane`,`state`,`due_ms`,`place`);--> statement-breakpoint
CREATE INDEX `slack_reconciliation_unit_proof` ON `slack_reconciliation_unit` (`source_id`,`place`,`epoch`,`from_ms`,`to_ms`);--> statement-breakpoint
CREATE UNIQUE INDEX `slack_reconciliation_unit_source_id_lane_place_root_from_ms_to_ms_epoch_cycle_unique` ON `slack_reconciliation_unit` (`source_id`,`lane`,`place`,`root`,`from_ms`,`to_ms`,`epoch`,`cycle`);--> statement-breakpoint
ALTER TABLE `slack_history_page` ADD `history_proof` text;--> statement-breakpoint
ALTER TABLE `slack_live_state` ADD `last_accepted_at_ms` integer;