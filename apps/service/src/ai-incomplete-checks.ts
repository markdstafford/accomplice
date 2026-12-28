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
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { errorReply } from './actions.js';
import {
  logicalKeyFor,
  retryCanRebind,
  retryCoalesced,
  retryExecutionExhausted,
  retryStopCurrent,
} from './ai-check-retry.js';
import { dailyCheckStatus, dailyLimitWait } from './ai-daily-limit.js';
import { diagnosticType } from './ai-endpoint-health.js';
import { readCheckTitle } from './view-rest.js';
import {
  blockedCheck,
  recipes,
  resolveCheck,
  type Recipe,
} from '@accomplice/ai';

const blockedCheckPrefix = blockedCheck('' as Recipe);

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
  review: 0 | 1;
  saving: 0 | 1;
  day: 0 | 1;
  setup: 'setup' | 'off' | null;
};
const checkpoint = (row: Saved): Anchor => [
  row.rank,
  row.changed,
  row.checkRank,
  row.address,
  row.logicalKey,
];

/** Every message of the conversation `c` is one its owner may still read. */
const visibleConversation = (source: SQL) => sql`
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
const provenEvidence = sql`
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
// Only consider the attached carrier by primary key. No history or
// terminal payload read is needed to disambiguate a vanished obligation.
const exhausted = sql`coalesce(${retryExecutionExhausted}, 0)`;
/** A saved check that is still to be asked, and whose work has not given up. */
const waitingCheck = sql`(
  ((j.state IN ('pending', 'running', 'blocked') AND j.last_trigger_seq = r.trigger)
    OR ${retryCanRebind} OR ${retryCoalesced}) AND r.state IN ('waiting', 'released'))`;

const forDay = (job: SQL) =>
  sql`(${job}.state = 'blocked' AND ${job}.blocked_reason = ${dailyLimitWait})`;
/**
 * Its own job waits for the day. A new message changes what that job will ask
 * without waking it, so the trigger may have moved on. The conversation waits
 * all the same.
 */
const heldForDay = sql`(r.state IN ('inline', 'waiting', 'released') AND ${forDay(sql`j`)})`;
/** That job will ask something newer than what is saved here. */
const askedAnew = sql`(${heldForDay} AND j.last_trigger_seq <> r.trigger)`;

/**
 * How many checks wait for each connection, and how many conversations have
 * one. A step counts for the connection it is set to use now. Work that has
 * no saved check yet, because its step has no model, is counted by its job.
 * A check that only waits for the day waits for no connection.
 */
export function countWaiting(db: ReadDatabase) {
  const checks = new Map<string, number>();
  const binding = currentConversationBinding(db);
  if (!binding) return { checks, conversations: 0 };
  const rows = db.all<{
    key: string;
    saved: 0 | 1;
    day: 0 | 1;
    recipe: Recipe;
    address: string | null;
  }>(sql`
    SELECT r.logical_key AS key, 1 AS saved, CASE WHEN ${waitingCheck} THEN 0 ELSE 1 END AS day, r.recipe AS recipe, r.address AS address
    FROM ai_check_retry r
    LEFT JOIN jobs j ON j.id = r.job_id
    LEFT JOIN conversation_projected_rows c
      ON c.viewer = r.viewer AND c.address = r.address
    WHERE r.recipe IS NOT NULL
      AND r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
      AND (${waitingCheck} OR ${heldForDay})
      AND CASE WHEN r.address IS NULL THEN ${provenEvidence}
        ELSE c.address IS NOT NULL AND ${visibleConversation(sql`r.source`)} END
    UNION ALL
    SELECT j.key, 0, 0, substr(j.blocked_reason, ${blockedCheckPrefix.length + 1}), c.address
    -- CROSS keeps the few blocked jobs outside. The other way round, SQLite
    -- reads all of them again for every conversation.
    FROM jobs j
    CROSS JOIN conversation_projected_rows c ON c.viewer = ${binding.viewer}
      AND c.address = json_extract(j.payload, '$.address')
    WHERE j.state = 'blocked' AND j.blocked_reason IN (
        SELECT value FROM json_each(${JSON.stringify(recipes.map(blockedCheck))}))
      AND ${visibleConversation(sql`${binding.sourceId}`)}
  `);
  const connections = new Map(
    recipes.map((recipe) => [
      recipe,
      resolveCheck(db, recipe).selected?.connection.id,
    ]),
  );
  const seen = new Set<string>();
  const conversations = new Set<string>();
  for (const { key, saved, day, recipe, address } of rows) {
    if (address) conversations.add(address);
    if (day) continue;
    const check = saved ? key : logicalKeyFor(key);
    if (seen.has(check)) continue;
    seen.add(check);
    const connection = connections.get(recipe);
    if (connection) checks.set(connection, (checks.get(connection) ?? 0) + 1);
  }
  return { checks, conversations: conversations.size };
}

/** Called in the committed read's publication turn. Filter authority in SQL,
 * before both the seek lookahead and any response projection. */
export function readIncompleteChecks(
  db: ReadDatabase,
  key: Buffer,
  limit: number,
  cursor?: string,
  now = Date.now(),
  storageDestinations: readonly string[] = [],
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
  // Work out setup from what the owner has chosen now, not from the saved reason.
  const waits = Object.fromEntries(
    recipes.map((recipe) => {
      const { status } = resolveCheck(db, recipe);
      return [
        recipe,
        status === 'needs-setup' ? 'setup' : status === 'off' ? 'off' : null,
      ];
    }),
  );
  const setup = sql`(SELECT value FROM json_each(${JSON.stringify(waits)})
    WHERE key = r.recipe)`;
  const storage = sql`r.destination IN (
    SELECT value FROM json_each(${JSON.stringify(storageDestinations)})
  )`;
  const live = sql`(
    ${waitingCheck}
    OR ${heldForDay}
    OR ${retryStopCurrent}
    OR (r.state = 'sending' AND ${storage})
    OR ${exhausted}
  )`;
  const stopped = sql`(r.state = 'stopped' OR ${exhausted})`;
  const saving = sql`(NOT ${stopped} AND ${storage})`;
  const providerPaused = sql`EXISTS(SELECT 1 FROM ai_connections c
    LEFT JOIN ai_endpoint_runtime e ON e.endpoint_id = c.endpoint_id
    WHERE c.id = r.destination AND (c.pause IS NOT NULL
      OR coalesce(json_extract(c.availability, '$.stage'), 'ready') <> 'ready'
      OR coalesce(e.state, 'ready') <> 'ready'))`;
  const review = sql`(NOT ${stopped} AND EXISTS(SELECT 1 FROM ai_connections c
    WHERE c.id = r.destination
      AND json_extract(c.pause, '$.reason') = 'review-required'))`;
  const diagnosticPending = sql`EXISTS(SELECT 1 FROM ai_timeout_diagnostics d
    WHERE d.id = r.diagnostic AND d.state <> 'completed')`;
  const { enabled, reached, resetAtMs } = dailyCheckStatus(db, now);
  // A check that is due after the day ends does not wait for that. One behind
  // the test of a timeout waits for the test, which may itself wait for the day.
  const day =
    enabled && reached
      ? sql`(r.recipe IS NOT NULL AND CASE WHEN ${askedAnew} THEN 1 WHEN ${diagnosticPending}
          THEN EXISTS(SELECT 1 FROM jobs d
            WHERE d.key = ${diagnosticType + ':'} || r.diagnostic AND ${forDay(sql`d`)})
          ELSE coalesce(r.due_at, 0) <= ${resetAtMs} END)`
      : sql`0`;
  // It was not asked yet, so what is saved here is not a failure.
  const unasked = sql`(${askedAnew} OR r.sent_at = 0 AND ((${heldForDay} AND r.reason = 'attempts-used-up')
    OR (r.reason = 'needs-setup' AND ${setup} IS NULL AND ${day})))`;
  const reason = sql`CASE
    WHEN r.state = 'stopped' THEN r.reason
    WHEN ${exhausted} THEN 'attempts-used-up'
    WHEN ${saving} THEN 'storage'
    WHEN ${setup} = 'setup' AND coalesce(r.reason, '') <> 'send-unknown' THEN 'needs-setup'
    WHEN ${unasked} THEN 'daily-limit'
    ELSE r.reason END`;
  const rows = db.all<Saved>(sql`
    WITH authorized AS (
      SELECT CASE WHEN ${stopped} THEN 0 ELSE 1 END AS rank,
        -CASE WHEN ${exhausted} THEN max(r.changed_at, j.updated_at)
          ELSE r.changed_at END AS changed,
        CASE r.check_kind ${checkRank} ELSE 9 END AS checkRank,
        r.address AS address, r.logical_key AS logicalKey, r.basis AS basis,
        r.check_kind AS checkKind, ${reason} AS reason, r.due_at AS retryAtMs,
        ${diagnosticPending} AS diagnosticPending, ${providerPaused} AS providerPaused,
        ${review} AS review,
        ${saving} AS saving, ${day} AS day, ${setup} AS setup
      FROM ai_check_retry r
      JOIN conversation_projected_rows c ON c.viewer = r.viewer AND c.address = r.address
      LEFT JOIN jobs j ON j.id = r.job_id
      WHERE r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
        AND ${live}
        AND ${visibleConversation(sql`r.source`)}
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
  const others = db.all<{
    check: 'grouping' | 'search' | 'topics';
    reason: AiIncompleteCheck['reason'];
    gate:
      | 'stopped'
      | 'review'
      | 'provider'
      | 'diagnostic'
      | 'daily-limit'
      | 'eligible'
      | 'setup'
      | 'off'
      | 'storage';
    due: number | null;
  }>(sql`
    WITH proof AS (
      SELECT check_kind AS checkKind,
        ${reason} AS reason,
        CASE WHEN ${stopped} THEN 'stopped'
          WHEN ${saving} THEN 'storage'
          WHEN ${review} THEN 'review'
          WHEN ${setup} IS NOT NULL THEN ${setup}
          WHEN ${providerPaused} THEN 'provider'
          WHEN ${day} THEN 'daily-limit'
          WHEN ${diagnosticPending} THEN 'diagnostic' ELSE 'eligible' END AS gate,
        r.due_at AS due
      FROM ai_check_retry r
      LEFT JOIN jobs j ON j.id = r.job_id
      WHERE r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
        AND r.address IS NULL AND r.check_kind IN ('grouping', 'search', 'topics')
        AND ${live}
        AND ${provenEvidence}
    )
    SELECT checkKind AS "check", reason, gate, min(due) AS due FROM proof
    GROUP BY checkKind, reason, gate ORDER BY
      CASE checkKind WHEN 'grouping' THEN 0 WHEN 'search' THEN 1 ELSE 2 END, reason, gate
  `);
  return {
    status: 200,
    body: aiIncompleteChecks.parse({
      items: visible.map((row) => {
        const id = rowItemId(row.address);
        const condition =
          row.rank === 0
            ? 'stopped'
            : row.saving
              ? 'storage'
              : row.review
                ? 'review'
                : row.setup
                  ? row.setup
                  : row.providerPaused
                    ? 'provider'
                    : row.day
                      ? 'daily-limit'
                      : row.diagnosticPending
                        ? 'diagnostic'
                        : row.retryAtMs !== null && row.retryAtMs > now
                          ? 'dated'
                          : 'soon';
        return {
          id: row.basis,
          conversation: { id, label: readCheckTitle(db, id) || 'Conversation' },
          check: row.checkKind,
          reason: row.reason,
          condition,
          retryAtMs: condition === 'dated' ? row.retryAtMs : null,
        };
      }),
      next:
        rows.length > limit
          ? seal(key, scope, checkpoint(visible.at(-1)!))
          : null,
      other: others.map(({ check, reason, gate, due }) => {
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
        };
      }),
    }),
  };
}
