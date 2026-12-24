-- Replace current v1 revisions; historical revisions and existing model artifacts stay intact.
-- Backup restore migrates a copy again and compares every row with the live
-- store, so derive each value from stored rows, never from the clock or random().
CREATE TEMP TABLE embedding_recipe_cutover AS
SELECT p.id AS profile_id, r.id AS prior_id,
  (SELECT max(history.revision_number) + 1 FROM ai_profile_revisions history
   WHERE history.profile_id = p.id) AS next_revision,
  CASE WHEN p.id = 'local' AND r.id = 'local:2' THEN 'local:normalized-v2:local:2'
    ELSE 'normalized-v2:' || r.id END AS next_id,
  CASE WHEN p.id = 'local' AND r.id = 'local:2' THEN 'space:normalized-v2:local'
    ELSE 'space:normalized-v2:' || r.id END AS space_id
FROM ai_profiles p JOIN ai_profile_revisions r ON r.id = p.current_revision_id
WHERE p.kind = 'embedding' AND r.settings ->> '$.unitRecipeId' = 'unit:v1'
  AND r.settings ->> '$.topicRecipeId' = 'topic:v1';
--> statement-breakpoint
INSERT INTO ai_profile_revisions
  (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
SELECT c.next_id, c.profile_id, c.next_revision, r.name, r.created_at_ms, r.model,
  json_set(r.settings, '$.unitRecipeId', 'unit:v2', '$.topicRecipeId', 'topic:v2'),
  r.target, r.endpoint_id
FROM embedding_recipe_cutover c JOIN ai_profile_revisions r ON r.id = c.prior_id;
--> statement-breakpoint
-- Only copy the ticket for an identical local artifact. Runtime still
-- validates file identity and checksum against the new revision.
INSERT INTO ai_target_checks
  (revision_id, endpoint_version, credential_version, validator_version, checked_at_ms,
   status, reason, native_schema, model_verified)
SELECT c.next_id, a.endpoint_version, a.credential_version, a.validator_version,
  a.checked_at_ms, a.status, a.reason, a.native_schema, a.model_verified
FROM embedding_recipe_cutover c JOIN ai_target_checks a ON a.revision_id = c.prior_id
JOIN ai_profile_revisions r ON r.id = c.next_id WHERE r.target ->> '$.kind' = 'local';
--> statement-breakpoint
UPDATE ai_profiles SET current_revision_id = (
  SELECT next_id FROM embedding_recipe_cutover WHERE profile_id = ai_profiles.id
) WHERE id IN (SELECT profile_id FROM embedding_recipe_cutover);
--> statement-breakpoint
-- A v1 space can never serve again, so its cleanup is due at once.
UPDATE embedding_spaces SET
  status = CASE status WHEN 'serving' THEN 'retired' ELSE 'discarded' END,
  cleanup_after_ms = created_at_ms
WHERE status IN ('serving', 'building')
  AND defining_revision_id IN (
    SELECT id FROM ai_profile_revisions
    WHERE settings ->> '$.unitRecipeId' = 'unit:v1' AND settings ->> '$.topicRecipeId' = 'topic:v1'
  );
--> statement-breakpoint
UPDATE ai_routes SET version = version + 1
WHERE task = 'embedding' AND profile_id IN (SELECT profile_id FROM embedding_recipe_cutover);
--> statement-breakpoint
-- The array matches identityKey in ai/src/embedding-space.ts. SQLite JSON
-- scalars below come from the same validated revision as runtime selection.
INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
SELECT c.space_id,
  CASE
  WHEN r.target ->> '$.kind' = 'local' THEN json_array(
    'local', r.model, r.target ->> '$.runtime', r.target ->> '$.fileName', r.target ->> '$.checksum',
    r.settings ->> '$.dimension', 'unit:v2', 'topic:v2')
  WHEN r.target ->> '$.pinnedModelVersion' IS NOT NULL THEN json_array(
    'remote', r.model, 'pinned', r.target ->> '$.pinnedModelVersion',
    r.settings ->> '$.dimension', 'unit:v2', 'topic:v2')
  ELSE json_array(
    'remote', r.model, 'unpinned', r.target ->> '$.protocol', r.target ->> '$.baseAddress',
    r.settings ->> '$.dimension', 'unit:v2', 'topic:v2')
  END,
  c.next_id, r.created_at_ms, 'building'
FROM embedding_recipe_cutover c
JOIN ai_routes a ON a.task = 'embedding' AND a.profile_id = c.profile_id
JOIN ai_profile_revisions r ON r.id = c.next_id;
--> statement-breakpoint
INSERT INTO ai_embedding_space_members (revision_id, space_id)
SELECT c.next_id, c.space_id FROM embedding_recipe_cutover c
JOIN ai_routes a ON a.task = 'embedding' AND a.profile_id = c.profile_id;
--> statement-breakpoint
DROP TABLE embedding_recipe_cutover;

--> statement-breakpoint
ALTER TABLE personal_topic_embedding_versions ADD COLUMN fingerprint text;
