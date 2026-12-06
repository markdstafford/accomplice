CREATE TABLE `conversation_replay_authority` (
	`source_id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_replay_build` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`viewer` text NOT NULL,
	`source_id` text NOT NULL,
	`authority` integer NOT NULL,
	`base` integer NOT NULL,
	`base_position` integer NOT NULL,
	`cold` integer NOT NULL,
	`target` integer NOT NULL,
	`phase` text NOT NULL,
	`completed` integer NOT NULL,
	`operation` integer,
	`historical_cutoff` integer,
	`substep` text NOT NULL,
	`after` text NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `conversation_replay_build_phase` ON `conversation_replay_build` (`phase`,`id`);--> statement-breakpoint
CREATE TABLE `conversation_replay_transitions` (
	`viewer` text NOT NULL,
	`generation` integer NOT NULL,
	`consumer` text NOT NULL,
	`address` text NOT NULL,
	`sequence` integer NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`members` text NOT NULL,
	`fingerprint` text,
	PRIMARY KEY(`viewer`, `generation`, `consumer`, `address`, `sequence`, `key`)
);
--> statement-breakpoint
CREATE INDEX `conversation_replay_transition_order` ON `conversation_replay_transitions` (`viewer`,`consumer`,`generation`,`sequence`,`key`,`address`);--> statement-breakpoint
CREATE TABLE `conversation_versioned_facts` (
	`viewer` text NOT NULL,
	`from_generation` integer NOT NULL,
	`until_generation` integer,
	`removed` integer DEFAULT false NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`place` text,
	`proof` text,
	`value` text NOT NULL,
	PRIMARY KEY(`viewer`, `kind`, `key`, `from_generation`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_versioned_fact_open` ON `conversation_versioned_facts` (`viewer`,`kind`,`key`) WHERE "conversation_versioned_facts"."until_generation" IS NULL;--> statement-breakpoint
CREATE INDEX `conversation_versioned_fact_place` ON `conversation_versioned_facts` (`viewer`,`place`,`kind`,`key`,`from_generation`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_fact_proof` ON `conversation_versioned_facts` (`viewer`,`proof`,`kind`,`key`,`from_generation`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_fact_end` ON `conversation_versioned_facts` (`viewer`,`until_generation`,`kind`,`key`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_fact_start` ON `conversation_versioned_facts` (`viewer`,`from_generation`,`kind`,`key`);--> statement-breakpoint
CREATE TABLE `conversation_versioned_members` (
	`viewer` text NOT NULL,
	`from_generation` integer NOT NULL,
	`until_generation` integer,
	`removed` integer DEFAULT false NOT NULL,
	`message_id` text NOT NULL,
	`address` text NOT NULL,
	`ordinal` integer NOT NULL,
	`merge_origin` text,
	`source_id` text NOT NULL,
	`place_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `message_id`, `from_generation`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_versioned_member_open` ON `conversation_versioned_members` (`viewer`,`message_id`) WHERE "conversation_versioned_members"."until_generation" IS NULL;--> statement-breakpoint
CREATE INDEX `conversation_versioned_member_address` ON `conversation_versioned_members` (`viewer`,`address`,`ordinal`,`from_generation`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_member_place` ON `conversation_versioned_members` (`viewer`,`source_id`,`place_id`,`message_id`,`from_generation`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_member_end` ON `conversation_versioned_members` (`viewer`,`until_generation`,`message_id`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_member_start` ON `conversation_versioned_members` (`viewer`,`from_generation`,`message_id`);--> statement-breakpoint
CREATE TABLE `conversation_versioned_retirements` (
	`viewer` text NOT NULL,
	`address` text NOT NULL,
	`sequence` integer NOT NULL,
	`generation` integer NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `sequence`, `generation`, `message_id`)
);
--> statement-breakpoint
CREATE INDEX `conversation_versioned_retirement_generation` ON `conversation_versioned_retirements` (`viewer`,`generation`,`address`,`sequence`,`message_id`);--> statement-breakpoint
CREATE TABLE `conversation_versioned_rows` (
	`viewer` text NOT NULL,
	`from_generation` integer NOT NULL,
	`until_generation` integer,
	`removed` integer DEFAULT false NOT NULL,
	`address` text NOT NULL,
	`born` integer NOT NULL,
	`explanations` text NOT NULL,
	PRIMARY KEY(`viewer`, `address`, `from_generation`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_versioned_row_open` ON `conversation_versioned_rows` (`viewer`,`address`) WHERE "conversation_versioned_rows"."until_generation" IS NULL;--> statement-breakpoint
CREATE INDEX `conversation_versioned_row_end` ON `conversation_versioned_rows` (`viewer`,`until_generation`,`address`);--> statement-breakpoint
CREATE INDEX `conversation_versioned_row_start` ON `conversation_versioned_rows` (`viewer`,`from_generation`,`address`);--> statement-breakpoint
CREATE TABLE `conversation_viewer_head` (
	`viewer` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`authority` integer NOT NULL,
	`serving` integer NOT NULL,
	`origin` integer NOT NULL,
	`retains_legacy` integer NOT NULL,
	`position` integer NOT NULL,
	`action_position` integer NOT NULL,
	`action_credits` integer DEFAULT 0 NOT NULL,
	`active_build` integer
);
--> statement-breakpoint
CREATE VIEW `conversation_serving_members` AS 
  SELECT l.viewer, l.message_id, l.address, l.ordinal, l.merge_origin
  FROM "conversation_projected_members" l LEFT JOIN "conversation_viewer_head" h ON h.viewer = l.viewer
  WHERE coalesce(h.retains_legacy, 1) = 1 AND NOT EXISTS (
    SELECT 1 FROM "conversation_versioned_members" v WHERE v.viewer = l.viewer AND v.message_id = l.message_id
      AND v.from_generation <= h.serving
      AND (v.until_generation IS NULL OR v.until_generation > h.serving)
  )
  UNION ALL
  SELECT v.viewer, v.message_id, v.address, v.ordinal, v.merge_origin
  FROM "conversation_versioned_members" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer
  WHERE v.from_generation BETWEEN h.origin AND h.serving AND v.removed = 0
    AND (v.until_generation IS NULL OR v.until_generation > h.serving)
;--> statement-breakpoint
CREATE VIEW `conversation_serving_retired_members` AS 
  SELECT l.viewer, l.address, l.position, l.message_id
  FROM "conversation_address_members" l
  WHERE NOT EXISTS (
    SELECT 1 FROM "conversation_versioned_retirements" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer
    WHERE v.viewer = l.viewer AND v.address = l.address AND v.sequence = l.position
      AND v.generation <= h.serving
  )
  UNION ALL
  SELECT v.viewer, v.address, v.sequence AS position, v.message_id
  FROM "conversation_versioned_retirements" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer
  WHERE v.generation = (
    SELECT w.generation FROM "conversation_versioned_retirements" w
    WHERE w.viewer = v.viewer AND w.address = v.address AND w.sequence = v.sequence
      AND w.generation <= h.serving
    ORDER BY w.generation DESC LIMIT 1
  )
;--> statement-breakpoint
CREATE VIEW `conversation_serving_retirements` AS 
  SELECT l.viewer, l.address, max(l.retired, coalesce((
    SELECT v.sequence FROM "conversation_versioned_retirements" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer
    WHERE v.viewer = l.viewer AND v.address = l.address AND v.generation <= h.serving
    ORDER BY v.sequence DESC, v.generation DESC LIMIT 1
  ), l.retired)) AS retired
  FROM "conversation_addresses" l
  UNION ALL
  SELECT v.viewer, v.address, max(v.sequence) AS retired
  FROM "conversation_versioned_retirements" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer AND v.generation <= h.serving
  WHERE NOT EXISTS (
    SELECT 1 FROM "conversation_addresses" l WHERE l.viewer = v.viewer AND l.address = v.address
  )
  GROUP BY v.viewer, v.address
;--> statement-breakpoint
CREATE VIEW `conversation_serving_rows` AS 
  SELECT l.viewer, l.address, l.born, l.explanations
  FROM "conversation_projected_rows" l LEFT JOIN "conversation_viewer_head" h ON h.viewer = l.viewer
  WHERE coalesce(h.retains_legacy, 1) = 1 AND NOT EXISTS (
    SELECT 1 FROM "conversation_versioned_rows" v WHERE v.viewer = l.viewer AND v.address = l.address
      AND v.from_generation <= h.serving
      AND (v.until_generation IS NULL OR v.until_generation > h.serving)
  )
  UNION ALL
  SELECT v.viewer, v.address, v.born, v.explanations
  FROM "conversation_versioned_rows" v JOIN "conversation_viewer_head" h ON h.viewer = v.viewer
  WHERE v.from_generation BETWEEN h.origin AND h.serving AND v.removed = 0
    AND (v.until_generation IS NULL OR v.until_generation > h.serving)
;