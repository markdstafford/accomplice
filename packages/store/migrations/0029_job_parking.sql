CREATE TABLE `job_wakes` (
	`reason` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`ready_at` integer NOT NULL
);
--> statement-breakpoint
-- Older queues can have pending and multiple parked handlers for the same
-- key. Preserve the latest obligation, history, pins, and the provider floor.
CREATE TEMP TABLE job_waiting_upgrade AS
SELECT id, keep_id, priority, floor
FROM (
  SELECT id,
    first_value(id) OVER (PARTITION BY key ORDER BY last_trigger_seq DESC, id DESC) AS keep_id,
    max(base_priority) OVER (PARTITION BY key) AS priority,
    max(not_before) OVER (PARTITION BY key) AS floor,
    count(*) OVER (PARTITION BY key) AS duplicates
  FROM jobs
  WHERE execution_mode = 'handler' AND state IN ('pending', 'blocked')
)
WHERE duplicates > 1;
--> statement-breakpoint
UPDATE jobs
SET state = 'done', blocked_reason = NULL, last_error = 'coalesced'
WHERE id IN (SELECT id FROM job_waiting_upgrade WHERE id <> keep_id);
--> statement-breakpoint
UPDATE jobs
SET base_priority = upgrade.priority, not_before = upgrade.floor
FROM job_waiting_upgrade AS upgrade
WHERE jobs.id = upgrade.id AND upgrade.id = upgrade.keep_id;
--> statement-breakpoint
DROP TABLE job_waiting_upgrade;
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_waiting_handler_key` ON `jobs` (`key`) WHERE "jobs"."execution_mode" = 'handler' AND "jobs"."state" IN ('pending', 'blocked');