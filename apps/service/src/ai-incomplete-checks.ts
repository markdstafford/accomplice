import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  currentConversationBinding,
  rowItemId,
} from '@accomplice/conversations';
import {
  aiCheckKinds,
  aiIncompleteChecks,
  type AiIncompleteCheck,
  type ContractReply,
} from '@accomplice/contract';
import { readViewReadFence, type ReadDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { errorReply } from './actions.js';
import { teamDestination } from './ai-check-retry.js';
import { readCheckTitle } from './view-rest.js';
import { subscription } from '@accomplice/ai';

const anchorSchema = z.tuple([
  z.int().min(0).max(1),
  z.int(),
  z.int(),
  z.string().min(1).max(128),
  z.string().min(1).max(200),
]);
type Anchor = z.infer<typeof anchorSchema>;
function seal(key: Buffer, scope: string, anchor: Anchor) {
  const payload = Buffer.from(JSON.stringify(anchor));
  const signature = createHmac('sha256', key)
    .update(scope)
    .update(payload)
    .digest();
  return Buffer.concat([payload, signature]).toString('base64url');
}
function unseal(key: Buffer, scope: string, token: string) {
  const bytes = Buffer.from(token, 'base64url');
  try {
    const anchor = anchorSchema.parse(
      JSON.parse(bytes.subarray(0, -32).toString()),
    );
    const expected = Buffer.from(seal(key, scope, anchor));
    const actual = Buffer.from(token);
    return expected.length === actual.length &&
      timingSafeEqual(expected, actual)
      ? anchor
      : undefined;
  } catch {
    return;
  }
}

type Saved = {
  rank: 0 | 1;
  changed: number;
  checkRank: number;
  address: string;
  logicalKey: string;
  checkKind: AiIncompleteCheck['check'];
  basis: string;
  reason: AiIncompleteCheck['reason'];
  retryAtMs: number | null;
  diagnosticPending: 0 | 1;
  providerPaused: 0 | 1;
  destination: string;
};
const checkpoint = (row: Saved): Anchor => [
  row.rank,
  row.changed,
  row.checkRank,
  row.address,
  row.logicalKey,
];

/** Called in the committed read's publication turn. Filter authority in SQL,
 * before both the seek lookahead and any response projection. */
export function readIncompleteChecks(
  db: ReadDatabase,
  key: Buffer,
  limit: number,
  cursor?: string,
  now = Date.now(),
): ContractReply {
  const binding = currentConversationBinding(db);
  if (!binding)
    return { status: 200, body: { items: [], next: null, other: [] } };
  const fence = readViewReadFence(db);
  const scope = JSON.stringify([
    fence.databaseId,
    fence.revision,
    binding.viewer,
    binding.sourceId,
  ]);
  const after = cursor && unseal(key, scope, cursor);
  if (cursor && !after) return errorReply('invalid_request');
  const checkRank = sql.join(
    aiCheckKinds.map((kind, rank) => sql`WHEN ${kind} THEN ${rank}`),
    sql` `,
  );
  const rows = db.all<Saved>(sql`
    WITH authorized AS (
      SELECT CASE WHEN r.state = 'stopped' THEN 0 ELSE 1 END AS rank,
        -r.changed_at AS changed, CASE r.check_kind ${checkRank} ELSE 9 END AS checkRank,
        r.address AS address, r.logical_key AS logicalKey, r.basis AS basis,
        r.check_kind AS checkKind, r.reason AS reason, r.due_at AS retryAtMs,
        EXISTS(SELECT 1 FROM ai_timeout_diagnostics d
          WHERE d.id = r.diagnostic AND d.state <> 'completed') AS diagnosticPending,
        EXISTS(SELECT 1 FROM ai_endpoint_runtime e
          WHERE e.endpoint_id = r.destination AND e.state <> 'ready') AS providerPaused,
        r.destination AS destination
      FROM ai_check_retry r
      JOIN conversation_projected_rows c ON c.viewer = r.viewer AND c.address = r.address
      WHERE r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
        AND r.state IN ('waiting', 'released', 'stopped') AND r.reason IS NOT NULL
        AND EXISTS (SELECT 1 FROM conversation_projected_members m
          WHERE m.viewer = c.viewer AND m.address = c.address)
        AND NOT EXISTS (
          SELECT 1 FROM conversation_projected_members m
          LEFT JOIN source_messages s ON s.id = m.message_id AND s.source_id = r.source
          LEFT JOIN source_place_access a ON a.source_id = s.source_id
            AND a.place = s.place_id AND a.viewer = c.viewer AND a.visible = 1
          WHERE m.viewer = c.viewer AND m.address = c.address AND a.place IS NULL
        )
    )
    SELECT * FROM authorized
    ${
      after
        ? sql`WHERE (rank, changed, checkRank, address, logicalKey) >
      (${after[0]}, ${after[1]}, ${after[2]}, ${after[3]}, ${after[4]})`
        : sql``
    }
    ORDER BY rank, changed, checkRank, address, logicalKey LIMIT ${limit + 1}
  `);
  const visible = rows.slice(0, limit);
  const team = subscription(db);
  const teamWait =
    team.availability?.binding === team.binding?.revision
      ? team.availability
      : null;
  const others = db.all<{
    check: 'grouping' | 'search' | 'topics';
    reason: AiIncompleteCheck['reason'];
    gate: 'stopped' | 'provider' | 'diagnostic' | 'eligible' | 'team-review';
    due: number | null;
    team: 0 | 1;
  }>(sql`
    WITH proof AS (
      SELECT check_kind AS checkKind, r.destination = ${teamDestination} AS team,
        CASE WHEN r.destination = ${teamDestination} AND r.state <> 'stopped'
          AND ${teamWait?.stage === 'inspect' ? 1 : 0} = 1 THEN ${teamWait?.reason ?? 'session'}
          ELSE r.reason END AS reason,
        CASE WHEN r.state = 'stopped' THEN 'stopped'
          WHEN r.destination = ${teamDestination} AND r.reason = 'team-review'
            AND ${team.pause ? 1 : 0} = 1 THEN 'team-review'
          WHEN EXISTS (SELECT 1 FROM ai_endpoint_runtime e WHERE e.endpoint_id = r.destination
            AND e.state <> 'ready') OR (r.destination = ${teamDestination} AND
            ${teamWait?.stage === 'inspect' ? 1 : 0} = 1) THEN 'provider'
          WHEN EXISTS (SELECT 1 FROM ai_timeout_diagnostics d WHERE d.id = r.diagnostic
            AND d.state <> 'completed') THEN 'diagnostic' ELSE 'eligible' END AS gate,
        r.due_at AS due
      FROM ai_check_retry r
      WHERE r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
        AND r.address IS NULL AND r.check_kind IN ('grouping', 'search', 'topics')
        AND r.state IN ('waiting', 'released', 'stopped') AND r.reason IS NOT NULL
        AND json_array_length(r.owner_proof) > 0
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
        )
    )
    SELECT checkKind AS "check", reason, gate, min(due) AS due, team FROM proof
    GROUP BY checkKind, reason, gate, team ORDER BY
      CASE checkKind WHEN 'grouping' THEN 0 WHEN 'search' THEN 1 ELSE 2 END, reason, gate, team
  `);
  return {
    status: 200,
    body: aiIncompleteChecks.parse({
      items: visible.map((row) => {
        const isTeam = row.destination === teamDestination;
        const id = rowItemId(row.address);
        const condition =
          row.rank === 0
            ? 'stopped'
            : isTeam && team.pause && row.reason === 'team-review'
              ? 'team-review'
              : row.diagnosticPending
                ? 'diagnostic'
                : row.providerPaused ||
                    (isTeam && teamWait?.stage === 'inspect')
                  ? 'provider'
                  : row.retryAtMs !== null && row.retryAtMs > now
                    ? 'dated'
                    : 'soon';
        return {
          id: row.basis,
          conversation: { id, label: readCheckTitle(db, id) || 'Conversation' },
          check: row.checkKind,
          reason:
            isTeam && teamWait?.stage === 'inspect' && row.rank !== 0
              ? teamWait.reason
              : row.reason,
          condition,
          retryAtMs: condition === 'dated' ? row.retryAtMs : null,
          team: isTeam,
        };
      }),
      next:
        rows.length > limit
          ? seal(key, scope, checkpoint(visible.at(-1)!))
          : null,
      other: others.map(({ check, reason, gate, due, team }) => {
        const condition =
          gate === 'eligible'
            ? due !== null && due > now
              ? 'dated'
              : 'soon'
            : gate;
        return {
          check,
          reason,
          condition,
          retryAtMs: condition === 'dated' ? due : null,
          team: !!team,
        };
      }),
    }),
  };
}
