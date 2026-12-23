CREATE TABLE `attention_reply_spans` (
	`id` integer PRIMARY KEY NOT NULL,
	`viewer_id` text NOT NULL,
	`source_binding` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`from_sequence` integer NOT NULL,
	`until_sequence` integer,
	CONSTRAINT "attention_reply_span_nonempty" CHECK("attention_reply_spans"."until_sequence" > "attention_reply_spans"."from_sequence")
);
--> statement-breakpoint
CREATE INDEX `attention_reply_spans_item` ON `attention_reply_spans` (`viewer_id`,`source_binding`,`item_id`,`from_sequence`);--> statement-breakpoint
CREATE INDEX `attention_reply_spans_open` ON `attention_reply_spans` (`viewer_id`,`source_binding`,`item_id`,`kind`) WHERE "attention_reply_spans"."until_sequence" IS NULL;--> statement-breakpoint
CREATE INDEX `attention_reply_spans_member` ON `attention_reply_spans` (`viewer_id`,`source_binding`,`value`,`item_id`,`until_sequence`,`from_sequence`) WHERE "attention_reply_spans"."kind" = 'member';--> statement-breakpoint
ALTER TABLE `attention_actions` ADD `reply_scope_sequence` integer;--> statement-breakpoint
CREATE INDEX `attention_compact_reply_time` ON `attention_actions` (`viewer_id`,`source_binding`,`item_id`,`occurred_at`,`reply_scope_sequence`) WHERE "attention_actions"."reply_scope_sequence" IS NOT NULL;