CREATE TABLE `storage_release` (
	`id` integer PRIMARY KEY NOT NULL,
	`minimum_writer_version` text NOT NULL,
	CONSTRAINT "storage_release_singleton" CHECK("storage_release"."id" = 1)
);
