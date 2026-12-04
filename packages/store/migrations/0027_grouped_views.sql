CREATE TABLE `view_group_membership` (
	`view_id` text NOT NULL,
	`group_id` text NOT NULL,
	`item_kind` text NOT NULL,
	`item_id` text NOT NULL,
	PRIMARY KEY(`view_id`, `group_id`, `item_kind`, `item_id`),
	FOREIGN KEY (`view_id`,`group_id`) REFERENCES `view_groups`(`view_id`,`group_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`view_id`,`item_kind`,`item_id`) REFERENCES `view_membership`(`view_id`,`item_kind`,`item_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `view_group_member_ref` ON `view_group_membership` (`view_id`,`item_kind`,`item_id`);--> statement-breakpoint
CREATE TABLE `view_groups` (
	`view_id` text NOT NULL,
	`group_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	PRIMARY KEY(`view_id`, `group_id`),
	FOREIGN KEY (`view_id`) REFERENCES `views`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "view_group_ordinal_nonnegative" CHECK("view_groups"."ordinal" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `view_group_order` ON `view_groups` (`view_id`,`ordinal`);--> statement-breakpoint
UPDATE `view_projection_state` SET `ready` = 0, `input_revision` = `input_revision` + 1;
