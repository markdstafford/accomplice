CREATE TABLE `view_dirty_refs` (
	`item_id` text PRIMARY KEY NOT NULL,
	`opened` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `view_membership` (
	`view_id` text NOT NULL,
	`item_kind` text NOT NULL,
	`item_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`unread` integer NOT NULL,
	PRIMARY KEY(`view_id`, `item_kind`, `item_id`),
	FOREIGN KEY (`view_id`) REFERENCES `views`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "view_ordinal_nonnegative" CHECK("view_membership"."ordinal" >= 0),
	CONSTRAINT "view_unread_flag" CHECK("view_membership"."unread" IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `view_membership_order` ON `view_membership` (`view_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `view_membership_ref` ON `view_membership` (`item_kind`,`item_id`,`view_id`);--> statement-breakpoint
CREATE TABLE `view_projection_state` (
	`view_id` text PRIMARY KEY NOT NULL,
	`ready` integer NOT NULL,
	`input_revision` integer NOT NULL,
	`applied_revision` integer NOT NULL,
	FOREIGN KEY (`view_id`) REFERENCES `views`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "view_ready_flag" CHECK("view_projection_state"."ready" IN (0,1)),
	CONSTRAINT "view_revision_order" CHECK("view_projection_state"."input_revision" >= "view_projection_state"."applied_revision" AND "view_projection_state"."applied_revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE `views` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`builtin_key` text,
	`definition_json` text NOT NULL,
	CONSTRAINT "known_builtin" CHECK("views"."builtin_key" in ('todo', 'catch-up', 'all'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `view_owner_builtin` ON `views` (`owner_id`,`builtin_key`);--> statement-breakpoint
CREATE INDEX `view_owner` ON `views` (`owner_id`);