CREATE TABLE `onboarding` (
	`installation_key` integer PRIMARY KEY NOT NULL,
	`selected_source` text,
	`finished_at` integer,
	CONSTRAINT "onboarding_singleton" CHECK("onboarding"."installation_key" = 1),
	CONSTRAINT "onboarding_source" CHECK("onboarding"."selected_source" IN ('slack'))
);
--> statement-breakpoint
CREATE TABLE `onboarding_steps` (
	`installation_key` integer NOT NULL,
	`step` text NOT NULL,
	`status` text NOT NULL,
	PRIMARY KEY(`installation_key`, `step`),
	FOREIGN KEY (`installation_key`) REFERENCES `onboarding`(`installation_key`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "onboarding_step_id" CHECK("onboarding_steps"."step" IN ('welcome','choose-source','connect-slack','important-channels','ai-setup','manager','vips','owned-topics')),
	CONSTRAINT "onboarding_step_status" CHECK("onboarding_steps"."status" IN ('pending','completed','skipped'))
);
--> statement-breakpoint
CREATE TABLE `slack_setup_progress` (
	`installation_key` integer PRIMARY KEY NOT NULL,
	`current_step` text NOT NULL,
	`app_created` integer DEFAULT false NOT NULL,
	`app_installed` integer DEFAULT false NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT "slack_setup_singleton" CHECK("slack_setup_progress"."installation_key" = 1),
	CONSTRAINT "slack_setup_step" CHECK("slack_setup_progress"."current_step" IN ('create-app','install-app','enter-tokens')),
	CONSTRAINT "slack_setup_created" CHECK("slack_setup_progress"."app_created" IN (0,1)),
	CONSTRAINT "slack_setup_installed" CHECK("slack_setup_progress"."app_installed" IN (0,1)),
	CONSTRAINT "slack_setup_revision" CHECK("slack_setup_progress"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE `attention_profile_discovery` (
	`source_id` text NOT NULL,
	`viewer_id` text NOT NULL,
	`kind` text NOT NULL,
	`identifier` text NOT NULL,
	`after` text NOT NULL,
	PRIMARY KEY(`source_id`, `viewer_id`, `kind`, `identifier`)
);
--> statement-breakpoint
ALTER TABLE `attention_judge_backlog` ADD `profile_asks` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_places` ADD `dm_peer` text;--> statement-breakpoint
CREATE INDEX `attention_ask_requester` ON `attention_asks` (`viewer_id`,`asker`,`row_item_id`);--> statement-breakpoint
CREATE INDEX `source_activities_actor` ON `source_activities` (json_extract(actor, '$.sourceId'), json_extract(actor, '$.identifier'));