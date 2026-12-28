-- Preserve completed summary history; only close work for the retired recipe.
UPDATE job_attempts
SET finished = max(started, (SELECT updated_at FROM jobs WHERE jobs.id = job_attempts.job_id)),
    outcome = 'retired'
WHERE finished IS NULL AND id IN (
  SELECT current_attempt_id FROM jobs
  WHERE type = 'conversations.conversation-summary' AND state = 'running'
);
--> statement-breakpoint
UPDATE jobs
SET state = 'done', current_attempt_id = NULL, lease_expires_at = NULL,
    blocked_reason = NULL, last_error = NULL
WHERE type = 'conversations.conversation-summary'
  AND state IN ('pending', 'running', 'blocked');
--> statement-breakpoint
DELETE FROM ai_check_retry WHERE task = 'conversation-summary' OR check_kind = 'summary' OR recipe = 'summary';
--> statement-breakpoint
DELETE FROM ai_check_routes WHERE check_kind = 'summary' AND step_key = 'summary';
--> statement-breakpoint
ALTER TABLE ai_check_retry ADD COLUMN length_recheck INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX ai_retry_length_recheck ON ai_check_retry (logical_key) WHERE length_recheck = 1;
--> statement-breakpoint
UPDATE ai_check_retry
SET length_recheck = 1
WHERE state = 'stopped' AND reason = 'input-too-long' AND destination IN (
  SELECT id FROM ai_connections WHERE kind = 'claude-subscription' AND billing = 'subscription'
);
