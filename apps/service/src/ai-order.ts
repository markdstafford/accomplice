import { resolveChecks, type Recipe, type ResolvedCheck } from '@accomplice/ai';
import { currentConversationBinding } from '@accomplice/conversations';
import {
  compareModelRank,
  type ModelCandidate,
  type ModelRank,
  type ReadyModelWork,
} from '@accomplice/jobs';
import { slackModelOpen } from '@accomplice/sources';
import type { ApplicationDatabase, ReadDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { visibleConversation } from './ai-check-authority.js';
import { dailyCheckStatus } from './ai-daily-limit.js';
import type { AiRuntime } from './ai-runtime.js';

const minute = 60_000;
export const groupingGrace = 15 * minute;
const grouping = 'conversations.grouping.';
const steps = {
  'attention.asks.generate': ['ask-generation', 1],
  'attention.asks.check': ['ask-reply', 1],
  'attention.unstructured': ['unstructured-rules', 2],
  'attention.unstructured.background': ['unstructured-rules', 2],
  'conversations.conversation-properties': ['properties', 3],
  'lifecycle.evidence': ['outcome-evidence', 4],
  'topics.assign': ['topic-assignment', 5],
} as const satisfies Record<string, readonly [Recipe, number]>;
const stepTypes = JSON.stringify(Object.keys(steps));
const stepOf = (type: string) =>
  Object.hasOwn(steps, type) ? steps[type as keyof typeof steps] : undefined;
const judgeRecipe = (payload: { kind?: string; cut?: string }): Recipe =>
  payload.kind === 'pair'
    ? 'grouping-pair'
    : payload.cut
      ? 'grouping-cut-recheck'
      : 'grouping-split';

type Routes = ReturnType<typeof readRoutes>;
function readRoutes(
  db: ReadDatabase,
  runtime?: AiRuntime,
  routes = resolveChecks(db),
) {
  const unavailable = new Map<string, boolean>();
  const stoppedEndpoints = runtime
    ? undefined
    : new Set(
        db
          .all<{ id: string }>(
            sql`
      SELECT c.id FROM ai_endpoint_runtime e JOIN ai_connections c ON c.endpoint_id = e.endpoint_id
      WHERE e.state <> 'ready' AND e.binding = cast(c.active_binding AS TEXT)
    `,
          )
          .map(({ id }) => id),
      );
  return new Map(
    [...routes].map(([recipe, route]) => {
      const selected = route.selected;
      const connection = selected?.connection;
      let stopped = connection && unavailable.get(connection.id);
      if (connection && stopped === undefined) {
        stopped =
          !!connection.pause ||
          (runtime && selected
            ? !!runtime.block(db, selected)
            : stoppedEndpoints?.has(connection.id) ||
              (!!connection.availability &&
                connection.availability.stage !== 'ready'));
        unavailable.set(connection.id, stopped);
      }
      return [
        recipe,
        {
          ready: route.status === 'ready' && !!connection && !stopped,
          connection: connection?.id,
          model: selected ? connection!.id + ':' + selected.identity : '',
        },
      ] as const;
    }),
  );
}

type ClockRow = {
  front: string | null;
  viewer: string | null;
  judgeMs: number;
  vectorMs: number;
  judgeProgress: number;
  vectorProgress: number;
  judgeRoute: string;
};
const readClocks = (db: ReadDatabase) =>
  db.get<ClockRow>(sql`
  SELECT front, viewer, judge_ms AS judgeMs, vector_ms AS vectorMs,
    judge_progress AS judgeProgress, vector_progress AS vectorProgress,
    judge_route AS judgeRoute FROM ai_order_clock WHERE id = 1
`)!;

type RankFacts = {
  address: string;
  latest: number | null;
  live: number;
  frontMs: number;
  channels: (string | null)[];
};
type RankRow = Omit<RankFacts, 'channels'> & { places: string };
type Binding = NonNullable<ReturnType<typeof currentConversationBinding>>;
function currentOwners(
  { viewer, sourceId }: Binding,
  addresses: ReadonlySet<string>,
) {
  // Structural units never cross places: placement partitions by source
  // and place before grouping, so each member already names its unit's place.
  return sql`
    FROM conversation_projected_rows c
    LEFT JOIN ai_conversation_order r ON r.viewer = c.viewer AND r.address = c.address
    CROSS JOIN conversation_projected_members p ON p.viewer = c.viewer AND p.address = c.address
    LEFT JOIN source_messages s ON s.id = p.message_id AND s.source_id = ${sourceId}
    LEFT JOIN source_place_access a ON a.source_id = s.source_id AND a.place = s.place_id
      AND a.viewer = c.viewer AND a.visible = 1
    WHERE c.viewer = ${viewer} AND c.address IN (SELECT value FROM json_each(${JSON.stringify([...addresses])}))
    GROUP BY c.address HAVING count(*) = count(a.visible)
  `;
}

function readRanks(
  db: ReadDatabase,
  binding: Binding,
  addresses: ReadonlySet<string>,
  needChannels: boolean,
) {
  if (!addresses.size) return new Map<string, RankFacts>();
  const rows = needChannels
    ? db.all<RankRow>(sql`
      SELECT c.address, r.latest_ms AS latest,
        coalesce(max(r.live_sequence) FILTER (WHERE p.message_id = r.live_message AND s.deleted = 0), 0) AS live,
        coalesce(r.front_ms, 0) AS frontMs,
        json_group_array(DISTINCT s.place_id)
          FILTER (WHERE s.deleted = 0) AS places
      ${currentOwners(binding, addresses)}
    `)
    : db.all<RankRow>(sql`
      SELECT c.address, r.latest_ms AS latest, coalesce(r.front_ms, 0) AS frontMs, '[]' AS places,
        CASE WHEN EXISTS (
          SELECT 1 FROM conversation_projected_members p JOIN source_messages s ON s.id = p.message_id
          WHERE p.viewer = c.viewer AND p.message_id = r.live_message AND p.address = c.address
            AND s.source_id = ${binding.sourceId} AND s.deleted = 0
        ) THEN r.live_sequence ELSE 0 END AS live
      FROM json_each(${JSON.stringify([...addresses])}) wanted
      CROSS JOIN conversation_projected_rows c ON c.viewer = ${binding.viewer} AND c.address = wanted.value
      LEFT JOIN ai_conversation_order r ON r.viewer = c.viewer AND r.address = c.address
      WHERE ${visibleConversation(sql`${binding.sourceId}`)}
    `);
  return new Map(
    rows.map(({ places, ...rank }) => [
      rank.address,
      {
        ...rank,
        channels: needChannels ? (JSON.parse(places) as (string | null)[]) : [],
      },
    ]),
  );
}

function competingAddresses(
  db: ReadDatabase,
  { viewer }: Binding,
  addresses: ReadonlySet<string>,
  own: Pick<ModelRank, 'address' | 'latest' | 'live'>,
) {
  // The persisted live sequence is an upper bound: readRanks checks that
  // its trigger is still a readable member before granting the live rank.
  const latest = own.latest ?? 0;
  const timed = own.latest === null ? 0 : 1;
  return new Set(
    db
      .all<{ address: string }>(
        sql`
    SELECT wanted.value AS address FROM json_each(${JSON.stringify([...addresses])}) wanted
    LEFT JOIN ai_conversation_order o ON o.viewer = ${viewer} AND o.address = wanted.value
    WHERE (coalesce(o.live_sequence, 0), o.latest_ms IS NOT NULL, coalesce(o.latest_ms, 0)) > (${own.live}, ${timed}, ${latest})
      OR ((coalesce(o.live_sequence, 0), o.latest_ms IS NOT NULL, coalesce(o.latest_ms, 0)) = (${own.live}, ${timed}, ${latest})
        AND wanted.value <= ${own.address})
  `,
      )
      .map(({ address }) => address),
  );
}

type Fact = {
  id: number | null;
  place: string;
  kind: 'local' | 'judge' | 'vector';
  recipe: Recipe | null;
  /** Known only for judges, and only when facts name their carrier. */
  running: 0 | 1;
};
function readGrouping(
  db: ReadDatabase,
  { sourceId }: Binding,
  now: number,
  includeVectors: boolean,
  byPlace = false,
) {
  const carrierId = byPlace ? sql`NULL` : sql`j.id`;
  const running = byPlace ? sql`0` : sql`1`;
  // Pending/running/blocked carriers, not historical jobs or dirty proofs, are
  // the obligations. A pair contributes the channels of both of its operands.
  return db.all<Fact>(sql`
    WITH retry_carriers AS MATERIALIZED (
      SELECT DISTINCT job_id AS id FROM ai_check_retry
        WHERE check_kind = 'grouping' AND (state = 'released'
          OR (state = 'waiting' AND due_at < ${now + groupingGrace}))
    ), carriers AS MATERIALIZED (
      SELECT ${carrierId} AS id, j.type, j.payload, 0 AS running FROM jobs j
        WHERE j.state = 'pending' AND j.key GLOB 'conversations.grouping.*' AND j.type LIKE 'conversations.grouping.%'
      UNION ALL
      SELECT ${carrierId} AS id, j.type, j.payload, ${running} AS running FROM jobs j
        WHERE j.state = 'running' AND j.key GLOB 'conversations.grouping.*' AND j.type LIKE 'conversations.grouping.%'
      UNION ALL
      SELECT ${carrierId} AS id, j.type, j.payload, 0 AS running FROM jobs j
        LEFT JOIN retry_carriers r ON r.id = j.id
        WHERE j.state = 'blocked' AND j.type LIKE 'conversations.grouping.%'
          AND (j.blocked_reason LIKE 'needs-setup:check:%' OR j.blocked_reason LIKE 'grouping-source-held:%'
            OR r.id IS NOT NULL)
    ), scoped AS (
      SELECT DISTINCT j.id, w.kind, w.operands
      FROM carriers j
      JOIN conversation_grouping_support d ON d.material_ref = json_extract(j.payload, '$.dependency')
      JOIN conversation_grouping_work w ON w.work_key = d.work_key
      WHERE j.type = 'conversations.grouping.scope'
        AND w.work_key > coalesce(json_extract(j.payload, '$.after'), '')
        AND (w.kind = 'pair' AND (NOT coalesce(json_extract(j.payload, '$.dirtyOnly'), 0) OR w.state = 'dirty')
          OR w.kind = 'split' AND w.state = 'dirty')
    ), parts AS (
      SELECT id, 'local' AS kind, NULL AS recipe, json_extract(payload, '$.id') AS part, 0 AS running
        FROM carriers WHERE type = 'conversations.grouping.discover'
      UNION ALL
      SELECT j.id, 'judge', 'grouping-pair', p.value, j.running FROM carriers j,
        json_each(j.payload, '$.parts') p WHERE j.type = 'conversations.grouping.judge'
          AND json_extract(j.payload, '$.kind') = 'pair'
      UNION ALL
      SELECT j.id, 'local', NULL, p.value, 0
        FROM scoped j, json_each(j.operands, '$.parts') p WHERE j.kind = 'pair'
      ${
        includeVectors
          ? sql`
      UNION ALL
      SELECT NULL, 'vector', NULL, part, 0 FROM (
        SELECT json_extract(w.operands, '$.part') AS part FROM conversation_grouping_work w
          WHERE w.state = 'pending_vectors' AND w.kind = 'similarity'
        UNION
        SELECT p.value FROM conversation_grouping_work w, json_each(w.operands, '$.parts') p
          WHERE w.state = 'pending_vectors' AND w.kind = 'pair'
      )
      `
          : sql``
      }
    ), facts AS (
    SELECT q.id AS id, u.place_id AS place, q.kind, q.recipe, q.running FROM parts q
      CROSS JOIN conversation_grouping_parts p ON p.id = q.part
      CROSS JOIN conversation_units u ON u.id = p.unit_id AND u.source_id = ${sourceId}
    UNION ALL
    SELECT j.id, u.place_id, 'judge',
      CASE WHEN json_extract(j.payload, '$.cut') IS NULL THEN 'grouping-split'
        ELSE 'grouping-cut-recheck' END, j.running
      FROM carriers j
      CROSS JOIN conversation_membership m ON m.conversation_id = json_extract(j.payload, '$.conversation')
      CROSS JOIN conversation_units u ON u.id = m.unit_id AND u.source_id = ${sourceId}
      WHERE j.type = 'conversations.grouping.judge' AND json_extract(j.payload, '$.kind') = 'split'
    UNION ALL
    SELECT j.id, u.place_id, 'local', NULL, 0 FROM scoped j
      CROSS JOIN conversation_membership m ON m.conversation_id = json_extract(j.operands, '$.conversation')
      CROSS JOIN conversation_units u ON u.id = m.unit_id AND u.source_id = ${sourceId}
      WHERE j.kind = 'split'
    UNION ALL
    SELECT j.id, u.place_id, 'local', NULL, 0
      FROM carriers j CROSS JOIN conversation_units u
      WHERE j.type = 'conversations.grouping.seed' AND u.source_id = ${sourceId}
        AND (
          (json_extract(j.payload, '$.before') IS NULL AND u.id > coalesce(json_extract(j.payload, '$.after'), ''))
          OR u.end_ms < json_extract(j.payload, '$.before')
          OR (u.end_ms = json_extract(j.payload, '$.before') AND u.id > json_extract(j.payload, '$.after'))
        )
    UNION ALL
    SELECT j.id, u.place_id, 'local', NULL, 0
      FROM carriers j CROSS JOIN conversation_units u
      WHERE j.type = 'conversations.grouping.scope' AND u.source_id = ${sourceId}
        AND u.source_id = json_extract(j.payload, '$.source')
        AND json_extract(j.payload, '$.dependency') IS NULL
        AND (json_extract(j.payload, '$.place') IS NULL OR u.place_id = json_extract(j.payload, '$.place'))
        AND (
          (json_extract(j.payload, '$.before') IS NULL AND u.id > coalesce(json_extract(j.payload, '$.after'), ''))
          OR u.end_ms < json_extract(j.payload, '$.before')
          OR (u.end_ms = json_extract(j.payload, '$.before') AND u.id > json_extract(j.payload, '$.after'))
        )
        AND (json_extract(j.payload, '$.author') IS NULL OR EXISTS (
          SELECT 1 FROM conversation_membership m JOIN source_messages s ON s.id = m.message_id
          WHERE m.unit_id = u.id AND json_extract(s.author, '$.identifier') = json_extract(j.payload, '$.author')
        ))
    UNION ALL
    SELECT j.id, c.place, 'local', NULL, 0 FROM carriers j CROSS JOIN ai_grouping_channels c
      WHERE j.type = 'conversations.grouping.refresh' AND c.source = ${sourceId}
        AND c.covered_frontier < c.input_frontier
    UNION ALL
    SELECT j.id, u.place_id, 'local', NULL, 0 FROM carriers j
      JOIN source_references r ON r.namespace = json_extract(j.payload, '$.namespace')
        AND r.identifier = json_extract(j.payload, '$.identifier')
      CROSS JOIN conversation_membership m ON m.message_id = r.message_id
      CROSS JOIN conversation_units u ON u.id = m.unit_id AND u.source_id = ${sourceId}
      WHERE j.type = 'conversations.grouping.reference-removed'
        AND (json_extract(j.payload, '$.after') IS NULL OR (r.message_id, r.position) >
          (json_extract(j.payload, '$.after.id'), json_extract(j.payload, '$.after.position')))
    )
    SELECT DISTINCT * FROM facts
  `);
}

const local = 1,
  judge = 2,
  vector = 4,
  frontTime = 8;
const effective = (
  mask: number,
  frontMs: number,
  clocks: Pick<ClockRow, 'judgeMs' | 'vectorMs'>,
) =>
  frontMs >= groupingGrace
    ? 0
    : mask &
      ~(clocks.judgeMs >= groupingGrace ? judge : 0) &
      ~(clocks.vectorMs >= groupingGrace ? vector : 0);

type Check = {
  row: ModelCandidate;
  address: string;
  recipe: Recipe;
  step: number;
  destination: string;
};
const due = (row: ModelCandidate) => Math.max(row.runAfter, row.notBefore);
function readChecks(rows: readonly ModelCandidate[], routes: Routes): Check[] {
  const checks: Check[] = [];
  for (const row of rows) {
    const step = stepOf(row.type);
    if (!step) continue;
    const [recipe, order] = step;
    const route = routes.get(recipe)!;
    if (!route.ready) continue;
    const { address } = JSON.parse(row.payload) as { address?: string };
    if (address)
      checks.push({
        row,
        address,
        recipe,
        step: order,
        destination: 'ai:' + route.connection,
      });
  }
  return checks;
}

const withRank = (
  { address, step, destination }: Check,
  { live, latest }: RankFacts,
): ModelRank => ({ address, step, destination, live, latest });

function masks(facts: Fact[], routes: Routes, serving: boolean) {
  const places = new Map<string, number>();
  for (const fact of facts) {
    const mask =
      fact.kind === 'local'
        ? local
        : fact.kind === 'vector'
          ? serving
            ? vector
            : 0
          : fact.recipe && routes.get(fact.recipe)?.ready
            ? judge
            : 0;
    if (mask) places.set(fact.place, (places.get(fact.place) ?? 0) | mask);
  }
  return places;
}

const serving = (db: ReadDatabase) =>
  !!db.get(sql`
  SELECT 1 FROM embedding_spaces WHERE status = 'serving'
`);

/** A retry whose deadline has arrived can be waiting only for grouping even
 * while its existing carrier is still parked under the retry writer. */
function dueRetryCarriers(db: ReadDatabase, binding: Binding, now: number) {
  return db.all<ModelCandidate>(sql`
    SELECT j.id, j.key, j.type, j.payload, j.state, r.due_at AS runAfter,
      r.due_at AS notBefore, j.last_trigger_seq AS lastTriggerSeq
    FROM ai_check_retry r
    JOIN jobs j ON j.id = r.job_id AND j.last_trigger_seq = r.trigger
    WHERE r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
      AND r.address IS NOT NULL AND r.recipe IS NOT NULL
      AND r.state = 'waiting' AND r.batch = 0 AND r.due_at <= ${now}
      AND j.state = 'blocked' AND j.blocked_reason = 'ai-failed-input:' || r.logical_key
      AND NOT EXISTS (SELECT 1 FROM ai_timeout_diagnostics d
        WHERE d.id = r.diagnostic AND d.state <> 'completed')
  `);
}

function groupingWaitSnapshot(
  db: ReadDatabase,
  binding: Binding,
  now: number,
  options?: { resolved: ReadonlyMap<Recipe, ResolvedCheck>; byPlace: true },
) {
  const day = dailyCheckStatus(db, now);
  if (!day.enabled || day.reached || !slackModelOpen(db, binding.sourceId))
    return;
  const routes = readRoutes(db, undefined, options?.resolved);
  const readyTypes = Object.keys(steps).filter(
    (type) => routes.get(stepOf(type)![0])?.ready,
  );
  if (!readyTypes.length) return;
  const checks = sql.join(
    readyTypes.map(
      (type) => sql`
    SELECT ${
      type === 'topics.assign'
        ? sql`json_extract(payload, '$.address')`
        : sql`substr(key, ${type.length + 2})`
    } AS address FROM jobs
    WHERE state = 'pending' AND max(run_after, not_before) <= ${now}
      AND key >= ${type + ':'} AND key < ${type + ';'} AND type = ${type}
  `,
    ),
    sql` UNION `,
  );
  const addresses = new Set(
    db.all<{ address: string }>(checks).map(({ address }) => address),
  );
  for (const { type, payload } of dueRetryCarriers(db, binding, now)) {
    if (!readyTypes.includes(type)) continue;
    const { address } = JSON.parse(payload) as { address?: string };
    if (address) addresses.add(address);
  }
  if (!addresses.size) return;
  const clocks = readClocks(db);
  const route = groupingRoute(routes);
  if (route !== clocks.judgeRoute) clocks.judgeMs = 0;
  const hasVectors = clocks.vectorMs < groupingGrace && serving(db);
  const facts = readGrouping(db, binding, now, hasVectors, options?.byPlace);
  const places = masks(facts, routes, hasVectors);
  return { facts, routes, addresses, places, clocks };
}

/** Only current, authorized and otherwise ready conversation checks count. */
export function groupingWaits(
  db: ReadDatabase,
  binding: Binding,
  now: number,
  resolved = resolveChecks(db),
) {
  const snapshot = groupingWaitSnapshot(db, binding, now, {
    resolved,
    byPlace: true,
  });
  if (!snapshot) return new Set<string>();
  const { addresses, places, clocks } = snapshot;
  const held = [...places]
    .filter(([, mask]) => effective(mask, 0, clocks))
    .map(([place]) => place);
  if (!held.length) return new Set<string>();
  return new Set(
    db
      .all<{ address: string }>(
        sql`
    SELECT c.address ${currentOwners(binding, addresses)}
      AND coalesce(r.front_ms, 0) < ${groupingGrace}
      AND max(s.deleted = 0 AND s.place_id IN (
        SELECT value FROM json_each(${JSON.stringify(held)})))
  `,
      )
      .map(({ address }) => address),
  );
}

/** Due grouping retries use the same borrowed rank as their eventual carriers. */
export function retryGroupingOrder(db: ReadDatabase, now: number) {
  const binding = currentConversationBinding(db);
  const snapshot = binding && groupingWaitSnapshot(db, binding, now);
  const ranks = new Map<number, ModelRank>();
  const waits = new Set<string>();
  if (!snapshot) return { ranks, waits };
  const { facts, addresses, places, clocks, routes } = snapshot;
  if (!places.size) return { ranks, waits };
  const owners = readRanks(db, binding, addresses, true);
  const best = new Map<string, ModelRank>();
  for (const [address, owner] of owners) {
    const { live, latest, frontMs } = owner;
    const rank = { address, live, latest, step: 0 };
    for (const place of owner.channels) {
      if (!place) continue;
      const mask = effective(places.get(place) ?? 0, frontMs, clocks);
      if (mask) waits.add(address);
      if (!(mask & judge)) continue;
      const before = best.get(place);
      if (!before || compareModelRank(rank, before) < 0) best.set(place, rank);
    }
  }
  for (const { id, kind, place, recipe } of facts) {
    if (
      kind !== 'judge' ||
      id === null ||
      !recipe ||
      !routes.get(recipe)?.ready
    )
      continue;
    const rank = best.get(place);
    const before = ranks.get(id);
    if (rank && (!before || compareModelRank(rank, before) < 0))
      ranks.set(id, rank);
  }
  return { ranks, waits };
}

const groupingRoute = (routes: Routes) =>
  JSON.stringify(
    ['grouping-pair', 'grouping-split', 'grouping-cut-recheck'].map(
      (r) => routes.get(r as Recipe)!.model,
    ),
  );

type Sample = {
  at: number;
  awakeAt: number;
  front: string | null;
  viewer: string | null;
  /** Clocks that count until the next sample: `frontTime`, `judge`, `vector`. */
  counting: number;
  clock: ClockRow;
};

/** A clock pauses while newer ready checks go first on every connection its
 * work could use. The front and vector clocks ask whether the front's own
 * checks would be next; the judge clock asks the same of the front's judges. */
function countingClocks(
  front: ModelRank,
  waiting: number,
  checks: readonly Check[],
  candidates: readonly ModelCandidate[],
  facts: readonly Fact[],
  routes: Routes,
  owners: ReadonlyMap<string, RankFacts>,
  ranks: ReadonlyMap<number, ModelRank | null>,
  now: number,
) {
  const taken = new Set<string>();
  for (const { row, address, destination } of checks) {
    // A parked retry can't take a slot until the retry writer releases it.
    if (due(row) > now || row.state === 'blocked') continue;
    // The front clock already let this one go; the next front's time can run.
    if ((owners.get(address)?.frontMs ?? 0) >= groupingGrace) continue;
    const rank = ranks.get(row.id);
    if (rank && compareModelRank(rank, front) < 0) taken.add(destination);
  }
  let counting = 0;
  if (
    checks.some(
      ({ row, address, destination }) =>
        address === front.address && due(row) <= now && !taken.has(destination),
    )
  )
    counting |= frontTime | (waiting & vector);
  if (waiting & judge) {
    const channels = new Set(owners.get(front.address)!.channels);
    const unsent = new Set(candidates.map(({ id }) => id));
    if (
      facts.some(({ id, kind, place, recipe, running }) => {
        const route = recipe && routes.get(recipe);
        return (
          kind === 'judge' &&
          route?.ready &&
          channels.has(place) &&
          // A judge already with its provider is not waiting for a turn.
          ((running && !unsent.has(id!)) ||
            !taken.has('ai:' + route.connection))
        );
      })
    )
      counting |= judge;
  }
  return counting;
}

export function aiOrderPolicy(
  database: ApplicationDatabase,
  runtime: AiRuntime | undefined,
  ensure: (connection: string) => void,
  awakeNow?: () => number,
) {
  let saved: Sample | undefined;

  const policy: ReadyModelWork = {
    retire(tx, row) {
      if (!stepOf(row.type)) return;
      const { address } = JSON.parse(row.payload) as { address?: string };
      if (!address) return;
      // Topics is composed with the installation owner, not the Slack viewer.
      const keys = JSON.stringify(
        Object.keys(steps).map((type) =>
          type === 'topics.assign'
            ? type + ':local:' + address
            : type + ':' + address,
        ),
      );
      tx.db.run(sql`
        UPDATE ai_conversation_order AS o
        SET front_ms = 0, cohort = NULL, live_sequence = 0, live_message = NULL
        WHERE o.address = ${address} AND (o.front_ms > 0 OR o.live_sequence > 0 OR o.cohort IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM jobs j WHERE j.state IN ('pending', 'running', 'blocked')
              AND j.key IN (SELECT value FROM json_each(${keys}))
              AND j.type IN (SELECT value FROM json_each(${stepTypes}))
              AND NOT (j.state = 'blocked' AND (
                j.blocked_reason LIKE 'needs-setup:%' OR
                j.blocked_reason LIKE 'ai-failed-input:%' OR
                j.blocked_reason LIKE 'ai-connection-paused:%'))
              AND (j.state <> 'blocked' OR NOT EXISTS (
                SELECT 1 FROM ai_check_retry r WHERE r.job_id = j.id AND r.state = 'stopped'
              ))
          )`);
      const front = tx.db.run(sql`UPDATE ai_order_clock AS c SET front = NULL
        WHERE c.front = ${address} AND NOT EXISTS (
          SELECT 1 FROM ai_conversation_order o WHERE o.viewer = c.viewer
            AND o.address = c.front AND (o.front_ms > 0 OR o.live_sequence > 0 OR o.cohort IS NOT NULL)
        )`);
      if (front.changes && saved?.front === address) {
        // Close the episode after the terminal publication has committed.
        database.afterCommit(tx, () => {
          saved = undefined;
        });
      }
    },
    sendDebounceTypes: ['attention.asks.generate'],
    optedIn: ({ type }) => !!stepOf(type) || type === grouping + 'judge',
    snapshot(db, rows, now, destinationReady, turn) {
      const ranks = new Map<number, ModelRank | null>();
      const binding = currentConversationBinding(db);
      if (!binding) {
        // An old sample must not accrue time across a missing binding.
        return {
          ranks,
          checkpoint: () => {
            saved = undefined;
          },
        };
      }
      const { viewer } = binding;
      const candidates = rows.filter(
        ({ type }) => stepOf(type) || type.startsWith(grouping),
      );
      if (
        !candidates.length &&
        !saved?.front &&
        !rows.some(({ type }) => type === 'ai.retry.drain')
      )
        return { ranks };
      const day = dailyCheckStatus(db, now);
      const canSend =
        day.enabled && !day.reached && slackModelOpen(db, binding.sourceId);
      if (canSend) candidates.push(...dueRetryCarriers(db, binding, now));
      if (!candidates.length && !saved?.front) return { ranks };

      const routes = readRoutes(db, runtime);
      const route = groupingRoute(routes);
      const checks = canSend ? readChecks(candidates, routes) : [];
      let addresses = new Set(checks.map(({ address }) => address));
      const ownCheck = turn && checks.find(({ row }) => row.id === turn.id);
      if (ownCheck) {
        // A conversation below this one can't win a place, even through a
        // borrowed grouping rank. Keep every step (and preparing claim) for
        // this address and all addresses that could still outrank it.
        const own = readRanks(
          db,
          binding,
          new Set([ownCheck.address]),
          false,
        ).get(ownCheck.address);
        if (!own) return { ranks };
        addresses = competingAddresses(db, binding, addresses, own);
      }
      const clocks = readClocks(db);
      if (clocks.front) addresses.add(clocks.front);

      const previous = saved;
      const awakeAt = awakeNow?.() ?? now;
      const elapsed = previous
        ? Math.floor(
            Math.max(
              0,
              Math.min(minute, now - previous.at, awakeAt - previous.awakeAt),
            ),
          )
        : 0;
      const routeChanged = clocks.judgeRoute !== route;
      if (routeChanged) clocks.judgeMs = 0;
      const hasChecks = checks.length > 0;
      const hasVectors =
        hasChecks && clocks.vectorMs < groupingGrace && serving(db);
      const facts = hasChecks ? readGrouping(db, binding, now, hasVectors) : [];
      const places = masks(facts, routes, hasVectors);
      const owners = readRanks(db, binding, addresses, places.size > 0);
      const oldOwner =
        previous?.viewer === viewer &&
        previous.counting & frontTime &&
        clocks.front
          ? owners.get(clocks.front)
          : undefined;
      if (oldOwner)
        oldOwner.frontMs = Math.min(groupingGrace, oldOwner.frontMs + elapsed);
      if (
        !routeChanged &&
        previous &&
        previous.clock.judgeProgress === clocks.judgeProgress &&
        previous.counting & judge
      )
        clocks.judgeMs = Math.min(groupingGrace, clocks.judgeMs + elapsed);
      if (
        previous &&
        previous.clock.vectorProgress === clocks.vectorProgress &&
        previous.counting & vector
      )
        clocks.vectorMs = Math.min(groupingGrace, clocks.vectorMs + elapsed);
      clocks.judgeRoute = route;

      // The turn belongs to the conversation, even if several checks can use it.
      const channelRank = new Map<string, ModelRank>();
      let front: ModelRank | undefined;
      let frontMask = 0;
      let frontCohort = 0;
      let nextDue = Infinity;
      const running = new Map<string, number>();
      const asks = new Map<string, Check>();
      const destinations = new Set<string>();
      for (const check of checks) {
        const { row, address, recipe, step, destination } = check;
        if (!destinations.has(destination)) {
          ensure(destination.slice(3));
          destinations.add(destination);
        }
        if (recipe === 'ask-generation' && row.notBefore <= now) {
          asks.set(address, check);
          // Debounce can end even when the destination is still full.
          if (row.runAfter > now) nextDue = Math.min(nextDue, row.runAfter);
        }
        if (row.state === 'running')
          running.set(
            address,
            Math.min(running.get(address) ?? Infinity, step),
          );
      }
      const waitingByOwner = new Map<string, number>();
      if (places.size)
        for (const [address, owner] of owners) {
          const mask = owner.channels.reduce(
            (bits, place) => bits | (places.get(place ?? '') ?? 0),
            0,
          );
          waitingByOwner.set(address, effective(mask, owner.frontMs, clocks));
        }
      for (const check of checks) {
        const { row, address } = check;
        const owner = owners.get(address);
        if (!owner) continue;
        const rank = withRank(check, owner);
        const waiting = waitingByOwner.get(address) ?? 0;
        const ask = asks.get(address);
        const runningStep = running.get(address) ?? Infinity;
        if (waiting) {
          ranks.set(row.id, null);
          if (row.state !== 'running' && rank.step <= (ask ? 1 : runningStep)) {
            if (due(row) <= now) {
              if (!front || compareModelRank(rank, front) < 0) {
                front = rank;
                frontMask = waiting;
                frontCohort = row.lastTriggerSeq;
              }
              for (const place of owner.channels) {
                if (
                  !place ||
                  !effective(places.get(place) ?? 0, owner.frontMs, clocks)
                )
                  continue;
                const old = channelRank.get(place);
                if (!old || compareModelRank(rank, old) < 0)
                  channelRank.set(place, rank);
              }
            } else nextDue = Math.min(nextDue, due(row));
          }
        } else {
          // Attention consumes asks. Details and outcome only owe asks a turn:
          // honor debounce, but don't wait on a due ask's busy *other* connection.
          const askTurn =
            ask &&
            (rank.step === 2 ||
              due(ask.row) > now ||
              ask.destination === check.destination ||
              !destinationReady ||
              destinationReady(ask.destination));
          const held =
            rank.step >= 2 &&
            rank.step <= 4 &&
            (rank.step > runningStep || askTurn);
          ranks.set(row.id, held ? null : rank);
        }
      }
      const inherited = new Map<number, ModelRank>();
      for (const fact of facts) {
        const rank = channelRank.get(fact.place);
        if (
          !rank ||
          fact.id === null ||
          (fact.recipe && !routes.get(fact.recipe)?.ready)
        )
          continue;
        if (
          !effective(
            fact.kind === 'local' ? local : judge,
            owners.get(rank.address)!.frontMs,
            clocks,
          )
        )
          continue;
        const before = inherited.get(fact.id);
        if (!before || compareModelRank(rank, before) < 0)
          inherited.set(fact.id, rank);
      }
      for (const row of candidates) {
        if (!canSend || !row.type.startsWith(grouping)) continue;
        const parent = inherited.get(row.id);
        if (row.type === grouping + 'judge') {
          const choice = routes.get(judgeRecipe(JSON.parse(row.payload)))!;
          if (!choice.ready) continue;
          const connection = choice.connection!;
          if (!destinations.has('ai:' + connection)) {
            ensure(connection);
            destinations.add('ai:' + connection);
          }
          ranks.set(row.id, {
            live: parent?.live ?? -1,
            latest: parent?.latest ?? null,
            address: parent?.address ?? '',
            step: 0,
            destination: 'ai:' + connection,
          });
        } else if (parent) {
          const { address, live, latest } = parent;
          ranks.set(row.id, { address, live, latest, step: 0 });
        }
      }

      if (turn) return { ranks };
      const frontAddress = front?.address ?? null;
      const frontMs = front ? owners.get(front.address)!.frontMs : 0;
      const counting = front
        ? countingClocks(
            front,
            frontMask,
            checks,
            candidates,
            facts,
            routes,
            owners,
            ranks,
            now,
          )
        : 0;
      const changed =
        frontAddress !== clocks.front ||
        frontAddress !== previous?.front ||
        viewer !== clocks.viewer ||
        counting !== (previous?.counting ?? 0) ||
        route !== previous?.clock.judgeRoute ||
        clocks.judgeProgress !== previous?.clock.judgeProgress ||
        clocks.vectorProgress !== previous?.clock.vectorProgress;
      const checkpoint = changed || (!!previous && now - previous.at >= minute);
      return {
        ranks,
        checkpointAt: Math.min(
          nextDue,
          front
            ? Math.min(
                (checkpoint ? now : previous!.at) + minute,
                now +
                  Math.min(
                    counting & frontTime ? groupingGrace - frontMs : Infinity,
                    counting & judge
                      ? groupingGrace - clocks.judgeMs
                      : Infinity,
                    counting & vector
                      ? groupingGrace - clocks.vectorMs
                      : Infinity,
                  ),
              )
            : Infinity,
        ),
        ...(checkpoint && {
          checkpoint: () => {
            database.transaction((tx) => {
              const opens =
                !!previous &&
                ((previous.counting & judge &&
                  previous.clock.judgeMs < groupingGrace &&
                  clocks.judgeMs >= groupingGrace) ||
                  (previous.counting & vector &&
                    previous.clock.vectorMs < groupingGrace &&
                    clocks.vectorMs >= groupingGrace) ||
                  (oldOwner && oldOwner.frontMs >= groupingGrace) ||
                  (previous.front && !frontAddress));
              if (oldOwner)
                tx.db.run(sql`
              UPDATE ai_conversation_order SET front_ms = ${oldOwner.frontMs}
              WHERE viewer = ${viewer} AND address = ${oldOwner.address}
            `);
              if (frontAddress)
                tx.db.run(sql`
              INSERT INTO ai_conversation_order (viewer, address, cohort)
              VALUES (${viewer}, ${frontAddress}, ${frontCohort})
              ON CONFLICT (viewer, address) DO UPDATE SET cohort = excluded.cohort
              WHERE ai_conversation_order.cohort IS NULL
            `);
              tx.db.run(sql`
              UPDATE ai_order_clock SET front = ${frontAddress}, viewer = ${viewer},
                judge_ms = ${clocks.judgeMs}, vector_ms = ${clocks.vectorMs},
                judge_route = ${route} WHERE id = 1
            `);
              if (canSend && opens) runtime?.retries.wakeAll(tx);
            });
            saved = {
              at: now,
              awakeAt,
              front: frontAddress,
              viewer,
              counting,
              clock: clocks,
            };
          },
        }),
      };
    },
  };
  return policy;
}
