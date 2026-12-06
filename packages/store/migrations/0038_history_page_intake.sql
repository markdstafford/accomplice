CREATE TABLE `conversation_history_page_debt` (
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`page_id` text NOT NULL,
	`through` integer NOT NULL,
	PRIMARY KEY(`viewer`, `source_id`)
);
--> statement-breakpoint
CREATE TABLE `slack_history_staged_page` (
	`run_id` text PRIMARY KEY NOT NULL,
	`page_id` text NOT NULL,
	`generation` integer NOT NULL,
	`cursor` text NOT NULL,
	`admission_revision` integer NOT NULL,
	`binding` text NOT NULL,
	`access_epoch` integer,
	`observation` integer NOT NULL,
	`response` text NOT NULL,
	`fetched_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `slack_history_run`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`page_id`) REFERENCES `slack_history_page`(`id`) ON UPDATE no action ON DELETE no action
);
