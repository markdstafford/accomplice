CREATE TABLE `conversation_live_replies` (
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`message_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`change` text NOT NULL,
	PRIMARY KEY(`viewer`, `source_id`, `message_id`)
);
--> statement-breakpoint
CREATE INDEX `conversation_reply_order` ON `conversation_live_replies` (`sequence`,`message_id`);--> statement-breakpoint
CREATE TABLE `conversation_model_backlog` (
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`address` text NOT NULL,
	`retired` integer NOT NULL,
	`reshaped` integer NOT NULL,
	PRIMARY KEY(`viewer`, `source_id`, `address`)
);
--> statement-breakpoint
CREATE TABLE `conversation_refresh_cuts` (
	`viewer` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`target` integer,
	`queued_through` integer NOT NULL,
	`close_at` integer NOT NULL,
	`release_models` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_scope_marks` (
	`reference` text PRIMARY KEY NOT NULL,
	`sequence` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `conversation_projection_generation` ADD `action_position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_history_run` ADD `access_blocked` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `conversation_open_edge` ON `conversation_merge_edges` (`id`) WHERE "conversation_merge_edges"."closed" IS NULL;
--> statement-breakpoint
-- Older operations cannot certify an exact unchanged scope.
INSERT INTO conversation_scope_marks (reference, sequence)
SELECT '@all', COALESCE(MAX(sequence), 0) FROM conversation_history;
--> statement-breakpoint
UPDATE conversation_projection_generation SET action_position = position
WHERE position = (SELECT COALESCE(MAX(sequence), 0) FROM conversation_history);
--> statement-breakpoint
-- The refresh owner now resumes a persisted cut, not an import-long park.
UPDATE jobs SET state = 'pending', blocked_reason = NULL, run_after = 0, not_before = 0
WHERE type = 'conversations.refresh' AND state = 'blocked'
  AND blocked_reason = 'conversations-history-import';
