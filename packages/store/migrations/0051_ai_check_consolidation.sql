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
--> statement-breakpoint
CREATE TABLE ai_conversation_order (
  viewer TEXT NOT NULL, address TEXT NOT NULL, live_message TEXT,
  live_sequence INTEGER NOT NULL DEFAULT 0, latest_ms INTEGER,
  front_ms INTEGER NOT NULL DEFAULT 0, cohort INTEGER, PRIMARY KEY (viewer, address)
);
--> statement-breakpoint
CREATE TABLE ai_grouping_channels (
  source TEXT NOT NULL, place TEXT NOT NULL, input_frontier INTEGER NOT NULL DEFAULT 0,
  covered_frontier INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source, place)
);
--> statement-breakpoint
CREATE TABLE ai_order_clock (
  id INTEGER PRIMARY KEY NOT NULL, front TEXT, viewer TEXT,
  judge_ms INTEGER NOT NULL DEFAULT 0, vector_ms INTEGER NOT NULL DEFAULT 0,
  judge_progress INTEGER NOT NULL DEFAULT 0, vector_progress INTEGER NOT NULL DEFAULT 0,
  judge_route TEXT NOT NULL DEFAULT '', seeded INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO ai_order_clock (id) VALUES (1);
--> statement-breakpoint
INSERT INTO ai_conversation_order (viewer, address, latest_ms)
SELECT p.viewer, p.address, max(s.source_time_ms)
FROM conversation_projected_members p
JOIN source_messages s ON s.id = p.message_id AND s.deleted = 0
JOIN source_place_access a ON a.viewer = p.viewer AND a.source_id = s.source_id
  AND a.place = s.place_id AND a.visible = 1
GROUP BY p.viewer, p.address;
