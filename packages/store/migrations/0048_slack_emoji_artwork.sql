CREATE TABLE `slack_emoji_catalog` (
	`source_id` text NOT NULL,
	`shortcode` text NOT NULL,
	`asset_key` text,
	PRIMARY KEY(`source_id`, `shortcode`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `slack_emoji_catalog_asset` ON `slack_emoji_catalog` (`source_id`,`asset_key`);--> statement-breakpoint
CREATE TABLE `slack_emoji_picture` (
	`source_id` text NOT NULL,
	`asset_key` text NOT NULL,
	`version` integer,
	`media_type` text,
	`original_size` integer DEFAULT 0 NOT NULL,
	`still_size` integer DEFAULT 0 NOT NULL,
	`original` blob,
	`still` blob,
	`etag` text,
	`modified` text,
	`outcome` text NOT NULL,
	`try_again_after` integer NOT NULL,
	PRIMARY KEY(`source_id`, `asset_key`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `slack_emoji_refresh` (
	`source_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`workspace` text NOT NULL,
	`granted` integer DEFAULT false NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`last_finished` integer,
	`started` integer,
	`recovered` integer DEFAULT false NOT NULL,
	`pending` integer DEFAULT false NOT NULL,
	`usable_list` integer DEFAULT false NOT NULL,
	`next_due` integer DEFAULT 0 NOT NULL,
	`revalidate_at` integer DEFAULT 0 NOT NULL,
	`not_before` integer DEFAULT 0 NOT NULL,
	`scan_after` integer DEFAULT 0 NOT NULL,
	`scan_through` integer,
	`next_discovery` integer DEFAULT 0 NOT NULL,
	`reconcile` integer DEFAULT false NOT NULL,
	`capacity_stop` integer DEFAULT false NOT NULL,
	`next_version` integer DEFAULT 1 NOT NULL,
	`matched` integer DEFAULT 0 NOT NULL,
	`checked` integer DEFAULT 0 NOT NULL,
	`published` integer DEFAULT 0 NOT NULL,
	`refused_hosts` integer DEFAULT 0 NOT NULL,
	`list_outcome` text,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- The earlier catch-all account trigger also fenced workspace evidence that
-- no Browse projection reads. Keep the other predicates; the committed
-- preview tracker adds a fence only when previously usable art proof is lost.
DROP TRIGGER browse_read_source_accounts_u;
--> statement-breakpoint
CREATE TRIGGER browse_read_source_accounts_u AFTER UPDATE ON source_accounts
WHEN OLD.id IS NOT NEW.id
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.identifier IS NOT NEW.identifier
  OR OLD.link IS NOT NEW.link
  OR OLD.source_version IS NOT NEW.source_version
  OR OLD.material_version IS NOT NEW.material_version
  OR OLD.name IS NOT NEW.name
  OR OLD.handle IS NOT NEW.handle
  OR OLD.kind IS NOT NEW.kind
  OR OLD.ordered IS NOT NEW.ordered
  OR OLD.photo IS NOT NEW.photo
  OR OLD.name_seed IS NOT NEW.name_seed
  OR OLD.photo_seed IS NOT NEW.photo_seed
  OR OLD.kind_observation IS NOT NEW.kind_observation
  OR OLD.name_observation IS NOT NEW.name_observation
  OR OLD.photo_observation IS NOT NEW.photo_observation
  OR OLD.destination_observation IS NOT NEW.destination_observation
  OR OLD.deactivated IS NOT NEW.deactivated
BEGIN
  UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1;
END;
