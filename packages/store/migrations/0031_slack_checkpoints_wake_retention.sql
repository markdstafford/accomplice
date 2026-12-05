ALTER TABLE `jobs` ADD `claim_wake_seq` integer;--> statement-breakpoint
CREATE INDEX `jobs_running_wake_seq` ON `jobs` (`claim_wake_seq`) WHERE "jobs"."state" = 'running';--> statement-breakpoint
ALTER TABLE `job_wakes` ADD `retired` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `job_wakes_retired_seq` ON `job_wakes` (`seq`) WHERE "job_wakes"."retired" = 1;--> statement-breakpoint
ALTER TABLE `slack_access_scan` ADD `retry_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_access_scan` ADD `retry_at_ms` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_catch_up_step` ADD `retry_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `slack_catch_up_step` ADD `retry_at_ms` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Fence old nonce handlers, not their durable scan. The next trusted hello
-- schedules the current checkpoint on the source's one stable key.
UPDATE job_attempts
SET outcome = 'retired', finished = MAX(started, (
  SELECT updated_at FROM jobs WHERE jobs.id = job_attempts.job_id
))
WHERE finished IS NULL AND job_id IN (
  SELECT id FROM jobs
  WHERE type = 'slack.live-access' AND state = 'running'
);
--> statement-breakpoint
UPDATE jobs SET state = 'done', current_attempt_id = NULL,
  lease_expires_at = NULL, blocked_reason = NULL, last_error = 'access-key-upgrade'
WHERE type = 'slack.live-access' AND state IN ('pending', 'blocked', 'running');
--> statement-breakpoint
UPDATE slack_live_state SET access_job = NULL,
  opening_ms = CASE WHEN held = 1 THEN NULL ELSE opening_ms END;
--> statement-breakpoint
-- Original fetching still needs a fresh socket. Its wake is separate from
-- model work even when the two had formerly waited on the same reason.
UPDATE jobs SET blocked_reason = 'slack-live-session:' ||
  substr(blocked_reason, length('lifecycle-source-held:') + 1)
WHERE type = 'lifecycle.original' AND state = 'blocked'
  AND blocked_reason LIKE 'lifecycle-source-held:%';
--> statement-breakpoint
-- Before a worker starts, release the old freshness-only model waits once.
-- A persisted access barrier retains its jobs and existing wake fence.
UPDATE jobs SET state = 'pending', blocked_reason = NULL
WHERE state = 'blocked'
  AND (blocked_reason LIKE 'grouping-source-held:%'
    OR blocked_reason LIKE 'conversation-source-held:%'
    OR blocked_reason LIKE 'attention-source-held:%'
    OR blocked_reason LIKE 'attention-rules-source-held:%'
    OR blocked_reason LIKE 'lifecycle-source-held:%'
    OR blocked_reason LIKE 'topics-source-held:%')
  AND NOT EXISTS (
    SELECT 1 FROM slack_live_state
    WHERE source_id = substr(jobs.blocked_reason, instr(jobs.blocked_reason, ':') + 1)
      AND held = 1
  );
--> statement-breakpoint
-- Catch-up run IDs are never reused, so obsolete/missing runs own terminal
-- drain reasons. Active run reasons remain recurring while their owner lives.
UPDATE job_wakes SET retired = 1
WHERE reason LIKE 'slack-gap-drain:%'
  AND NOT EXISTS (
    SELECT 1 FROM slack_catch_up_run
    WHERE id = substr(job_wakes.reason, length('slack-gap-drain:') + 1)
      AND state IN ('waiting', 'active')
  );
