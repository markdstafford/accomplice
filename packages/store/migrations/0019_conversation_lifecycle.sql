CREATE TABLE `lifecycle_rows` (
	`address` text PRIMARY KEY NOT NULL,
	`topology` integer NOT NULL,
	`status_event` text,
	`state_event` text,
	CONSTRAINT "lifecycle_topology_nonnegative" CHECK("lifecycle_rows"."topology" >= 0)
);
--> statement-breakpoint
CREATE TABLE `lifecycle_missing_originals` (
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`native_id` text NOT NULL,
	`place_id` text NOT NULL,
	`job_key` text NOT NULL,
	`reason` text NOT NULL,
	`attempts` integer NOT NULL,
	`epoch` integer,
	`retry_at` integer,
	PRIMARY KEY(`viewer`, `source_id`, `native_id`),
	CONSTRAINT "lifecycle_missing_attempts_nonnegative" CHECK("lifecycle_missing_originals"."attempts" >= 0),
	CONSTRAINT "lifecycle_missing_reason" CHECK("lifecycle_missing_originals"."reason" IN ('deleted','not_visible','unknown'))
);
--> statement-breakpoint
CREATE INDEX `lifecycle_missing_place` ON `lifecycle_missing_originals` (`source_id`,`place_id`);--> statement-breakpoint
CREATE INDEX `lifecycle_missing_retry` ON `lifecycle_missing_originals` (`retry_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `lifecycle_missing_originals_job_key_unique` ON `lifecycle_missing_originals` (`job_key`);--> statement-breakpoint
ALTER TABLE `source_activities` ADD `visibility` text;--> statement-breakpoint
ALTER TABLE `source_messages` ADD `qualifying_edit` text;--> statement-breakpoint
ALTER TABLE `source_messages` ADD `qualifying_post` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `source_messages` ADD `original_missing` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `source_work_items` ADD `visibility` text;--> statement-breakpoint
CREATE INDEX `source_evidence_conversation_anchor` ON `source_evidence` (json_extract(assertion, '$.value.message.sourceId'), json_extract(assertion, '$.value.message.identifier'), `current`);
--> statement-breakpoint
CREATE INDEX `source_evidence_expected_original` ON `source_evidence` (json_extract(assertion, '$.value.place.sourceId'), json_extract(assertion, '$.value.nativeId'), `current`);
--> statement-breakpoint
UPDATE `source_messages` SET `qualifying_edit` = `edited` WHERE `deleted` = 0;
