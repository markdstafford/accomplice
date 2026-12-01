CREATE TABLE `conversation_grouping_after_outcome` (
	`message_id` text PRIMARY KEY NOT NULL,
	`checked` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_grouping_cuts` (
	`id` text PRIMARY KEY NOT NULL,
	`reviewed` text NOT NULL,
	`segments` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_grouping_effects` (
	`work_key` text NOT NULL,
	`kind` text NOT NULL,
	`effect_id` text NOT NULL,
	PRIMARY KEY(`work_key`, `kind`, `effect_id`),
	FOREIGN KEY (`work_key`) REFERENCES `conversation_grouping_work`(`work_key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_grouping_effect_owner` ON `conversation_grouping_effects` (`effect_id`);--> statement-breakpoint
CREATE TABLE `conversation_grouping_judgments` (
	`id` text PRIMARY KEY NOT NULL,
	`work_key` text NOT NULL,
	`generation` integer NOT NULL,
	`completed` integer NOT NULL,
	`task` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`profile_revision` text NOT NULL,
	`prompt_version` text NOT NULL,
	`kind` text NOT NULL,
	`decision` text,
	`manifest` text NOT NULL,
	FOREIGN KEY (`work_key`) REFERENCES `conversation_grouping_work`(`work_key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_grouping_judgments_work_key_generation_unique` ON `conversation_grouping_judgments` (`work_key`,`generation`);--> statement-breakpoint
CREATE TABLE `conversation_grouping_parts` (
	`id` text PRIMARY KEY NOT NULL,
	`unit_id` text NOT NULL,
	`anchor_id` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `conversation_grouping_part_unit` ON `conversation_grouping_parts` (`unit_id`);--> statement-breakpoint
CREATE INDEX `conversation_grouping_part_span` ON `conversation_grouping_parts` (`start_ms`,`end_ms`,`id`);--> statement-breakpoint
CREATE TABLE `conversation_grouping_reviewed` (
	`message_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_grouping_support` (
	`work_key` text NOT NULL,
	`role` text NOT NULL,
	`material_ref` text NOT NULL,
	`observed_version` integer,
	`access_epoch` integer,
	PRIMARY KEY(`work_key`, `role`, `material_ref`),
	FOREIGN KEY (`work_key`) REFERENCES `conversation_grouping_work`(`work_key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `conversation_grouping_reverse` ON `conversation_grouping_support` (`material_ref`);--> statement-breakpoint
CREATE TABLE `conversation_grouping_unit_versions` (
	`id` text NOT NULL,
	`position` integer NOT NULL,
	`removed` integer NOT NULL,
	`revision` text NOT NULL,
	PRIMARY KEY(`id`, `position`)
);
--> statement-breakpoint
CREATE TABLE `conversation_grouping_work` (
	`work_key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`operands` text NOT NULL,
	`generation` integer NOT NULL,
	`state` text NOT NULL,
	`input_revision` text,
	`raw` text NOT NULL,
	`admitted` text NOT NULL,
	`guards` text NOT NULL,
	`judgment` text,
	`watermark` text,
	`cursor` text,
	CONSTRAINT "conversation_grouping_kind" CHECK("conversation_grouping_work"."kind" IN ('pair','similarity','split')),
	CONSTRAINT "conversation_grouping_generation" CHECK("conversation_grouping_work"."generation" >= 0),
	CONSTRAINT "conversation_grouping_state_check" CHECK("conversation_grouping_work"."state" IN ('dirty','pending_vectors','guarded','none','judged'))
);
--> statement-breakpoint
CREATE INDEX `conversation_grouping_state` ON `conversation_grouping_work` (`state`,`kind`);--> statement-breakpoint
ALTER TABLE `conversation_link_evidence` ADD `exact` integer DEFAULT false NOT NULL;
