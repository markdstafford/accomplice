import { identityKey } from '@accomplice/ai';

// Historical values from migration 0006, not from the mutable runtime default.
const model = 'Qwen3-Embedding-0.6B';
const target = {
  kind: 'local',
  runtime: 'node-llama-cpp',
  fileName: 'Qwen3-Embedding-0.6B-f16.gguf',
  checksum: 'owner-pending-checksum',
} as const;
const settings = {
  dimension: 1024,
  unitRecipeId: 'unit:v1',
  topicRecipeId: 'topic:v1',
};
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const legacyIdentity = identityKey({ model, target, settings });

/** Render a static data migration once the exact publisher artifact is verified. */
export function renderDefaultAdoption(sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256))
    throw new Error('Expected a verified SHA-256 digest');
  const pinned = { ...target, checksum: 'sha256:' + sha256 };
  const newIdentity = identityKey({ model, target: pinned, settings });

  // Capture eligibility before changing any rows. A reserved ID or the same
  // digest on its own must not cause adoption of a customized selection.
  const gate = 'temp.embedding_default_adoption';
  return (
    [
      'CREATE TEMP TABLE embedding_default_adoption (eligible INTEGER PRIMARY KEY);',
      `INSERT INTO ${gate} SELECT 1
FROM ai_profiles p
JOIN ai_profile_revisions old ON old.id = p.current_revision_id AND old.profile_id = p.id
JOIN ai_routes route ON route.task = 'embedding' AND route.profile_id = p.id
JOIN ai_embedding_space_members member ON member.revision_id = old.id
JOIN embedding_spaces space ON space.id = member.space_id
WHERE p.id = 'local' AND p.kind = 'embedding' AND route.version = 1
  AND old.id = 'local:1' AND old.revision_number = 1 AND old.name = 'Local'
  AND old.created_at_ms = 0 AND old.model = ${quote(model)} AND old.endpoint_id IS NULL
  AND old.settings = ${quote(JSON.stringify(settings))}
  AND old.target = ${quote(JSON.stringify(target))}
  AND space.id = 'space:default' AND space.defining_revision_id = old.id
  AND space.created_at_ms = 0 AND space.status = 'building'
  AND space.identity_key = ${quote(legacyIdentity)}
  AND NOT EXISTS (
    SELECT 1 FROM ai_profile_revisions r WHERE r.profile_id = p.id AND r.id <> old.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM ai_embedding_space_members m WHERE m.space_id = space.id AND m.revision_id <> old.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM embedding_spaces s WHERE s.id <> space.id AND s.status IN ('building','serving')
  );`,
      `INSERT INTO ai_profile_revisions
  (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
SELECT 'local:2', 'local', 2, 'Local', 0, ${quote(model)}, ${quote(JSON.stringify(settings))},
       ${quote(JSON.stringify(pinned))}, NULL
FROM ${gate};`,
      `UPDATE embedding_spaces SET status = 'discarded', cleanup_after_ms = 0
WHERE id = 'space:default' AND EXISTS (SELECT 1 FROM ${gate});`,
      `INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
SELECT 'space:default-f16', ${quote(newIdentity)}, 'local:2', 0, 'building' FROM ${gate};`,
      `INSERT INTO ai_embedding_space_members (revision_id, space_id)
SELECT 'local:2', 'space:default-f16' FROM ${gate};`,
      `INSERT INTO ai_target_checks (revision_id, validator_version, checked_at_ms, status, reason)
SELECT 'local:2', 'node-llama-cpp:verified-f16:v1', 0, 'pending-download', 'model-file-missing'
FROM ${gate};`,
      `UPDATE ai_profiles SET current_revision_id = 'local:2'
WHERE id = 'local' AND EXISTS (SELECT 1 FROM ${gate});`,
      `UPDATE ai_routes SET version = 2
WHERE task = 'embedding' AND EXISTS (SELECT 1 FROM ${gate});`,
      `DROP TABLE ${gate};`,
    ].join('\n--> statement-breakpoint\n') + '\n'
  );
}
