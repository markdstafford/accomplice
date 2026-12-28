import { sql, type SQL } from 'drizzle-orm';

/** Every message of the conversation `c` is one its owner may still read. */
export const visibleConversation = (source: SQL) => sql`
  EXISTS (SELECT 1 FROM conversation_projected_members m
    WHERE m.viewer = c.viewer AND m.address = c.address)
  AND NOT EXISTS (
    SELECT 1 FROM conversation_projected_members m
    LEFT JOIN source_messages s ON s.id = m.message_id AND s.source_id = ${source}
    LEFT JOIN source_place_access a ON a.source_id = s.source_id
      AND a.place = s.place_id AND a.viewer = c.viewer AND a.visible = 1
    WHERE m.viewer = c.viewer AND m.address = c.address AND a.place IS NULL
  )`;
/** A check without a conversation has to prove each message it read. */
export const provenEvidence = sql`
        json_array_length(r.owner_proof) > 0
        AND EXISTS (SELECT 1 FROM json_each(r.owner_proof) p
          WHERE json_extract(p.value, '$.materialRef') LIKE 'source-message:%')
        AND NOT EXISTS (
          SELECT 1 FROM json_each(r.owner_proof) p
          LEFT JOIN material_state m ON m.material_ref = json_extract(p.value, '$.materialRef')
            AND m.accessible = 1 AND m.deleted = 0 AND m.source_id = r.source
            AND m.current_version = json_extract(p.value, '$.observedVersion')
            AND m.access_epoch = json_extract(p.value, '$.accessEpoch')
          LEFT JOIN material_state parent ON parent.material_ref = m.visibility_ref
            AND parent.accessible = 1 AND parent.deleted = 0 AND parent.source_id = r.source
          LEFT JOIN source_messages s ON m.material_ref LIKE 'source-message:%'
            AND s.id = substr(m.material_ref, length('source-message:') + 1) AND s.source_id = r.source
          LEFT JOIN source_place_access a ON a.source_id = s.source_id
            AND a.place = s.place_id AND a.viewer = r.viewer AND a.visible = 1
          WHERE m.material_ref IS NULL OR (m.visibility_ref IS NOT NULL AND parent.material_ref IS NULL)
            OR (m.material_ref LIKE 'source-message:%' AND a.place IS NULL)
        )`;
