CREATE TABLE `attention_ask_row_state` (
	`viewer_id` text NOT NULL,
	`row_item_id` text NOT NULL,
	`address` text NOT NULL,
	`topology` integer DEFAULT 0 NOT NULL,
	`input_revision` integer DEFAULT 0 NOT NULL,
	`accepted_revision` integer DEFAULT 0 NOT NULL,
	`accepted_sequence` integer DEFAULT 0 NOT NULL,
	`generation_fingerprint` text,
	`reply_generation` integer DEFAULT 0 NOT NULL,
	`pending_generation` integer,
	`trigger_id` text,
	`trigger_version` integer,
	`trigger_place_ref` text,
	`trigger_job_id` integer,
	`handled_ids` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`viewer_id`, `row_item_id`),
	CONSTRAINT "attention_ask_reply_obligation" CHECK(("attention_ask_row_state"."pending_generation" IS NULL AND "attention_ask_row_state"."trigger_id" IS NULL AND "attention_ask_row_state"."trigger_version" IS NULL AND "attention_ask_row_state"."trigger_place_ref" IS NULL AND "attention_ask_row_state"."trigger_job_id" IS NULL) OR ("attention_ask_row_state"."pending_generation" = "attention_ask_row_state"."reply_generation" AND "attention_ask_row_state"."pending_generation" IS NOT NULL AND "attention_ask_row_state"."trigger_id" IS NOT NULL AND "attention_ask_row_state"."trigger_version" IS NOT NULL AND "attention_ask_row_state"."trigger_place_ref" IS NOT NULL AND "attention_ask_row_state"."trigger_job_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `attention_ask_row_key` ON `attention_ask_row_state` (`row_item_id`);--> statement-breakpoint
CREATE INDEX `attention_ask_trigger` ON `attention_ask_row_state` (`trigger_id`,`viewer_id`);--> statement-breakpoint
CREATE INDEX `attention_ask_trigger_place` ON `attention_ask_row_state` (`trigger_place_ref`);--> statement-breakpoint
CREATE TABLE `attention_ask_support` (
	`viewer_id` text NOT NULL,
	`ask_id` text NOT NULL,
	`owner_ordinal` integer NOT NULL,
	`material_ref` text NOT NULL,
	`role` text NOT NULL,
	`observed_version` integer NOT NULL,
	`access_epoch` integer NOT NULL,
	`visibility_epoch` integer,
	`semantic_hash` text,
	PRIMARY KEY(`viewer_id`, `ask_id`, `owner_ordinal`, `material_ref`),
	FOREIGN KEY (`viewer_id`,`ask_id`) REFERENCES `attention_asks`(`viewer_id`,`ask_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `attention_ask_reverse_support` ON `attention_ask_support` (`viewer_id`,`material_ref`);--> statement-breakpoint
CREATE INDEX `attention_ask_material_owners` ON `attention_ask_support` (`material_ref`);--> statement-breakpoint
CREATE TABLE `attention_ask_transitions` (
	`viewer_id` text NOT NULL,
	`ask_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`kind` text NOT NULL,
	`at` integer NOT NULL,
	`handled_reason` text,
	`operation_ref` text,
	PRIMARY KEY(`viewer_id`, `ask_id`, `ordinal`),
	FOREIGN KEY (`viewer_id`,`ask_id`) REFERENCES `attention_asks`(`viewer_id`,`ask_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "attention_ask_transition_kind" CHECK(("attention_ask_transitions"."kind" = 'handled' AND "attention_ask_transitions"."handled_reason" IS NOT NULL AND "attention_ask_transitions"."handled_reason" IN ('answered-by-user','answered-by-other','taken-on-by-other','moot')) OR ("attention_ask_transitions"."kind" IN ('introduced','restored','moved') AND "attention_ask_transitions"."handled_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `attention_asks` (
	`viewer_id` text NOT NULL,
	`ask_id` text NOT NULL,
	`row_item_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`kind` text NOT NULL,
	`asker` text NOT NULL,
	`since` integer NOT NULL,
	`first_arrival` integer NOT NULL,
	`text` text NOT NULL,
	`introduction_kind` text NOT NULL,
	`introduction_id` text NOT NULL,
	`status` text NOT NULL,
	`rank` integer,
	`handling_ordinal` integer,
	`row_revision` integer NOT NULL,
	`restored` integer NOT NULL,
	`merge_origin` integer NOT NULL,
	PRIMARY KEY(`viewer_id`, `ask_id`),
	CONSTRAINT "attention_ask_kind" CHECK("attention_asks"."kind" IN ('answer','decision','action')),
	CONSTRAINT "attention_ask_record_kind" CHECK("attention_asks"."introduction_kind" IN ('message','activity')),
	CONSTRAINT "attention_ask_status_rank" CHECK(("attention_asks"."status" = 'outstanding' AND "attention_asks"."rank" >= 0 AND "attention_asks"."rank" IS NOT NULL AND "attention_asks"."handling_ordinal" IS NULL) OR ("attention_asks"."status" = 'handled' AND "attention_asks"."rank" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `attention_ask_row_status` ON `attention_asks` (`viewer_id`,`row_item_id`,`status`);--> statement-breakpoint
CREATE INDEX `attention_ask_introduction` ON `attention_asks` (`viewer_id`,`introduction_id`);--> statement-breakpoint
ALTER TABLE `conversation_projected_members` ADD `merge_origin` text;