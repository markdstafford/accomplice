DROP INDEX `conversation_grouping_reverse`;--> statement-breakpoint
CREATE INDEX `conversation_grouping_reverse` ON `conversation_grouping_support` (`material_ref`,`work_key`);--> statement-breakpoint
CREATE INDEX `conversation_units_source_page` ON `conversation_units` (`source_id`,`id`);--> statement-breakpoint
CREATE INDEX `conversation_units_place_page` ON `conversation_units` (`source_id`,`place_id`,`id`);--> statement-breakpoint
CREATE INDEX `conversation_grouping_part_anchor` ON `conversation_grouping_parts` (`anchor_id`);