CREATE TABLE `action_requests` (
	`scope` text NOT NULL,
	`identity` text NOT NULL,
	`route` text NOT NULL,
	`request_hash` text NOT NULL,
	`response_status` integer NOT NULL,
	`response_body_json` text,
	`recorded_at_ms` integer NOT NULL,
	PRIMARY KEY(`scope`, `identity`)
);
--> statement-breakpoint
CREATE INDEX `action_requests_recorded_at` ON `action_requests` (`recorded_at_ms`);--> statement-breakpoint
CREATE TABLE `scratch_items` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`rank` integer NOT NULL,
	`visible` integer NOT NULL,
	CONSTRAINT "scratch_visible_bool" CHECK("scratch_items"."visible" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `scratch_items_visible_rank_id` ON `scratch_items` (`visible`,`rank`,`id`);--> statement-breakpoint
CREATE INDEX `change_log_resnapshot_position` ON `change_log` (`requires_resnapshot`,`position`);