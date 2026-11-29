CREATE TABLE `config_records` (
	`namespace` text NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	PRIMARY KEY(`namespace`, `key`),
	CONSTRAINT "config_valid_json" CHECK(json_valid("config_records"."value_json")),
	CONSTRAINT "config_positive_revision" CHECK("config_records"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE `meta` (
	`id` integer PRIMARY KEY NOT NULL,
	`database_id` text NOT NULL,
	CONSTRAINT "meta_singleton" CHECK("meta"."id" = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meta_database_id_unique` ON `meta` (`database_id`);
--> statement-breakpoint
INSERT INTO `meta` (`id`, `database_id`) VALUES (1, lower(hex(randomblob(16))));
