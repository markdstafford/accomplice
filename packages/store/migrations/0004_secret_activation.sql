CREATE TABLE `secret_bindings` (
	`scope` text NOT NULL,
	`name` text NOT NULL,
	`slot` text,
	PRIMARY KEY(`scope`, `name`),
	FOREIGN KEY (`slot`) REFERENCES `secret_slots`(`slot`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `secret_bindings_slot` ON `secret_bindings` (`slot`);--> statement-breakpoint
CREATE TABLE `secret_legacy_cleanup` (
	`scope` text NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`scope`, `name`)
);
--> statement-breakpoint
CREATE TABLE `secret_slots` (
	`slot` text PRIMARY KEY NOT NULL,
	`created_at_ms` integer NOT NULL
);
