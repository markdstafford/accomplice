CREATE TABLE `slack_connections` (
	`source_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`workspace_name` text NOT NULL,
	`workspace_domain` text NOT NULL,
	`slack_user_id` text NOT NULL,
	`slack_user_display_name` text,
	`app_id` text NOT NULL,
	`granted_scopes` text NOT NULL,
	`user_secret_ref` text NOT NULL,
	`app_secret_ref` text NOT NULL,
	`last_validated_at_ms` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "slack_distinct_refs" CHECK("slack_connections"."user_secret_ref" != "slack_connections"."app_secret_ref"),
	CONSTRAINT "slack_granted_scopes" CHECK(json_valid("slack_connections"."granted_scopes") AND json_type("slack_connections"."granted_scopes") = 'array')
);
--> statement-breakpoint
CREATE TABLE `source_health` (
	`source_id` text PRIMARY KEY NOT NULL,
	`live` text NOT NULL,
	`history` text NOT NULL,
	`access_issue` text,
	`validation_notice` text,
	`rate_limit_delay` text,
	`connector_rate_limit_delay` text,
	`updated_at_ms` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "source_live_json" CHECK(json_valid("source_health"."live") AND json_type("source_health"."live") = 'object'),
	CONSTRAINT "source_history_json" CHECK(json_valid("source_health"."history") AND json_type("source_health"."history") = 'object'),
	CONSTRAINT "source_access_issue_json" CHECK("source_health"."access_issue" IS NULL OR (json_valid("source_health"."access_issue") AND json_type("source_health"."access_issue") = 'object')),
	CONSTRAINT "source_validation_notice_json" CHECK("source_health"."validation_notice" IS NULL OR (json_valid("source_health"."validation_notice") AND json_type("source_health"."validation_notice") = 'object')),
	CONSTRAINT "source_rate_limit_delay_json" CHECK("source_health"."rate_limit_delay" IS NULL OR (json_valid("source_health"."rate_limit_delay") AND json_type("source_health"."rate_limit_delay") = 'object')),
	CONSTRAINT "source_connector_delay_json" CHECK("source_health"."connector_rate_limit_delay" IS NULL OR (json_valid("source_health"."connector_rate_limit_delay") AND json_type("source_health"."connector_rate_limit_delay") = 'object'))
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`display_name` text NOT NULL,
	`status` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`identity_locked` integer DEFAULT false NOT NULL,
	CONSTRAINT "source_kind" CHECK("sources"."kind" = 'slack'),
	CONSTRAINT "source_status" CHECK("sources"."status" IN ('connected', 'disconnected')),
	CONSTRAINT "source_identity_locked" CHECK("sources"."identity_locked" IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sources_kind_unique` ON `sources` (`kind`);