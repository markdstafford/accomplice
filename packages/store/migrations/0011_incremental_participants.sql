CREATE TABLE `participant_dirty_accounts` (
	`account_id` text PRIMARY KEY NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `participant_dirty_scores` (
	`view_id` text PRIMARY KEY NOT NULL,
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `participant_reply_places` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`due_at` integer,
	`evidence` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`source_id`, `place`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_reply_due` ON `participant_reply_places` (`due_at`);--> statement-breakpoint
CREATE TABLE `participant_reply_samples` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`view_id` text NOT NULL,
	`eligible` integer NOT NULL,
	`delays` text NOT NULL,
	PRIMARY KEY(`source_id`, `place`, `view_id`),
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`,`place`) REFERENCES `participant_reply_places`(`source_id`,`place`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `participant_reply_sample_view` ON `participant_reply_samples` (`view_id`);--> statement-breakpoint
CREATE INDEX `source_messages_author_time` ON `source_messages` (source_id, json_extract(author,'$.identifier'), source_time_ms);
--> statement-breakpoint
INSERT INTO participant_dirty_scores(view_id)
SELECT id FROM participant_views WHERE retired_at IS NULL;
--> statement-breakpoint
INSERT INTO participant_reply_places (source_id, place, due_at)
SELECT a.source_id, a.place, 0 FROM source_place_access a
JOIN slack_connections s ON s.source_id = a.source_id AND s.slack_user_id = a.viewer
WHERE a.visible = 1;
--> statement-breakpoint
UPDATE jobs SET priority_class = 'normal'
WHERE type IN ('slack.history-page', 'slack.history-reconcile')
  AND state IN ('pending', 'running', 'blocked');
