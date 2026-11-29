CREATE TABLE `material_state` (
	`material_ref` text PRIMARY KEY NOT NULL,
	`current_version` integer,
	`deleted` integer DEFAULT false NOT NULL,
	`accessible` integer DEFAULT false NOT NULL,
	`access_epoch` integer DEFAULT 0 NOT NULL,
	`content_version` integer,
	CONSTRAINT "material_access_contract" CHECK(deleted IN (0,1) AND accessible IN (0,1)
    AND (deleted = 0 OR accessible = 0)
    AND access_epoch BETWEEN 0 AND 9007199254740991
    AND (current_version IS NULL OR current_version BETWEEN 0 AND 9007199254740991)
    AND ((substr(material_ref,1,9) = 'property:' AND content_version IS NOT NULL AND content_version BETWEEN 0 AND 9007199254740991)
      OR (substr(material_ref,1,9) <> 'property:' AND content_version IS NULL)))
);
--> statement-breakpoint
CREATE TABLE `property_name_evidence` (
	`projection_id` integer NOT NULL,
	`material_ref` text NOT NULL,
	`observed_version` integer NOT NULL,
	`access_epoch` integer NOT NULL,
	PRIMARY KEY(`projection_id`, `material_ref`),
	FOREIGN KEY (`projection_id`) REFERENCES `property_projections`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "property_name_evidence_contract" CHECK(observed_version BETWEEN 0 AND 9007199254740991
    AND access_epoch BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
CREATE INDEX `property_name_evidence_reverse` ON `property_name_evidence` (`material_ref`);--> statement-breakpoint
CREATE TABLE `property_values_personal` (
	`item_kind` text NOT NULL,
	`item_id` text NOT NULL,
	`property_name` text NOT NULL,
	`state` text NOT NULL,
	`pending_reason` text,
	`value_json` text,
	`stale` integer DEFAULT false NOT NULL,
	`value_version` integer NOT NULL,
	`computed_at` integer,
	`computation_seq` integer,
	`base_suppressed` integer DEFAULT false NOT NULL,
	`user_value_json` text,
	`user_set_at` integer,
	`user_note` text,
	`user_suppressed` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`item_kind`, `item_id`, `property_name`),
	CONSTRAINT "property_state" CHECK(state IN ('pending','empty','set')
    AND ((state = 'pending' AND pending_reason IS NOT NULL AND pending_reason IN ('never-computed','withdrawn') AND stale = 0 AND computed_at IS NULL AND base_suppressed = 0)
      OR (state <> 'pending' AND pending_reason IS NULL))
    AND ((state = 'set' AND value_json IS NOT NULL AND json_valid(value_json))
      OR (state <> 'set' AND value_json IS NULL))),
	CONSTRAINT "property_flags" CHECK(stale IN (0,1) AND base_suppressed IN (0,1)),
	CONSTRAINT "property_versions" CHECK(value_version BETWEEN 1 AND 9007199254740991 AND
    (computation_seq IS NULL OR computation_seq BETWEEN 1 AND 9007199254740991)),
	CONSTRAINT "property_correction" CHECK(user_suppressed IN (0,1) AND
    ((user_set_at IS NULL AND user_value_json IS NULL AND user_note IS NULL AND user_suppressed = 0)
      OR (user_set_at IS NOT NULL AND user_value_json IS NOT NULL AND json_valid(user_value_json))))
);
--> statement-breakpoint
CREATE TABLE `property_projections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`scope` text NOT NULL,
	`property_ref` text NOT NULL,
	`value_version` integer NOT NULL,
	`kind` text NOT NULL,
	`evidence_count` integer NOT NULL,
	CONSTRAINT "property_projection_contract" CHECK(scope IN ('shared','personal') AND kind IN ('text','name')
    AND value_version BETWEEN 1 AND 9007199254740991
    AND ((kind = 'text' AND evidence_count = 0) OR (kind = 'name' AND evidence_count > 0)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `property_projection_identity` ON `property_projections` (`scope`,`property_ref`);--> statement-breakpoint
CREATE TABLE `property_provenance` (
	`scope` text NOT NULL,
	`property_ref` text NOT NULL,
	`value_version` integer NOT NULL,
	`slot` text NOT NULL,
	`origin` text NOT NULL,
	`details` text,
	`computed_at` integer,
	`support_count` integer NOT NULL,
	PRIMARY KEY(`scope`, `property_ref`, `value_version`, `slot`),
	CONSTRAINT "property_provenance_contract" CHECK(scope IN ('shared','personal') AND slot IN ('base','correction')
    AND origin IN ('source','rule','model','user')
    AND (slot <> 'correction' OR (scope = 'personal' AND origin = 'user'))
    AND value_version BETWEEN 1 AND 9007199254740991 AND support_count > 0
    AND ((details IS NULL AND computed_at IS NULL) OR json_valid(details)))
);
--> statement-breakpoint
CREATE TABLE `property_values_shared` (
	`item_kind` text NOT NULL,
	`item_id` text NOT NULL,
	`property_name` text NOT NULL,
	`state` text NOT NULL,
	`pending_reason` text,
	`value_json` text,
	`stale` integer DEFAULT false NOT NULL,
	`value_version` integer NOT NULL,
	`computed_at` integer,
	`computation_seq` integer,
	`base_suppressed` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`item_kind`, `item_id`, `property_name`),
	CONSTRAINT "property_state" CHECK(state IN ('pending','empty','set')
    AND ((state = 'pending' AND pending_reason IS NOT NULL AND pending_reason IN ('never-computed','withdrawn') AND stale = 0 AND computed_at IS NULL AND base_suppressed = 0)
      OR (state <> 'pending' AND pending_reason IS NULL))
    AND ((state = 'set' AND value_json IS NOT NULL AND json_valid(value_json))
      OR (state <> 'set' AND value_json IS NULL))),
	CONSTRAINT "property_flags" CHECK(stale IN (0,1) AND base_suppressed IN (0,1)),
	CONSTRAINT "property_versions" CHECK(value_version BETWEEN 1 AND 9007199254740991 AND
    (computation_seq IS NULL OR computation_seq BETWEEN 1 AND 9007199254740991))
);
--> statement-breakpoint
CREATE TABLE `supporting_material` (
	`scope` text NOT NULL,
	`property_ref` text NOT NULL,
	`value_version` integer NOT NULL,
	`slot` text NOT NULL,
	`material_ref` text NOT NULL,
	`role` text NOT NULL,
	`observed_version` integer NOT NULL,
	`content_version` integer,
	`access_epoch` integer NOT NULL,
	PRIMARY KEY(`scope`, `property_ref`, `value_version`, `slot`, `material_ref`, `role`, `observed_version`, `access_epoch`),
	FOREIGN KEY (`scope`,`property_ref`,`value_version`,`slot`) REFERENCES `property_provenance`(`scope`,`property_ref`,`value_version`,`slot`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "property_support_contract" CHECK(role IN ('direct','inherited-access','withdrawn-hint')
    AND observed_version BETWEEN 0 AND 9007199254740991
    AND access_epoch BETWEEN 0 AND 9007199254740991
    AND (content_version IS NULL OR content_version BETWEEN 0 AND 9007199254740991))
);
--> statement-breakpoint
CREATE INDEX `supporting_material_reverse` ON `supporting_material` (`material_ref`,`role`);
--> statement-breakpoint
CREATE VIRTUAL TABLE property_text_fts USING fts5(
  text, scope UNINDEXED, property_ref UNINDEXED, value_version UNINDEXED, kind UNINDEXED
);
