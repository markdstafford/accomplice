CREATE TEMP TABLE embedding_default_adoption (eligible INTEGER PRIMARY KEY);
--> statement-breakpoint
INSERT INTO temp.embedding_default_adoption SELECT 1
FROM ai_profiles p
JOIN ai_profile_revisions old ON old.id = p.current_revision_id AND old.profile_id = p.id
JOIN ai_routes route ON route.task = 'embedding' AND route.profile_id = p.id
JOIN ai_embedding_space_members member ON member.revision_id = old.id
JOIN embedding_spaces space ON space.id = member.space_id
WHERE p.id = 'local' AND p.kind = 'embedding' AND route.version = 1
  AND old.id = 'local:1' AND old.revision_number = 1 AND old.name = 'Local'
  AND old.created_at_ms = 0 AND old.model = 'Qwen3-Embedding-0.6B' AND old.endpoint_id IS NULL
  AND old.settings = '{"dimension":1024,"unitRecipeId":"unit:v1","topicRecipeId":"topic:v1"}'
  AND old.target = '{"kind":"local","runtime":"node-llama-cpp","fileName":"Qwen3-Embedding-0.6B-f16.gguf","checksum":"owner-pending-checksum"}'
  AND space.id = 'space:default' AND space.defining_revision_id = old.id
  AND space.created_at_ms = 0 AND space.status = 'building'
  AND space.identity_key = '["local","Qwen3-Embedding-0.6B","node-llama-cpp","Qwen3-Embedding-0.6B-f16.gguf","owner-pending-checksum",1024,"unit:v1","topic:v1"]'
  AND NOT EXISTS (
    SELECT 1 FROM ai_profile_revisions r WHERE r.profile_id = p.id AND r.id <> old.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM ai_embedding_space_members m WHERE m.space_id = space.id AND m.revision_id <> old.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM embedding_spaces s WHERE s.id <> space.id AND s.status IN ('building','serving')
  );
--> statement-breakpoint
INSERT INTO ai_profile_revisions
  (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
SELECT 'local:2', 'local', 2, 'Local', 0, 'Qwen3-Embedding-0.6B', '{"dimension":1024,"unitRecipeId":"unit:v1","topicRecipeId":"topic:v1"}',
       '{"kind":"local","runtime":"node-llama-cpp","fileName":"Qwen3-Embedding-0.6B-f16.gguf","checksum":"sha256:421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340"}', NULL
FROM temp.embedding_default_adoption;
--> statement-breakpoint
UPDATE embedding_spaces SET status = 'discarded', cleanup_after_ms = 0
WHERE id = 'space:default' AND EXISTS (SELECT 1 FROM temp.embedding_default_adoption);
--> statement-breakpoint
INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
SELECT 'space:default-f16', '["local","Qwen3-Embedding-0.6B","node-llama-cpp","Qwen3-Embedding-0.6B-f16.gguf","sha256:421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340",1024,"unit:v1","topic:v1"]', 'local:2', 0, 'building' FROM temp.embedding_default_adoption;
--> statement-breakpoint
INSERT INTO ai_embedding_space_members (revision_id, space_id)
SELECT 'local:2', 'space:default-f16' FROM temp.embedding_default_adoption;
--> statement-breakpoint
INSERT INTO ai_target_checks (revision_id, validator_version, checked_at_ms, status, reason)
SELECT 'local:2', 'node-llama-cpp:verified-f16:v1', 0, 'pending-download', 'model-file-missing'
FROM temp.embedding_default_adoption;
--> statement-breakpoint
UPDATE ai_profiles SET current_revision_id = 'local:2'
WHERE id = 'local' AND EXISTS (SELECT 1 FROM temp.embedding_default_adoption);
--> statement-breakpoint
UPDATE ai_routes SET version = 2
WHERE task = 'embedding' AND EXISTS (SELECT 1 FROM temp.embedding_default_adoption);
--> statement-breakpoint
DROP TABLE temp.embedding_default_adoption;
