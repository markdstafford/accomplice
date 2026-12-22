ALTER TABLE `attention_asks` ADD `description_format` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `attention_asks` ADD `description_revision` integer DEFAULT 0 NOT NULL;