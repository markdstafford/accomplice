CREATE TABLE `embedding_entries` (
	`entry_id` integer PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`input_kind` text NOT NULL,
	`input_id` text NOT NULL,
	`input_version` integer NOT NULL,
	`has_vector` integer NOT NULL,
	`computed_at_ms` integer NOT NULL,
	`profile_revision_id` text NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `embedding_spaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`profile_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "embedding_entry_kind" CHECK(input_kind IN ('unit', 'topic')),
	CONSTRAINT "embedding_entry_version" CHECK(input_version >= 0),
	CONSTRAINT "embedding_entry_has_vector" CHECK(has_vector IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `embedding_entry_sweep` ON `embedding_entries` (`space_id`,`entry_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `embedding_entries_space_id_input_kind_input_id_unique` ON `embedding_entries` (`space_id`,`input_kind`,`input_id`);--> statement-breakpoint
CREATE TABLE `embedding_entry_support` (
	`entry_id` integer NOT NULL,
	`material_kind` text NOT NULL,
	`material_id` text NOT NULL,
	`material_version` integer NOT NULL,
	`access_epoch` integer NOT NULL,
	`material_key` text NOT NULL,
	PRIMARY KEY(`entry_id`, `material_kind`, `material_id`),
	FOREIGN KEY (`entry_id`) REFERENCES `embedding_entries`(`entry_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "embedding_support_clocks" CHECK(material_version >= 0 AND access_epoch >= 0)
);
--> statement-breakpoint
CREATE INDEX `embedding_support_lookup` ON `embedding_entry_support` (`material_key`,`entry_id`);--> statement-breakpoint
CREATE INDEX `embedding_support_reverse` ON `embedding_entry_support` (`material_kind`,`material_id`,`entry_id`);--> statement-breakpoint
CREATE TABLE `embedding_rebuilds` (
	`space_id` text PRIMARY KEY NOT NULL,
	`baseline_position` integer NOT NULL,
	`processed_position` integer NOT NULL,
	`epoch` integer NOT NULL,
	`phase` text NOT NULL,
	`page_cursor` text,
	`sweep_cursor` integer,
	`replay_cursor` integer,
	FOREIGN KEY (`space_id`) REFERENCES `embedding_spaces`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "embedding_rebuild_phase" CHECK(phase IN ('enumerating', 'reconciling', 'catching-up')),
	CONSTRAINT "embedding_rebuild_clocks" CHECK(baseline_position >= 0 AND processed_position >= 0 AND epoch >= 0)
);
--> statement-breakpoint
CREATE TABLE `embedding_rebuild_targets` (
	`space_id` text NOT NULL,
	`input_kind` text NOT NULL,
	`input_id` text NOT NULL,
	`required_version` integer NOT NULL,
	`epoch` integer NOT NULL,
	`covered` integer NOT NULL,
	PRIMARY KEY(`space_id`, `input_kind`, `input_id`),
	FOREIGN KEY (`space_id`) REFERENCES `embedding_rebuilds`(`space_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "embedding_target_kind" CHECK(input_kind IN ('unit', 'topic')),
	CONSTRAINT "embedding_target_clocks" CHECK(required_version >= 0 AND epoch >= 0 AND covered IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `embedding_target_coverage` ON `embedding_rebuild_targets` (`space_id`,`epoch`,`covered`);--> statement-breakpoint
ALTER TABLE `embedding_spaces` ADD `cleanup_after_ms` integer;
--> statement-breakpoint
CREATE TRIGGER embedding_entry_member_insert
BEFORE INSERT ON embedding_entries
WHEN NOT EXISTS (
  SELECT 1 FROM ai_embedding_space_members
  WHERE revision_id = NEW.profile_revision_id AND space_id = NEW.space_id
)
BEGIN SELECT RAISE(ABORT, 'Invalid embedding space membership'); END;
--> statement-breakpoint
CREATE TRIGGER embedding_entry_member_update
BEFORE UPDATE OF space_id, profile_revision_id ON embedding_entries
WHEN NOT EXISTS (
  SELECT 1 FROM ai_embedding_space_members
  WHERE revision_id = NEW.profile_revision_id AND space_id = NEW.space_id
)
BEGIN SELECT RAISE(ABORT, 'Invalid embedding space membership'); END;
