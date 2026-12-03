CREATE TABLE `attention_important_places` (
	`viewer_id` text NOT NULL,
	`place_id` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `place_id`)
);
--> statement-breakpoint
CREATE TABLE `attention_judgments` (
	`viewer_id` text NOT NULL,
	`item_id` text NOT NULL,
	`topology` integer NOT NULL,
	`accepted_trigger` integer NOT NULL,
	`revision` integer NOT NULL,
	`policy_version` integer NOT NULL,
	`route_generation` integer NOT NULL,
	`state` text NOT NULL,
	`attention` text,
	`importance` text,
	`headline` text,
	`why` text,
	`manifest` text,
	`model_revision` integer,
	`computed_at` integer,
	PRIMARY KEY(`viewer_id`, `item_id`),
	CONSTRAINT "attention_judgment_payload" CHECK((
    "attention_judgments"."state" = 'pending' AND "attention_judgments"."attention" IS NULL AND "attention_judgments"."importance" IS NULL AND
    "attention_judgments"."headline" IS NULL AND "attention_judgments"."why" IS NULL AND "attention_judgments"."manifest" IS NULL AND
    "attention_judgments"."model_revision" IS NULL AND "attention_judgments"."computed_at" IS NULL
  ) OR (
    "attention_judgments"."state" IN ('set', 'stale') AND "attention_judgments"."attention" IS NOT NULL AND "attention_judgments"."importance" IS NOT NULL AND
    "attention_judgments"."attention" IN ('none', 'watch', 'input') AND "attention_judgments"."importance" IN ('low', 'medium', 'high') AND
    "attention_judgments"."headline" IS NOT NULL AND "attention_judgments"."why" IS NOT NULL AND "attention_judgments"."manifest" IS NOT NULL AND "attention_judgments"."computed_at" IS NOT NULL
  ))
);
--> statement-breakpoint
CREATE INDEX `attention_todo_candidates` ON `attention_judgments` (`viewer_id`,`attention`,`state`,`item_id`);--> statement-breakpoint
CREATE TABLE `attention_refresh` (
	`viewer_id` text PRIMARY KEY NOT NULL,
	`recipe_version` integer NOT NULL,
	`route_identity` text NOT NULL,
	`route_generation` integer NOT NULL,
	`after` text NOT NULL,
	`sweeping` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `attention_judgment_support` (
	`viewer_id` text NOT NULL,
	`item_id` text NOT NULL,
	`material_ref` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`viewer_id`, `item_id`, `payload`, `material_ref`)
);
--> statement-breakpoint
CREATE INDEX `attention_support_material` ON `attention_judgment_support` (`material_ref`,`viewer_id`);--> statement-breakpoint
CREATE TABLE `attention_unstructured_results` (
	`viewer_id` text NOT NULL,
	`item_id` text NOT NULL,
	`topology` integer NOT NULL,
	`policy_version` integer NOT NULL,
	`accepted_sequence` integer NOT NULL,
	`revision` integer NOT NULL,
	`recipe_version` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`ask_set` text NOT NULL,
	`ask_bases` text NOT NULL,
	`witnesses` text NOT NULL,
	`manifest` text NOT NULL,
	`decisions` text NOT NULL,
	`stale` integer NOT NULL,
	`route_generation` integer NOT NULL,
	`route_identity` text NOT NULL,
	`provider` text NOT NULL,
	`profile_id` text NOT NULL,
	`profile_revision` integer NOT NULL,
	`model` text NOT NULL,
	`completed_at` integer NOT NULL,
	PRIMARY KEY(`viewer_id`, `item_id`)
);
--> statement-breakpoint
CREATE TABLE `attention_user_policies` (
	`viewer_id` text PRIMARY KEY NOT NULL,
	`policy_key` text NOT NULL,
	`policy_version` integer NOT NULL,
	CONSTRAINT "attention_default_policy" CHECK("attention_user_policies"."policy_key" = 'default' AND "attention_user_policies"."policy_version" > 0)
);
