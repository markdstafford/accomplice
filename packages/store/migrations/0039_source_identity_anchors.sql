ALTER TABLE `participant_views` ADD `seed_account` text REFERENCES source_accounts(id);--> statement-breakpoint
ALTER TABLE `participants` ADD `kind_unknown` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `ordered` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `photo` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `name_seed` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `photo_seed` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `kind_observation` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `name_observation` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `photo_observation` text;--> statement-breakpoint
ALTER TABLE `source_accounts` ADD `destination_observation` text;--> statement-breakpoint
ALTER TABLE `source_places` ADD `ordered` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `source_places` ADD `reference_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_places` ADD `destination_observation` text;