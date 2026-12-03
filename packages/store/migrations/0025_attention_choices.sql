CREATE TABLE `attention_action_members` (
	`viewer_id` text NOT NULL,
	`action_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `action_id`, `item_id`, `message_id`),
	FOREIGN KEY (`viewer_id`,`action_id`) REFERENCES `attention_actions`(`viewer_id`,`action_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `attention_action_message` ON `attention_action_members` (`viewer_id`,`source_binding`,`message_id`,`action_id`);--> statement-breakpoint
CREATE TABLE `attention_actions` (
	`viewer_id` text NOT NULL,
	`action_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`method` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`recorded_at` integer NOT NULL,
	`sequence` integer NOT NULL,
	`snapshots` text NOT NULL,
	`target_action_id` text,
	`dwell_ms` integer,
	`source_message_id` text,
	PRIMARY KEY(`viewer_id`, `action_id`),
	CONSTRAINT "attention_action_method" CHECK(
      ("attention_actions"."kind" IN ('done', 'mute', 'undo') AND "attention_actions"."method" IN ('direct', 'keyboard', 'preview', 'row_menu'))
      OR ("attention_actions"."kind" = 'open' AND "attention_actions"."method" IN ('opened', 'dwell', 'companion'))
      OR ("attention_actions"."kind" = 'reply' AND "attention_actions"."method" = 'source')),
	CONSTRAINT "attention_action_arguments" CHECK(
      ("attention_actions"."kind" = 'undo') = ("attention_actions"."target_action_id" IS NOT NULL)
      AND ("attention_actions"."kind" = 'reply') = ("attention_actions"."source_message_id" IS NOT NULL)
      AND ("attention_actions"."method" = 'dwell') = ("attention_actions"."dwell_ms" IS NOT NULL)
      AND ("attention_actions"."dwell_ms" IS NULL OR "attention_actions"."dwell_ms" >= 0))
);
--> statement-breakpoint
CREATE INDEX `attention_action_item_time` ON `attention_actions` (`viewer_id`,`source_binding`,`item_id`,`occurred_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `attention_reply_identity` ON `attention_actions` (`viewer_id`,`source_binding`,`source_message_id`);--> statement-breakpoint
CREATE TABLE `attention_choice_transitions` (
	`viewer_id` text NOT NULL,
	`action_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`history_position` integer NOT NULL,
	`kind` text NOT NULL,
	`causing_action_id` text,
	`members` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `action_id`, `sequence`),
	FOREIGN KEY (`viewer_id`,`action_id`) REFERENCES `attention_choices`(`viewer_id`,`action_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attention_transition_kind" CHECK("attention_choice_transitions"."kind" IN ('undone', 'reopened', 'superseded', 'restored'))
);
--> statement-breakpoint
CREATE TABLE `attention_choices` (
	`viewer_id` text NOT NULL,
	`action_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`sequence` integer NOT NULL,
	`history_position` integer NOT NULL,
	`status` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `action_id`),
	FOREIGN KEY (`viewer_id`,`action_id`) REFERENCES `attention_actions`(`viewer_id`,`action_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attention_choice_kind" CHECK("attention_choices"."kind" IN ('done', 'mute')),
	CONSTRAINT "attention_choice_status" CHECK("attention_choices"."status" IN ('active', 'undone', 'reopened', 'superseded'))
);
--> statement-breakpoint
CREATE INDEX `attention_choice_order` ON `attention_choices` (`viewer_id`,`source_binding`,`status`,`sequence`);--> statement-breakpoint
CREATE TABLE `attention_choice_coverage` (
	`viewer_id` text NOT NULL,
	`action_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`message_id` text NOT NULL,
	`parent_message_id` text,
	`status` text NOT NULL,
	`causing_action_id` text,
	PRIMARY KEY(`viewer_id`, `action_id`, `message_id`),
	FOREIGN KEY (`viewer_id`,`action_id`) REFERENCES `attention_choices`(`viewer_id`,`action_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attention_coverage_status" CHECK("attention_choice_coverage"."status" IN ('active', 'undone', 'reopened', 'superseded') AND ("attention_choice_coverage"."status" = 'superseded') = ("attention_choice_coverage"."causing_action_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `attention_choice_message` ON `attention_choice_coverage` (`viewer_id`,`source_binding`,`message_id`,`status`,`action_id`);--> statement-breakpoint
CREATE INDEX `attention_choice_cause` ON `attention_choice_coverage` (`viewer_id`,`source_binding`,`causing_action_id`);--> statement-breakpoint
CREATE TABLE `attention_effective` (
	`viewer_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`revision` integer NOT NULL,
	`route_generation` integer NOT NULL,
	`eligible_ask_ids` text NOT NULL,
	`attention` text,
	`detail` text NOT NULL,
	`oldest_ask_since` integer,
	`support` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `source_binding`, `item_id`)
);
--> statement-breakpoint
CREATE INDEX `attention_effective_todo` ON `attention_effective` (`viewer_id`,`source_binding`,`attention`,`item_id`);--> statement-breakpoint
CREATE TABLE `attention_effective_support` (
	`viewer_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`material_ref` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `source_binding`, `item_id`, `material_ref`),
	FOREIGN KEY (`viewer_id`,`source_binding`,`item_id`) REFERENCES `attention_effective`(`viewer_id`,`source_binding`,`item_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `attention_effective_material` ON `attention_effective_support` (`material_ref`,`viewer_id`,`source_binding`);--> statement-breakpoint
CREATE TABLE `attention_pending_replies` (
	`viewer_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `source_binding`, `message_id`)
);
--> statement-breakpoint
CREATE TABLE `attention_scope_state` (
	`viewer_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`generation` integer NOT NULL,
	`members` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `source_binding`, `item_id`)
);
--> statement-breakpoint
ALTER TABLE `attention_asks` ADD `introduction_edited` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `action_requests` ADD `durable` integer DEFAULT false NOT NULL;