CREATE TABLE `source_emoji` (
	`id` text PRIMARY KEY NOT NULL,
	`shortcode` text NOT NULL,
	`workspace_id` text,
	`source_id` text,
	`place_identifier` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "source_emoji_scope" CHECK(("source_emoji"."workspace_id" IS NOT NULL AND "source_emoji"."source_id" IS NULL AND "source_emoji"."place_identifier" IS NULL)
        OR ("source_emoji"."workspace_id" IS NULL AND "source_emoji"."source_id" IS NOT NULL AND "source_emoji"."place_identifier" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_emoji_workspace` ON `source_emoji` (`workspace_id`,`shortcode`) WHERE "source_emoji"."workspace_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `source_emoji_place` ON `source_emoji` (`source_id`,`place_identifier`,`shortcode`) WHERE "source_emoji"."workspace_id" IS NULL;