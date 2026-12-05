CREATE TABLE `conversation_operation_conversion` (
	`key` integer PRIMARY KEY NOT NULL,
	`completed` integer NOT NULL,
	`operation` integer,
	`cursor` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_operation_parts` (
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`offset` integer NOT NULL,
	`path` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`sequence`, `kind`, `offset`),
	FOREIGN KEY (`sequence`) REFERENCES `conversation_history`(`sequence`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_operation_part_order` ON `conversation_operation_parts` (`sequence`,`offset`);--> statement-breakpoint
CREATE TABLE `conversation_structural_checkpoint` (
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`consumer` text NOT NULL,
	`through` integer NOT NULL,
	PRIMARY KEY(`viewer`, `source_id`, `consumer`)
);
--> statement-breakpoint
ALTER TABLE `conversation_model_backlog` ADD `consumer_after` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_history_run` ADD `admission` text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_history_run` ADD `admission_revision` integer DEFAULT 0 NOT NULL;