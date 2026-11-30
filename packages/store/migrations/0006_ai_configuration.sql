CREATE TABLE `ai_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`secret_ref` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`key_present` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'unchecked' NOT NULL,
	`last_validated_at_ms` integer,
	CONSTRAINT "ai_credentials_status" CHECK("ai_credentials"."status" IN ('unchecked', 'valid', 'invalid', 'missing')),
	CONSTRAINT "ai_credentials_version" CHECK("ai_credentials"."version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_credentials_secret_ref_unique` ON `ai_credentials` (`secret_ref`);--> statement-breakpoint
CREATE TABLE `ai_embedding_space_members` (
	`revision_id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	FOREIGN KEY (`revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`space_id`) REFERENCES `embedding_spaces`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `embedding_space_members` ON `ai_embedding_space_members` (`space_id`);--> statement-breakpoint
CREATE TABLE `ai_endpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`protocol` text NOT NULL,
	`base_address` text NOT NULL,
	`credential_id` text,
	`allow_insecure_loopback` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'unchecked' NOT NULL,
	`reason` text,
	`last_validated_at_ms` integer,
	FOREIGN KEY (`credential_id`) REFERENCES `ai_credentials`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_endpoints_protocol" CHECK("ai_endpoints"."protocol" IN ('anthropic-messages', 'openai-compatible')),
	CONSTRAINT "ai_endpoints_status" CHECK("ai_endpoints"."status" IN ('unchecked', 'valid', 'invalid', 'missing')),
	CONSTRAINT "ai_endpoints_reason" CHECK("ai_endpoints"."reason" IN ('missing-credential', 'choose-model', 'unchecked', 'unauthorized', 'unreachable', 'model-unavailable', 'operation-unsupported', 'invalid-settings', 'runtime-unavailable', 'model-file-missing')),
	CONSTRAINT "ai_endpoints_version" CHECK("ai_endpoints"."version" >= 1)
);
--> statement-breakpoint
CREATE INDEX `ai_endpoint_credential` ON `ai_endpoints` (`credential_id`);--> statement-breakpoint
CREATE TABLE `ai_job_resolutions` (
	`job_id` integer NOT NULL,
	`trigger_seq` integer NOT NULL,
	`task` text NOT NULL,
	`profile_revision_id` text NOT NULL,
	`first_ready_attempt_id` text NOT NULL,
	`resolved_at_ms` integer NOT NULL,
	PRIMARY KEY(`job_id`, `trigger_seq`),
	FOREIGN KEY (`profile_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_job_task" CHECK("ai_job_resolutions"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding'))
);
--> statement-breakpoint
CREATE TABLE `ai_profile_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`profile_id` text NOT NULL,
	`revision_number` integer NOT NULL,
	`name` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`model` text NOT NULL,
	`settings` text NOT NULL,
	`target` text NOT NULL,
	`endpoint_id` text,
	FOREIGN KEY (`profile_id`) REFERENCES `ai_profiles`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_revision_number" CHECK("ai_profile_revisions"."revision_number" >= 1),
	CONSTRAINT "ai_revision_target_json" CHECK(json_valid("ai_profile_revisions"."target")),
	CONSTRAINT "ai_revision_settings_json" CHECK(json_valid("ai_profile_revisions"."settings")),
	CONSTRAINT "ai_revision_target_ref" CHECK((json_extract("ai_profile_revisions"."target", '$.kind') = 'local' AND "ai_profile_revisions"."endpoint_id" IS NULL) OR
    (json_extract("ai_profile_revisions"."target", '$.kind') = 'remote' AND "ai_profile_revisions"."endpoint_id" IS NOT NULL AND "ai_profile_revisions"."endpoint_id" = json_extract("ai_profile_revisions"."target", '$.endpointId')))
);
--> statement-breakpoint
CREATE INDEX `ai_revision_endpoint` ON `ai_profile_revisions` (`endpoint_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_revision_number_unique` ON `ai_profile_revisions` (`profile_id`,`revision_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_profile_revisions_profile_id_id_unique` ON `ai_profile_revisions` (`profile_id`,`id`);--> statement-breakpoint
CREATE TABLE `ai_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`current_revision_id` text NOT NULL,
	FOREIGN KEY (`id`,`current_revision_id`) REFERENCES `ai_profile_revisions`(`profile_id`,`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_profiles_kind" CHECK("ai_profiles"."kind" IN ('language', 'embedding'))
);
--> statement-breakpoint
CREATE TABLE `ai_routes` (
	`task` text PRIMARY KEY NOT NULL,
	`profile_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `ai_profiles`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_routes_task" CHECK("ai_routes"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_routes_version" CHECK("ai_routes"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE `ai_target_checks` (
	`revision_id` text PRIMARY KEY NOT NULL,
	`endpoint_version` integer,
	`credential_version` integer,
	`validator_version` text,
	`checked_at_ms` integer,
	`status` text DEFAULT 'unchecked' NOT NULL,
	`reason` text,
	`native_schema` integer,
	`model_verified` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_target_checks_status" CHECK("ai_target_checks"."status" IN ('unchecked', 'valid', 'invalid', 'missing', 'pending-download')),
	CONSTRAINT "ai_target_checks_reason" CHECK("ai_target_checks"."reason" IN ('missing-credential', 'choose-model', 'unchecked', 'unauthorized', 'unreachable', 'model-unavailable', 'operation-unsupported', 'invalid-settings', 'runtime-unavailable', 'model-file-missing'))
);
--> statement-breakpoint
CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`attempt_id` text NOT NULL,
	`task` text NOT NULL,
	`profile_revision_id` text NOT NULL,
	`endpoint_id` text,
	`started_at_ms` integer NOT NULL,
	`finished_at_ms` integer,
	`outcome` text NOT NULL,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_read_tokens` integer,
	`cache_write_tokens` integer,
	`cost_kind` text NOT NULL,
	`amount_millionths` integer,
	`currency` text,
	FOREIGN KEY (`profile_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`endpoint_id`) REFERENCES `ai_endpoints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "ai_usage_task" CHECK("ai_usage"."task" IN ('grouping-judge', 'conversation-properties', 'conversation-summary', 'outcome-evidence', 'topic-assignment', 'attention', 'embedding')),
	CONSTRAINT "ai_usage_outcome" CHECK("ai_usage"."outcome" IN ('started', 'success', 'invalid-output', 'failed', 'indeterminate')),
	CONSTRAINT "ai_usage_cost" CHECK("ai_usage"."cost_kind" IN ('reported', 'estimate', 'unknown', 'local-zero'))
);
--> statement-breakpoint
CREATE INDEX `ai_usage_time_task` ON `ai_usage` (`started_at_ms`,`task`);--> statement-breakpoint
CREATE INDEX `ai_usage_time_revision` ON `ai_usage` (`started_at_ms`,`profile_revision_id`);--> statement-breakpoint
CREATE TABLE `embedding_spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`identity_key` text NOT NULL,
	`defining_revision_id` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`status` text NOT NULL,
	FOREIGN KEY (`defining_revision_id`) REFERENCES `ai_profile_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "embedding_space_status" CHECK("embedding_spaces"."status" IN ('serving', 'building', 'discarded', 'retired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `embedding_one_serving` ON `embedding_spaces` (`status`) WHERE "embedding_spaces"."status" = 'serving';--> statement-breakpoint
CREATE UNIQUE INDEX `embedding_one_building` ON `embedding_spaces` (`status`) WHERE "embedding_spaces"."status" = 'building';

--> statement-breakpoint
CREATE TRIGGER ai_revision_immutable_update BEFORE UPDATE ON ai_profile_revisions
BEGIN SELECT RAISE(ABORT, 'AI revisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_revision_immutable_delete BEFORE DELETE ON ai_profile_revisions
BEGIN SELECT RAISE(ABORT, 'AI revisions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_space_membership_immutable_update BEFORE UPDATE ON ai_embedding_space_members
BEGIN SELECT RAISE(ABORT, 'Embedding space membership is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_space_membership_immutable_delete BEFORE DELETE ON ai_embedding_space_members
BEGIN SELECT RAISE(ABORT, 'Embedding space membership is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER ai_space_definition_immutable BEFORE UPDATE OF identity_key, defining_revision_id, created_at_ms ON embedding_spaces
BEGIN SELECT RAISE(ABORT, 'Embedding space definition is immutable'); END;
--> statement-breakpoint
PRAGMA defer_foreign_keys = ON;
--> statement-breakpoint
INSERT INTO ai_endpoints (id, name, protocol, base_address)
VALUES ('anthropic-default', 'Anthropic', 'anthropic-messages', 'https://api.anthropic.com')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO ai_profiles (id, kind, current_revision_id)
VALUES ('fast','language','fast:1'), ('stronger','language','stronger:1'), ('local','embedding','local:1')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO ai_profile_revisions (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
VALUES
('fast:1','fast',1,'Fast',0,'owner-pending-fast-model','{}','{"kind":"remote","endpointId":"anthropic-default","protocol":"anthropic-messages","baseAddress":"https://api.anthropic.com","credentialId":null,"allowInsecureLoopback":false}','anthropic-default'),
('stronger:1','stronger',1,'Stronger',0,'owner-pending-stronger-model','{}','{"kind":"remote","endpointId":"anthropic-default","protocol":"anthropic-messages","baseAddress":"https://api.anthropic.com","credentialId":null,"allowInsecureLoopback":false}','anthropic-default'),
('local:1','local',1,'Local',0,'Qwen3-Embedding-0.6B','{"dimension":1024,"unitRecipeId":"unit:v1","topicRecipeId":"topic:v1"}','{"kind":"local","runtime":"node-llama-cpp","fileName":"Qwen3-Embedding-0.6B-f16.gguf","checksum":"owner-pending-checksum"}',NULL)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO ai_routes (task, profile_id)
VALUES ('grouping-judge','fast'),('conversation-properties','fast'),('conversation-summary','stronger'),
('outcome-evidence','fast'),('topic-assignment','fast'),('attention','fast'),('embedding','local')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
VALUES ('space:default','["local","Qwen3-Embedding-0.6B","node-llama-cpp","Qwen3-Embedding-0.6B-f16.gguf","owner-pending-checksum",1024,"unit:v1","topic:v1"]','local:1',0,'building')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO ai_embedding_space_members (revision_id, space_id)
VALUES ('local:1','space:default') ON CONFLICT DO NOTHING;

--> statement-breakpoint
INSERT INTO ai_target_checks (revision_id, validator_version, checked_at_ms, status, reason)
VALUES ('local:1','node-llama-cpp:unavailable:v1',0,'invalid','runtime-unavailable')
ON CONFLICT DO NOTHING;
