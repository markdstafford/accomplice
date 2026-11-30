CREATE TABLE `participant_accounts` (
	`account_id` text PRIMARY KEY NOT NULL,
	`participant_id` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_accounts_participant` ON `participant_accounts` (`participant_id`);--> statement-breakpoint
CREATE TABLE `participant_assignment_accounts` (
	`assignment_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`assignment_id`, `account_id`),
	FOREIGN KEY (`assignment_id`) REFERENCES `participant_assignments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_assignment_account_reverse` ON `participant_assignment_accounts` (`account_id`,`assignment_id`);--> statement-breakpoint
CREATE TABLE `participant_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`choice_id` text NOT NULL,
	`at` integer NOT NULL,
	`current` integer NOT NULL,
	FOREIGN KEY (`choice_id`) REFERENCES `participant_choices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_assignment_choice` ON `participant_assignments` (`choice_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `participant_assignment_current` ON `participant_assignments` (`choice_id`) WHERE "participant_assignments"."current" = 1;--> statement-breakpoint
CREATE TABLE `participant_binding_access` (
	`source_id` text PRIMARY KEY NOT NULL,
	`visible` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `participant_choice_accounts` (
	`choice_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`choice_id`, `account_id`),
	FOREIGN KEY (`choice_id`) REFERENCES `participant_choices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_choice_account_reverse` ON `participant_choice_accounts` (`account_id`,`choice_id`);--> statement-breakpoint
CREATE TABLE `participant_choices` (
	`id` text PRIMARY KEY NOT NULL,
	`viewer` text NOT NULL,
	`writer_order` integer NOT NULL,
	`at` integer NOT NULL,
	`operation` text NOT NULL,
	`label` text,
	`value` text,
	CONSTRAINT "participant_choice_payload" CHECK(CASE "participant_choices"."operation"
    WHEN 'label-add' THEN "participant_choices"."label" IS NOT NULL AND "participant_choices"."label" IN ('manager','report','peer','team','vip','external') AND "participant_choices"."value" IS NULL
    WHEN 'label-remove' THEN "participant_choices"."label" IS NOT NULL AND "participant_choices"."label" IN ('manager','report','peer','team','vip','external') AND "participant_choices"."value" IS NULL
    WHEN 'importance-set' THEN "participant_choices"."label" IS NULL AND "participant_choices"."value" IS NOT NULL AND "participant_choices"."value" IN ('low','medium','high')
    WHEN 'importance-clear' THEN "participant_choices"."label" IS NULL AND "participant_choices"."value" IS NULL
    ELSE 0 END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `participant_choice_order` ON `participant_choices` (`viewer`,`writer_order`);--> statement-breakpoint
CREATE TABLE `participant_importance` (
	`viewer` text NOT NULL,
	`view_id` text NOT NULL,
	`value` text NOT NULL,
	`at` integer NOT NULL,
	`rule_revision` text NOT NULL,
	`slot_revision` integer NOT NULL,
	`reason` text NOT NULL,
	PRIMARY KEY(`viewer`, `view_id`),
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "participant_importance_value" CHECK("participant_importance"."value" IN ('low','medium','high'))
);
--> statement-breakpoint
CREATE TABLE `participant_join_accounts` (
	`join_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`join_id`, `account_id`),
	FOREIGN KEY (`join_id`) REFERENCES `participant_joins`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_join_account_reverse` ON `participant_join_accounts` (`account_id`,`join_id`);--> statement-breakpoint
CREATE TABLE `participant_join_evidence` (
	`join_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	PRIMARY KEY(`join_id`, `evidence_id`),
	FOREIGN KEY (`join_id`) REFERENCES `participant_joins`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`evidence_id`) REFERENCES `source_evidence`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_join_evidence_reverse` ON `participant_join_evidence` (`evidence_id`,`join_id`);--> statement-breakpoint
CREATE TABLE `participant_join_participants` (
	`join_id` text NOT NULL,
	`participant_id` text NOT NULL,
	PRIMARY KEY(`join_id`, `participant_id`),
	FOREIGN KEY (`join_id`) REFERENCES `participant_joins`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_join_participant_reverse` ON `participant_join_participants` (`participant_id`,`join_id`);--> statement-breakpoint
CREATE TABLE `participant_joins` (
	`id` text PRIMARY KEY NOT NULL,
	`operation` text NOT NULL,
	`at` integer NOT NULL,
	`signature` text NOT NULL,
	`before` text NOT NULL,
	`after` text NOT NULL,
	`proofs` text NOT NULL,
	CONSTRAINT "participant_join_operation" CHECK("participant_joins"."operation" in ('join','split','unresolved'))
);
--> statement-breakpoint
CREATE TABLE `participant_kind_overrides` (
	`account_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`evidence_id` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`evidence_id`) REFERENCES `source_evidence`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "participant_override_kind" CHECK("participant_kind_overrides"."kind" = 'agent')
);
--> statement-breakpoint
CREATE INDEX `participant_override_evidence` ON `participant_kind_overrides` (`evidence_id`);--> statement-breakpoint
CREATE TABLE `participant_label_values` (
	`viewer` text NOT NULL,
	`view_id` text NOT NULL,
	`label` text NOT NULL,
	`origin` text NOT NULL,
	`support_key` text NOT NULL,
	`support` text NOT NULL,
	`at` integer NOT NULL,
	`slot_revision` integer NOT NULL,
	PRIMARY KEY(`viewer`, `view_id`, `label`, `origin`, `support_key`),
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "participant_label_origin" CHECK("participant_label_values"."origin" IN ('source','inference')),
	CONSTRAINT "participant_label_value" CHECK("participant_label_values"."label" IN ('manager','report','peer','team','vip','external'))
);
--> statement-breakpoint
CREATE INDEX `participant_label_support_reverse` ON `participant_label_values` (`support_key`,`view_id`);--> statement-breakpoint
CREATE TABLE `participant_seed` (
	`viewer` text PRIMARY KEY NOT NULL,
	`after` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `participant_view_accounts` (
	`viewer` text NOT NULL,
	`account_id` text NOT NULL,
	`view_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `account_id`),
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_view_accounts_view` ON `participant_view_accounts` (`view_id`,`account_id`);--> statement-breakpoint
CREATE INDEX `participant_view_accounts_account` ON `participant_view_accounts` (`account_id`,`viewer`);--> statement-breakpoint
CREATE TABLE `participant_view_proofs` (
	`view_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	PRIMARY KEY(`view_id`, `evidence_id`),
	FOREIGN KEY (`view_id`) REFERENCES `participant_views`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`evidence_id`) REFERENCES `source_evidence`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_proof_evidence` ON `participant_view_proofs` (`evidence_id`,`view_id`);--> statement-breakpoint
CREATE TABLE `participant_views` (
	`id` text PRIMARY KEY NOT NULL,
	`viewer` text NOT NULL,
	`revision` text NOT NULL,
	`retired_at` integer,
	`account_set` text NOT NULL,
	`name_account` text,
	FOREIGN KEY (`name_account`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `participant_views_viewer` ON `participant_views` (`viewer`,`retired_at`,`id`);--> statement-breakpoint
CREATE INDEX `participant_view_retired_set` ON `participant_views` (`viewer`,`account_set`,`retired_at`);--> statement-breakpoint
CREATE TABLE `participants` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name_account` text,
	`inactive` integer NOT NULL,
	`created_at` integer NOT NULL,
	`retired_at` integer,
	`account_set` text NOT NULL,
	FOREIGN KEY (`name_account`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "participant_kind" CHECK("participants"."kind" in ('person','bot','agent')),
	CONSTRAINT "participant_inactive_boolean" CHECK("participants"."inactive" in (0,1))
);
--> statement-breakpoint
CREATE INDEX `participant_retired_set` ON `participants` (`account_set`,`retired_at`);--> statement-breakpoint
CREATE TABLE `slack_directory_cycles` (
	`source_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`caption` text,
	`generation` integer NOT NULL,
	`next_due` integer NOT NULL,
	`phase` text NOT NULL,
	`field` text,
	`selection_sequence` integer NOT NULL,
	`scan_after` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "slack_directory_phase" CHECK("slack_directory_cycles"."phase" IN ('fields','self','profiles','vip','idle'))
);
--> statement-breakpoint
CREATE TABLE `source_account_access` (
	`account_id` text NOT NULL,
	`viewer` text NOT NULL,
	`visible` integer NOT NULL,
	`source_version` text NOT NULL,
	PRIMARY KEY(`account_id`, `viewer`),
	FOREIGN KEY (`account_id`) REFERENCES `source_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_account_access_viewer` ON `source_account_access` (`viewer`,`account_id`);--> statement-breakpoint
CREATE TABLE `source_evidence_observations` (
	`evidence_id` text PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	FOREIGN KEY (`evidence_id`) REFERENCES `source_evidence`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `source_stream_versions` (
	`source_id` text NOT NULL,
	`place` text NOT NULL,
	`stream` text NOT NULL,
	`version` integer NOT NULL,
	PRIMARY KEY(`source_id`, `place`, `stream`),
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_evidence_scope` ON `source_evidence` (json_extract(visibility, '$.place.sourceId'), json_extract(visibility, '$.place.identifier'), json_extract(visibility, '$.viewer'), current);--> statement-breakpoint
CREATE INDEX `source_evidence_authority` ON `source_evidence` (`source_id`,`current`,`subject_source_id`,`fact_key`);
