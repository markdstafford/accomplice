import type { ReadDatabase } from '@accomplice/store';
import {
  sourceEvidence,
  sourceMessages,
  sourcePlaces,
} from '@accomplice/sources';
import { sql } from 'drizzle-orm';
import {
  conversationCutScope as cuts,
  conversationMergeEdgeAnchors as anchors,
  conversationMergeEdgeSupport as support,
  conversationScopeMarks as marks,
} from '../schema/conversations.js';
import {
  conversationServingMembers as members,
  conversationServingRetirements as retired,
  conversationServingRetiredMembers as retiredMembers,
} from '../schema/replay.js';
import { uncertifiedScope } from '../identity/storage.js';

type ScopeSeeds = {
  addresses: readonly string[];
  aliases: readonly string[];
  messages: readonly string[];
};

/** Traverse the indexed place/anchor graph, not the gap in the ledger. Old
 * anchors remain dependencies: a proof change can change historical lineage
 * even if the edge subsequently closed. Proof references are leaves, not
 * bridges to every other component that happened to use the same evidence. */
export function actionDependencyThrough(
  db: ReadDatabase,
  viewer: string,
  position: number,
  seeds: ScopeSeeds,
): number {
  const addresses = JSON.stringify(seeds.addresses);
  const aliases = JSON.stringify(seeds.aliases);
  const messages = JSON.stringify(seeds.messages);
  return (
    db.get<{ sequence: number | null }>(sql`
    WITH RECURSIVE scope_message(id) AS (
      SELECT p.message_id FROM json_each(${addresses}) ids
      JOIN ${members} p ON p.viewer=${viewer} AND p.address=ids.value
      UNION
      SELECT old.message_id FROM json_each(${aliases}) ids
      JOIN ${retired} r ON r.viewer=${viewer} AND r.address=ids.value
      JOIN ${retiredMembers} old ON old.viewer=r.viewer AND old.address=r.address AND old.position=r.retired
      UNION
      SELECT ids.value FROM json_each(${messages}) ids
    ), scope_place(source_id, place_id) AS (
      SELECT m.source_id,m.place_id FROM scope_message ids
      JOIN ${sourceMessages} m ON m.id=ids.id
      UNION
      SELECT n.source_id,n.place_id FROM scope_place p
      CROSS JOIN ${sourceMessages} m ON m.source_id=p.source_id AND m.place_id=p.place_id
      JOIN ${anchors} a ON a.message_id=m.id
      JOIN ${anchors} other ON other.edge_id=a.edge_id
      JOIN ${sourceMessages} n ON n.id=other.message_id
    ), scope_cut(id) AS (
      SELECT DISTINCT c.cut FROM scope_place p
      JOIN ${cuts} c ON c.role='anchor' AND c.reference=json_array(p.source_id,p.place_id)
    ), scope_edge(id) AS (
      SELECT DISTINCT a.edge_id FROM scope_place p
      CROSS JOIN ${sourceMessages} m ON m.source_id=p.source_id AND m.place_id=p.place_id
      JOIN ${anchors} a ON a.message_id=m.id
    ), scope_proof(ref) AS (
      SELECT w.ref FROM scope_edge a
      JOIN ${support} w ON w.edge_id=a.id
      UNION
      SELECT w.reference FROM scope_cut c
      JOIN ${cuts} w ON w.cut=c.id AND w.role='proof'
    ), dependency(ref) AS (
      SELECT ${uncertifiedScope}
      UNION ALL
      SELECT json_array(source_id,place_id) FROM scope_place
      UNION ALL
      SELECT 'member:'||id FROM scope_message
      UNION ALL
      -- Raw and viewer neighborhoods may differ across merges or cuts. Keep
      -- the structural invalidation for their whole reachable place graph.
      SELECT 'placement:'||json_array(source_id,place_id) FROM scope_place
      WHERE EXISTS (SELECT 1 FROM scope_edge) OR EXISTS (SELECT 1 FROM scope_cut)
      UNION ALL
      SELECT 'cut:'||id FROM scope_cut
      UNION ALL
      SELECT 'proof:'||ref FROM scope_proof
      UNION ALL
      SELECT json_array(m.source_id,m.place_id) FROM scope_proof p
      JOIN ${sourceMessages} m ON p.ref='source-message:'||m.id AND m.id=substr(p.ref,16)
      UNION ALL
      SELECT json_array(m.source_id,m.identifier) FROM scope_proof p
      JOIN ${sourcePlaces} m ON p.ref='source-place:'||m.id AND m.id=substr(p.ref,14)
      UNION ALL
      SELECT json_array(json_extract(e.visibility,'$.place.sourceId'),json_extract(e.visibility,'$.place.identifier'))
      FROM scope_proof p
      JOIN ${sourceEvidence} e ON p.ref='source-evidence:'||e.id AND e.id=substr(p.ref,17)
      WHERE json_extract(e.visibility,'$.place') IS NOT NULL
    )
    SELECT max(d.sequence) AS sequence FROM dependency r
    JOIN ${marks} d ON d.reference=r.ref AND d.sequence>${position}
  `)?.sequence ?? position
  );
}
