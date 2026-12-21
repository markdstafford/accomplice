CREATE TABLE `source_message_bodies` (
	`message_id` text PRIMARY KEY NOT NULL,
	`markdown` text NOT NULL,
	`evidence` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `source_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `source_places` ADD `externally_shared` integer;