CREATE TABLE `conversation_address_members` (
	`viewer` text NOT NULL,
	`address` text NOT NULL,
	`position` integer NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `position`, `message_id`),
	FOREIGN KEY (`position`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `conversation_addresses` (
	`viewer` text NOT NULL,
	`address` text NOT NULL,
	`retired` integer NOT NULL,
	PRIMARY KEY(`viewer`, `address`),
	FOREIGN KEY (`retired`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `conversation_history` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`time` integer NOT NULL,
	`log_position` integer NOT NULL,
	`kind` text NOT NULL,
	`reason` text NOT NULL,
	`affected` text NOT NULL,
	`support` text NOT NULL,
	`judgment` text,
	`delta` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_history_id_unique` ON `conversation_history` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_history_log_position_unique` ON `conversation_history` (`log_position`);--> statement-breakpoint
CREATE TABLE `conversation_history_members` (
	`sequence` integer NOT NULL,
	`message_id` text NOT NULL,
	`before_unit` text,
	`after_unit` text NOT NULL,
	`before_conversation` text,
	`after_conversation` text NOT NULL,
	PRIMARY KEY(`sequence`, `message_id`),
	FOREIGN KEY (`sequence`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_history_member` ON `conversation_history_members` (`message_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `conversation_history_lineage_before` ON `conversation_history_members` (`before_conversation`,`sequence`);--> statement-breakpoint
CREATE INDEX `conversation_history_lineage_after` ON `conversation_history_members` (`after_conversation`,`sequence`);--> statement-breakpoint
CREATE TABLE `conversation_link_evidence` (
	`link_id` text NOT NULL,
	`bundle` integer NOT NULL,
	`ref` text NOT NULL,
	`evidence` text NOT NULL,
	PRIMARY KEY(`link_id`, `bundle`, `ref`),
	FOREIGN KEY (`link_id`) REFERENCES `conversation_links`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_link_support_ref` ON `conversation_link_evidence` (`ref`);--> statement-breakpoint
CREATE TABLE `conversation_links` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`from_message` text NOT NULL,
	`to_message` text NOT NULL,
	`opened` integer NOT NULL,
	`closed` integer,
	`citation` text,
	FOREIGN KEY (`from_message`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`to_message`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`opened`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_link_forward` ON `conversation_links` (`from_message`);--> statement-breakpoint
CREATE INDEX `conversation_link_reverse` ON `conversation_links` (`to_message`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_links_kind_from_message_to_message_unique` ON `conversation_links` (`kind`,`from_message`,`to_message`);--> statement-breakpoint
CREATE TABLE `conversation_maintenance` (
	`key` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`seed_started` integer NOT NULL,
	`seed_finished` integer,
	`cursor_source` text NOT NULL,
	`cursor_place` text NOT NULL,
	`complete` integer NOT NULL,
	`seeded` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_membership` (
	`message_id` text PRIMARY KEY NOT NULL,
	`unit_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`part` text,
	FOREIGN KEY (`message_id`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `conversation_units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_membership_unit` ON `conversation_membership` (`unit_id`);--> statement-breakpoint
CREATE INDEX `conversation_membership_conversation` ON `conversation_membership` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `conversation_merge_edge_anchors` (
	`edge_id` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`edge_id`, `message_id`),
	FOREIGN KEY (`edge_id`) REFERENCES `conversation_merge_edges`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_edge_anchor` ON `conversation_merge_edge_anchors` (`message_id`);--> statement-breakpoint
CREATE TABLE `conversation_merge_edge_support` (
	`edge_id` text NOT NULL,
	`bundle` integer NOT NULL,
	`ref` text NOT NULL,
	`evidence` text NOT NULL,
	PRIMARY KEY(`edge_id`, `bundle`, `ref`),
	FOREIGN KEY (`edge_id`) REFERENCES `conversation_merge_edges`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_edge_support_ref` ON `conversation_merge_edge_support` (`ref`);--> statement-breakpoint
CREATE TABLE `conversation_merge_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`opened` integer NOT NULL,
	`closed` integer,
	`left` text NOT NULL,
	`right` text NOT NULL,
	FOREIGN KEY (`opened`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `conversation_neighborhoods` (
	`source_id` text NOT NULL,
	`place_id` text NOT NULL,
	`tuning` text NOT NULL,
	`revision` integer NOT NULL,
	PRIMARY KEY(`source_id`, `place_id`)
);
--> statement-breakpoint
CREATE TABLE `conversation_projected_members` (
	`viewer` text NOT NULL,
	`message_id` text NOT NULL,
	`address` text NOT NULL,
	`ordinal` integer NOT NULL,
	PRIMARY KEY(`viewer`, `message_id`)
);
--> statement-breakpoint
CREATE INDEX `conversation_projected_member_order` ON `conversation_projected_members` (`viewer`,`address`,`ordinal`);--> statement-breakpoint
CREATE TABLE `conversation_projected_rows` (
	`viewer` text NOT NULL,
	`address` text NOT NULL,
	`born` integer NOT NULL,
	`explanations` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`)
);
--> statement-breakpoint
CREATE TABLE `conversation_projection_generation` (
	`viewer` text PRIMARY KEY NOT NULL,
	`position` integer NOT NULL,
	`permission` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_property_inputs` (
	`item_id` text NOT NULL,
	`dependency` text NOT NULL,
	PRIMARY KEY(`item_id`, `dependency`),
	FOREIGN KEY (`item_id`) REFERENCES `conversation_property_rows`(`item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_property_dependency` ON `conversation_property_inputs` (`dependency`);--> statement-breakpoint
CREATE TABLE `conversation_property_rows` (
	`item_id` text PRIMARY KEY NOT NULL,
	`signature` text NOT NULL,
	`version` integer NOT NULL,
	`dirty` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_replay` (
	`viewer` text PRIMARY KEY NOT NULL,
	`position` integer NOT NULL,
	`rows` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_units` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`place_id` text NOT NULL,
	`kind` text NOT NULL,
	`structural_key` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `conversation_units_place_start` ON `conversation_units` (`source_id`,`place_id`,`kind`,`start_ms`);--> statement-breakpoint
CREATE INDEX `conversation_units_place_end` ON `conversation_units` (`source_id`,`place_id`,`kind`,`end_ms`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_units_source_id_place_id_kind_structural_key_unique` ON `conversation_units` (`source_id`,`place_id`,`kind`,`structural_key`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`created` integer NOT NULL,
	`creation` integer NOT NULL,
	`creation_order` integer NOT NULL,
	`retired` integer,
	`merged_into` text,
	`split_from` text,
	FOREIGN KEY (`creation`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retired`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_creation_order_unique` ON `conversations` (`creation_order`);