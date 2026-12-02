CREATE TABLE `personal_topic_bases` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`address` text NOT NULL,
	`origin_key` text NOT NULL,
	`basis` text NOT NULL,
	`support` text NOT NULL,
	`producer_revision` integer NOT NULL,
	`born` integer NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `topic_id`, `origin_key`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `personal_topic_bases_topic` ON `personal_topic_bases` (`viewer`,`topic_id`,`address`);--> statement-breakpoint
CREATE TABLE `personal_topic_basis_support` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`address` text NOT NULL,
	`origin_key` text NOT NULL,
	`material_ref` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `topic_id`, `origin_key`, `material_ref`),
	FOREIGN KEY (`viewer`,`address`,`topic_id`,`origin_key`) REFERENCES `personal_topic_bases`(`viewer`,`address`,`topic_id`,`origin_key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `personal_topic_basis_support_reverse` ON `personal_topic_basis_support` (`material_ref`,`viewer`,`address`);--> statement-breakpoint
CREATE TABLE `personal_topic_choice_messages` (
	`viewer` text NOT NULL,
	`choice_id` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `choice_id`, `message_id`),
	FOREIGN KEY (`viewer`,`choice_id`) REFERENCES `personal_topic_choices`(`viewer`,`choice_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `personal_topic_choice_messages_reverse` ON `personal_topic_choice_messages` (`viewer`,`message_id`,`choice_id`);--> statement-breakpoint
CREATE TABLE `personal_topic_choices` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`choice_id` text NOT NULL,
	`original_topic_id` text NOT NULL,
	`choice` text NOT NULL,
	`address` text NOT NULL,
	`action` text NOT NULL,
	`at` integer NOT NULL,
	`committed_order` integer NOT NULL,
	PRIMARY KEY(`viewer`, `choice_id`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "personal_topic_choices_choice" CHECK("personal_topic_choices"."choice" IN ('add','remove'))
);
--> statement-breakpoint
CREATE INDEX `personal_topic_choices_topic` ON `personal_topic_choices` (`viewer`,`topic_id`);--> statement-breakpoint
CREATE TABLE `personal_topic_evaluations` (
	`viewer` text NOT NULL,
	`address` text NOT NULL,
	`born` integer NOT NULL,
	`roster` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`)
);
--> statement-breakpoint
CREATE TABLE `personal_topic_mappings` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`mapping_id` text NOT NULL,
	`original_topic_id` text NOT NULL,
	`source_id` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`viewer`, `mapping_id`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "personal_topic_mappings_kind" CHECK("personal_topic_mappings"."target_kind" IN ('place','grouping','work_item'))
);
--> statement-breakpoint
CREATE INDEX `personal_topic_mappings_topic` ON `personal_topic_mappings` (`viewer`,`topic_id`);--> statement-breakpoint
CREATE INDEX `personal_topic_mappings_target` ON `personal_topic_mappings` (`viewer`,`source_id`,`target_kind`,`target_id`);--> statement-breakpoint
CREATE TABLE `personal_topic_people` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`participant_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `topic_id`, `participant_id`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `personal_topic_published` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`address` text NOT NULL,
	`digest` text NOT NULL,
	`belongs` integer NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `topic_id`)
);
--> statement-breakpoint
CREATE INDEX `personal_topic_published_topic` ON `personal_topic_published` (`viewer`,`topic_id`);--> statement-breakpoint
CREATE TABLE `personal_topic_relationships` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`original_topic_id` text NOT NULL,
	`label` text NOT NULL,
	`action` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`viewer`, `topic_id`, `label`, `original_topic_id`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "personal_topic_relationships_label" CHECK("personal_topic_relationships"."label" IN ('owner','contributor','following'))
);
--> statement-breakpoint
CREATE TABLE `personal_topic_weight` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`value` text NOT NULL,
	`action` text NOT NULL,
	`at` integer NOT NULL,
	`committed_order` integer NOT NULL,
	PRIMARY KEY(`viewer`, `topic_id`),
	FOREIGN KEY (`viewer`,`topic_id`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "personal_topic_weight_value" CHECK("personal_topic_weight"."value" IN ('low','medium','high'))
);
--> statement-breakpoint
CREATE TABLE `personal_topics` (
	`viewer` text NOT NULL,
	`topic_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`merged_into` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`semantics_revision` integer DEFAULT 1 NOT NULL,
	`embedding_revision` integer DEFAULT 1 NOT NULL,
	`people_fingerprint` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`viewer`, `topic_id`),
	FOREIGN KEY (`viewer`,`merged_into`) REFERENCES `personal_topics`(`viewer`,`topic_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "personal_topics_name" CHECK(length(trim("personal_topics"."name")) BETWEEN 1 AND 128),
	CONSTRAINT "personal_topics_status" CHECK("personal_topics"."status" IN ('active','upcoming','archived'))
);
--> statement-breakpoint
CREATE TABLE `personal_topic_embedding_versions` (
	`kind` text NOT NULL,
	`id` text NOT NULL,
	`position` integer NOT NULL,
	`removed` integer NOT NULL,
	`mode` text NOT NULL,
	PRIMARY KEY(`kind`, `id`, `position`)
);
