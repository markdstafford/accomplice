import { modelExcerpt, projectModelBody } from '@accomplice/markdown';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import {
  blocked,
  continueWith,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import {
  canReadCommittedPlace,
  readSlackSource,
  recordReferenceInput,
  slackModelOpen,
  sourceAccounts,
  sourceEvidence,
  sourceMessages,
  readModelBodies,
  sourcePlaces,
  type RecordIdentity,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import {
  bucket,
  candidateParts,
  explicitObservations,
  isHub,
  resolveSlack,
} from '../candidates/discovery.js';
import {
  activityGap,
  observation,
  pairOf,
  qualifiesSimilarity,
  referenceKey,
  workKey,
} from '../candidates/signals.js';
import { admitSignals, guardCode, trigramCosine } from '../guards/guards.js';
import {
  applyModelCut,
  canJoin,
  componentOf,
  reviseEdge,
  withdrawModelCut,
} from '../identity/grouping.js';
import { messageIdOf, messageRef, metadataScope } from '../identity/proof.js';
import { recordOperation } from '../identity/storage.js';
import {
  buildPairPrompt,
  buildSplitPrompt,
  pairAnswer,
  pairDecision,
  type PairDecision,
  pairPromptVersion,
  splitAnswer,
  splitDecision,
  splitPromptVersion,
  validatePair,
  validateSplit,
} from '../judge/prompt.js';
import { createLink, retireOwnedLink, slackTarget } from '../links/links.js';
import {
  conversationLinkEvidence,
  conversationMaintenance,
  conversationMergeEdges,
  conversationMergeEdgeSupport,
  conversationMembership,
  conversationUnits,
} from '../schema/conversations.js';
import {
  decision,
  groupingAfterOutcome,
  groupingCuts,
  groupingDirtyUnits,
  groupingEffects,
  groupingJudgments,
  groupingParts,
  groupingReviewed,
  groupingSupport,
  groupingUnitVersions,
  groupingWork,
  inputManifest,
  operands,
  type GroupingOperands,
} from '../schema/grouping.js';
import { defaultGrouping, readGroupingTuning } from '../tuning.js';
import type { GroupingTuning } from '../tuning.js';
import { compareSource } from '../units/partition.js';
import type { AuthorLookup } from '../visibility/properties.js';
import {
  capture,
  fingerprint,
  part,
  partRef,
  readable,
  readSide,
  readVectorSide,
  references,
  targetRef,
  unitParts,
  viewerOf,
  type Side,
} from './inputs.js';
import type {
  GroupingJudge,
  GroupingProvenance,
  GroupingVectors,
} from './ports.js';
import { splitWindow } from './split-scan.js';

const seedJob = 'conversations.grouping.seed';
const scopeJob = 'conversations.grouping.scope';
const discoverJob = 'conversations.grouping.discover';
const refreshJob = 'conversations.grouping.refresh';
// Units refreshed in one writer transaction. Each costs a few milliseconds.
const refreshPage = 16;
// Intake keeps pushing the refresh back while it is busy; a sustained import
// still gets one page per maximum wait.
const refreshQuietMs = 250;
const refreshMaxWaitMs = 10_000;
const bucketJob = 'conversations.grouping.reference-removed';
const judgeJob = 'conversations.grouping.judge';
const target = recordReferenceInput.pick({ namespace: true, identifier: true });
const bucketPayload = target.extend({
  after: z
    .strictObject({ id: z.string(), position: z.int().nonnegative() })
    .optional(),
});
const pageSize = 32;
// Window neighbors screened by stored score in one discovery page. Screening
// is a pair of indexed reads; preparing a pair input is about 4 ms.
const scanSize = 256;
const scopePayload = z.strictObject({
  source: z.string(),
  author: z.string().optional(),
  place: z.string().optional(),
  dependency: z.string().optional(),
  dirtyOnly: z.boolean().optional(),
  skipSplit: z.boolean().optional(),
  after: z.string(),
  before: z.number().optional(),
});
type Scope = z.infer<typeof scopePayload>;
const readinessRef = 'grouping:similarity-readiness-recheck';
const readinessKey = scopeJob + ':similarity-readiness';
const readinessBudgetMs = 10;
const readinessPayload = z.strictObject({
  mode: z.literal('similarity-readiness'),
  cursor: z.strictObject({ key: z.string(), latest: z.number() }).optional(),
});
type Readiness = z.infer<typeof readinessPayload>;
const answeredPair = z.strictObject({ answeredQuestion: z.string() });
const pairCursor = (row: Work) =>
  row.cursor &&
  answeredPair.safeParse(JSON.parse(row.cursor)).data?.answeredQuestion;
const materialKey = ({
  materialRef,
  observedVersion,
  accessEpoch,
}: MaterialEvidence) =>
  JSON.stringify([materialRef, observedVersion, accessEpoch]);
const accessRef = (source: string, place?: string) =>
  'grouping-access:' + fingerprint([source, place]);
// A gap in the source gate fences an in-flight result, but doesn't by itself
// change a previously judged prompt or an embedding recipe.
const semanticEvidence = (items: Iterable<MaterialEvidence>) =>
  Array.from(
    items,
    ({ materialRef, observedVersion, accessEpoch, visibilityEpoch }) => [
      materialRef,
      observedVersion,
      accessEpoch,
      visibilityEpoch,
    ],
  );
// Content in this lane is fenced by vector text, not the source display revision.
const vectorEvidence = (items: Iterable<MaterialEvidence>) =>
  semanticEvidence(
    Array.from(items, (edge) =>
      edge.materialRef.startsWith('source-message:')
        ? { ...edge, observedVersion: 0 }
        : edge,
    ),
  );
const discoveryCursor = z.strictObject({
  revision: z.string(),
  after: z.string().nullable(),
});
const pairPolicy = (t: GroupingTuning) => [
  t.referenceWindowMs,
  t.referenceUnitLimit,
  t.similarityWindowMs,
  t.similarityCosine,
  t.recurrenceCount,
  t.recurrenceCosine,
  t.hubTargetCount,
  t.promptSideChars,
];
const idle: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};
const run = {
  priorityClass: 'normal',
  retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 1000 },
  onLeaseExpired: 'reclaim',
  debounceMs: 0,
  maxWaitMs: 0,
} as const;
const heldGrouping = (sourceId: string) => 'grouping-source-held:' + sourceId;
const groupingHold = (db: ReadDatabase) => {
  const source = readSlackSource(db);
  return source?.status === 'connected' &&
    !source.health.accessIssue &&
    !slackModelOpen(db, source.id)
    ? heldGrouping(source.id)
    : undefined;
};
type Work = typeof groupingWork.$inferSelect;
type PairInput = {
  kind: 'prepared';
  viewer: string;
  left: string[];
  right: string[];
  explicit: ReturnType<typeof explicitObservations>;
  raw: Work['raw'];
  admitted: Work['admitted'];
  codes: Work['guards'];
  question: ReturnType<typeof buildPairPrompt>;
  eligible: boolean;
  unresolved: boolean;
  confirmed: boolean;
  materials: MaterialEvidence[];
  metadata: Side['metadata'];
  revision: string;
  recurrence: string[];
  accountKeys: string[];
};
type UnavailablePair = {
  kind: 'unavailable';
  viewer: string;
  inaccessible: boolean;
};
const keyOf = (o: GroupingOperands) =>
  o.kind === 'pair'
    ? workKey('pair', ...o.parts)
    : o.kind === 'split'
      ? workKey('split', o.cut ?? o.conversation)
      : workKey('similarity', o.part);
const partIdForMember = (db: ReadDatabase, unit: string, id: string) =>
  unitParts(db, unit).find((part) => part.members.some((m) => m.id === id))?.id;
const recurrenceRef = (author: string) =>
  'grouping-start-author:' + fingerprint(author);
const distinctSupport = (items: MaterialEvidence[]) => {
  const result = new Map<string, MaterialEvidence>();
  for (const item of items)
    if (!result.has(item.materialRef)) result.set(item.materialRef, item);
  return [...result.values()];
};

export class OutcomeGrouping {
  readonly #recurrence = new Map<
    string,
    Map<string, { recurring: boolean; proof: MaterialEvidence[] }>
  >();
  constructor(
    private database: ApplicationDatabase,
    private jobs: Jobs,
    private properties: Properties,
    private config: ConfigurationStore,
    private authors: AuthorLookup,
    private call: GroupingJudge,
    private now: () => number,
    private topologyChanged: (tx: DatabaseTransaction, ids: string[]) => void,
    private vectors?: GroupingVectors,
  ) {
    jobs.defineJobType({
      ...run,
      type: seedJob,
      priorityClass: 'background',
      payload: z.strictObject({
        after: z.string(),
        before: z.number().optional(),
      }),
      handler: (ctx, input) => {
        ctx.commitIfCurrent(idle, (tx) => {
          if (!tx.db.select().from(conversationMaintenance).get()?.seeded)
            return;
          const units = tx.db
            .select({
              id: conversationUnits.id,
              latest: conversationUnits.endMs,
            })
            .from(conversationUnits)
            .where(
              input.before === undefined
                ? input.after
                  ? gt(conversationUnits.id, input.after)
                  : undefined
                : sql`(${conversationUnits.endMs} < ${input.before} OR
                  (${conversationUnits.endMs} = ${input.before} AND ${conversationUnits.id} > ${input.after}))`,
            )
            .orderBy(
              ...(input.after && input.before === undefined
                ? [asc(conversationUnits.id)]
                : [desc(conversationUnits.endMs), asc(conversationUnits.id)]),
            )
            .limit(pageSize)
            .all();
          this.unitsChanged(
            tx,
            units.map((u) => u.id),
            false,
            true,
            true,
          );
          if (units.length === pageSize)
            return continueWith({
              after: units.at(-1)!.id,
              ...((!input.after || input.before !== undefined) && {
                before: units.at(-1)!.latest,
              }),
            });
          tx.db.run(sql`UPDATE ai_order_clock SET seeded = 1 WHERE id = 1`);
        });
      },
    });
    jobs.defineJobType({
      ...run,
      type: scopeJob,
      priorityClass: 'background',
      payload: z.union([scopePayload, readinessPayload]),
      handler: (ctx, input) => {
        if ('mode' in input) return this.#drainReadiness(ctx, input);
        ctx.commitIfCurrent(idle, (tx) => this.#refreshScope(tx, input));
      },
    });
    jobs.defineJobType({
      ...run,
      type: refreshJob,
      priorityClass: 'background',
      debounceMs: refreshQuietMs,
      maxWaitMs: refreshMaxWaitMs,
      payload: z.strictObject({}),
      handler: (ctx) => {
        const hold = ctx.read(groupingHold);
        if (hold) return blocked(hold);
        ctx.commitIfCurrent(idle, (tx) => {
          const page = tx.db
            .select({ unit: groupingDirtyUnits.unit })
            .from(groupingDirtyUnits)
            .leftJoin(
              conversationUnits,
              eq(groupingDirtyUnits.unit, conversationUnits.id),
            )
            .orderBy(
              desc(conversationUnits.endMs),
              asc(groupingDirtyUnits.unit),
            )
            .limit(refreshPage)
            .all()
            .map(({ unit }) => unit);
          if (!page.length) return;
          tx.db
            .delete(groupingDirtyUnits)
            .where(inArray(groupingDirtyUnits.unit, page))
            .run();
          // Not "live": the units may come from an import, and this job
          // cannot tell. Base priority then matches other background work.
          this.unitsChanged(tx, page, false);
          tx.db.run(sql`
            UPDATE ai_grouping_channels AS c SET covered_frontier = input_frontier
            WHERE (source, place) IN (
              SELECT source_id, place_id FROM conversation_units
              WHERE id IN (SELECT value FROM json_each(${JSON.stringify(page)}))
            ) AND NOT EXISTS (
              SELECT 1 FROM conversation_units u JOIN conversation_grouping_dirty_units d ON d.unit_id = u.id
              WHERE u.source_id = c.source AND u.place_id = c.place
            )`);
          if (page.length === refreshPage) return continueWith({});
        });
      },
    });
    jobs.defineJobType({
      ...run,
      type: discoverJob,
      // Candidate search is catch-up work. After an import it runs for every
      // unit; it must share admission with directory and embedding work.
      priorityClass: 'background',
      debounceMs: 100,
      maxWaitMs: 500,
      payload: z.strictObject({
        id: z.string(),
        after: z.string().optional(),
        review: z.tuple([z.string(), z.string()]).optional(),
      }),
      handler: (ctx, input) => {
        const hold = ctx.read(groupingHold);
        if (hold) return blocked(hold);
        if (input.review)
          return this.#pair(ctx, { kind: 'pair', parts: input.review }, true);
        ctx.commitIfCurrent(idle, (tx) => this.#discover(tx, input.id));
      },
    });
    jobs.defineJobType({
      ...run,
      type: bucketJob,
      priorityClass: 'background',
      payload: bucketPayload,
      handler: (ctx, input) => {
        ctx.commitIfCurrent(idle, (tx) => {
          let count = 0;
          for (const row of bucket(
            tx.db,
            input.namespace,
            input.identifier,
            undefined,
            undefined,
            input.after,
          )) {
            const id = partIdForMember(tx.db, row.unit, row.message.id);
            if (id)
              this.#enqueue(tx, { kind: 'similarity', part: id }, true, true);
            if (++count === pageSize)
              return continueWith({
                ...input,
                after: { id: row.message.id, position: row.ref.position },
              });
          }
        });
      },
    });
    jobs.defineJobType({
      ...run,
      type: judgeJob,
      priorityClass: 'background',
      payload: operands.refine((o) => o.kind !== 'similarity'),
      keyFor: (o) => keyOf(o),
      debounceMs: defaultGrouping.groupingQuietMs,
      maxWaitMs: defaultGrouping.groupingMaxWaitMs,
      timing: (db) => {
        const t = readGroupingTuning(config, db);
        return {
          debounceMs: t.groupingQuietMs,
          maxWaitMs: t.groupingMaxWaitMs,
        };
      },
      handler: async (ctx, input) => {
        const hold = ctx.read(groupingHold);
        if (hold) return blocked(hold);
        if (input.kind === 'pair') return this.#pair(ctx, input);
        if (input.kind === 'split')
          return input.cut
            ? this.#recheck(ctx, input, input.cut)
            : this.#split(ctx, input);
      },
    });
    jobs.registerRecovery((tx) => {
      if (
        !tx.db.get<{ seeded: number }>(
          sql`SELECT seeded FROM ai_order_clock WHERE id = 1`,
        )?.seeded
      )
        this.seed(tx, true);
    });
  }

  seed(tx: DatabaseTransaction, recover = false) {
    if (recover && this.jobs.hasObligation(tx, seedJob + ':all')) return;
    tx.db.run(
      sql`UPDATE ai_order_clock SET seeded = 0 WHERE id = 1 AND seeded = 1`,
    );
    this.jobs.enqueue(tx, {
      type: seedJob,
      key: seedJob + ':all',
      payload: { after: '' },
    });
  }
  #queueScope(tx: DatabaseTransaction, scope: Omit<Scope, 'after'>) {
    this.jobs.enqueue(tx, {
      type: scopeJob,
      key: workKey(
        'scope',
        scope.source,
        scope.author ?? '',
        scope.place ?? '',
        scope.dependency ?? '',
        ...(scope.skipSplit ? ['no-split'] : []),
      ),
      payload: { ...scope, after: '' },
    });
  }
  similarityReady(tx: DatabaseTransaction) {
    const pending = tx.db.get(sql`
      SELECT 1 FROM conversation_grouping_work
      WHERE state = 'pending_vectors' AND kind IN ('similarity', 'pair') LIMIT 1
    `);
    if (!pending && !this.hasDependencies(tx.db, readinessRef)) return;
    this.jobs.enqueue(tx, {
      type: scopeJob,
      key: readinessKey,
      payload: { mode: 'similarity-readiness' },
    });
    if (pending)
      tx.db.run(sql`UPDATE ai_order_clock
        SET vector_ms = 0, vector_progress = vector_progress + 1 WHERE id = 1`);
  }

  #drainReadiness(ctx: JobContext, input: Readiness) {
    // Sort the indexed wait set on the committed read side, not under the
    // writer permit. Missing operands sort last but still get cleaned up.
    const page = ctx.read((db) =>
      db.all<{ key: string; latest: number }>(sql`
      WITH waiting AS (
        SELECT work_key FROM conversation_grouping_work
          WHERE state = 'pending_vectors' AND kind IN ('similarity', 'pair')
        UNION
        SELECT work_key FROM conversation_grouping_support
          WHERE material_ref = ${readinessRef} AND role = 'input'
      ), ranked AS (
        SELECT w.work_key AS key, max(coalesce(a.end_ms, -1), coalesce(b.end_ms, -1)) AS latest
        FROM waiting JOIN conversation_grouping_work w USING (work_key)
        LEFT JOIN conversation_grouping_parts p ON p.id =
          coalesce(json_extract(w.operands, '$.part'), json_extract(w.operands, '$.parts[0]'))
        LEFT JOIN conversation_grouping_parts q ON q.id = json_extract(w.operands, '$.parts[1]')
        LEFT JOIN conversation_units a ON a.id = p.unit_id
        LEFT JOIN conversation_units b ON b.id = q.unit_id
      )
      SELECT key, latest FROM ranked
      ${
        input.cursor
          ? sql`WHERE latest < ${input.cursor.latest} OR
        (latest = ${input.cursor.latest} AND key > ${input.cursor.key})`
          : sql``
      }
      ORDER BY latest DESC, key LIMIT ${pageSize + 1}
    `),
    );
    ctx.commitIfCurrent(idle, (tx) => {
      const started = performance.now();
      let processed = 0;
      for (const { key } of page) {
        if (
          processed === pageSize ||
          (processed > 0 && performance.now() - started >= readinessBudgetMs)
        )
          return continueWith({ ...input, cursor: page[processed - 1]! });
        processed++;
        const work = tx.db
          .select({
            operands: groupingWork.operands,
            state: groupingWork.state,
          })
          .from(groupingWork)
          .where(eq(groupingWork.key, key))
          .get();
        if (!work) continue;
        const o = work.operands;
        if (o.kind === 'similarity' && work.state === 'pending_vectors') {
          this.#queueVectorCheck(tx, o);
        } else if (
          o.kind === 'pair' &&
          (work.state === 'pending_vectors' ||
            this.#awaitingReadiness(tx.db, key))
        ) {
          this.#queueVectorCheck(tx, o);
        }
      }
    });
  }

  #awaitingReadiness(db: ReadDatabase, key: string) {
    return !!db.get(sql`SELECT 1 FROM conversation_grouping_support
      WHERE work_key = ${key} AND role = 'input' AND material_ref = ${readinessRef}`);
  }

  #markReadiness(tx: DatabaseTransaction, key: string, pending: boolean) {
    if (pending)
      tx.db
        .insert(groupingSupport)
        .values({ key, ref: readinessRef, role: 'input' })
        .onConflictDoNothing()
        .run();
    else
      tx.db
        .delete(groupingSupport)
        .where(
          and(
            eq(groupingSupport.key, key),
            eq(groupingSupport.role, 'input'),
            eq(groupingSupport.ref, readinessRef),
          ),
        )
        .run();
  }

  #queueVectorCheck(
    tx: DatabaseTransaction,
    o: Exclude<GroupingOperands, { kind: 'split' }>,
    live = false,
  ) {
    const key = o.kind === 'similarity' ? discoverJob + ':' + o.part : keyOf(o);
    if (this.jobs.hasObligation(tx, key)) {
      if (o.kind === 'pair') this.#reviewParkedPair(tx, key, o.parts);
      return;
    }
    this.jobs.enqueue(tx, {
      type: o.kind === 'similarity' ? discoverJob : judgeJob,
      key,
      payload: o.kind === 'similarity' ? { id: o.part } : o,
      priority: live
        ? this.jobs.tuning.maxBasePriority
        : this.jobs.tuning.minBasePriority,
    });
  }

  #parkedAnswer(db: ReadDatabase, key: string) {
    return !!db.get(sql`SELECT 1 FROM jobs j
      JOIN conversation_grouping_work w ON w.work_key = j.key
      WHERE j.key = ${key} AND j.state = 'blocked' AND w.judgment IS NOT NULL LIMIT 1`);
  }

  #reviewParkedPair(
    tx: DatabaseTransaction,
    key: string,
    parts: [string, string],
  ) {
    if (!this.#parkedAnswer(tx.db, key)) return;
    const review = discoverJob + ':review:' + key;
    if (this.jobs.hasObligation(tx, review)) return;
    // Re-evaluate effects or settle a revert without unblocking a provider.
    // The normal judge carrier keeps its retry floor unless an answer settles it.
    this.jobs.enqueue(tx, {
      type: discoverJob,
      key: review,
      payload: { id: parts[0], review: parts },
    });
  }

  placeMetadataChanged(tx: DatabaseTransaction, place: RecordIdentity) {
    this.#queueScope(tx, {
      source: place.sourceId,
      place: place.identifier,
      skipSplit: true,
    });
  }

  authorsChanged(tx: DatabaseTransaction, refs: readonly RecordIdentity[]) {
    const viewer = viewerOf(tx.db);
    for (const ref of refs) {
      const author = viewer && this.authors(tx.db, ref, viewer);
      if (author) this.#recurrence.delete(author.id);
      this.#queueScope(tx, { source: ref.sourceId, author: ref.identifier });
    }
  }
  #refreshScope(tx: DatabaseTransaction, scope: Scope) {
    if (!viewerOf(tx.db)) return;
    if (scope.dependency) {
      const page = tx.db
        .selectDistinct({ work: groupingWork })
        .from(groupingSupport)
        .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
        .where(
          and(
            eq(groupingSupport.ref, scope.dependency),
            gt(groupingSupport.key, scope.after),
            scope.dirtyOnly ? eq(groupingWork.state, 'dirty') : undefined,
          ),
        )
        .orderBy(groupingSupport.key)
        .limit(pageSize)
        .all();
      for (const { work } of page) {
        if (
          work.kind === 'pair' ||
          (work.kind === 'split' && work.state === 'dirty')
        )
          this.#enqueue(tx, work.operands, false);
      }
      if (page.length === pageSize)
        return continueWith({ ...scope, after: page.at(-1)!.work.key });
      return;
    }
    // Scope pages follow newest affected units, with a stable cursor within
    // the same end time. Old durable cursors drain in their original ID order.
    const legacy = scope.before === undefined && scope.after !== '';
    const page = tx.db.all<{ id: string; latest: number }>(sql`
      SELECT u.id, u.end_ms AS latest FROM conversation_units u
      WHERE u.source_id = ${scope.source}
        AND ${scope.place === undefined ? sql`1` : sql`u.place_id = ${scope.place}`}
        AND ${
          scope.before !== undefined
            ? sql`(u.end_ms < ${scope.before} OR (u.end_ms = ${scope.before} AND u.id > ${scope.after}))`
            : sql`u.id > ${scope.after}`
        }
        AND ${
          scope.author === undefined
            ? sql`1`
            : sql`u.id IN (
          SELECT m.unit_id FROM source_messages s INDEXED BY source_messages_author_time
          JOIN conversation_membership m ON m.message_id = s.id
          WHERE s.source_id = ${scope.source} AND json_extract(s.author,'$.identifier') = ${scope.author}
        )`
        }
      ORDER BY ${legacy ? sql`u.id` : sql`u.end_ms DESC, u.id`} LIMIT ${pageSize}
    `);
    this.unitsChanged(
      tx,
      page.map(({ id }) => id),
      false,
      true,
      true,
      !scope.skipSplit && scope.author === undefined,
    );
    if (page.length === pageSize)
      return continueWith({
        ...scope,
        after: page.at(-1)!.id,
        ...(!legacy && { before: page.at(-1)!.latest }),
      });
  }
  tuningChanged(tx: DatabaseTransaction, key: string) {
    this.seed(tx);
    if (key === 'promptSideChars') this.#wakeDirtyCuts(tx);
  }

  #wakeDirtyCuts(tx: DatabaseTransaction) {
    const cuts = tx.db
      .select()
      .from(groupingWork)
      .where(
        and(eq(groupingWork.kind, 'split'), eq(groupingWork.state, 'dirty')),
      )
      .all();
    for (const row of cuts)
      if (row.operands.kind === 'split' && row.operands.cut)
        this.#enqueue(tx, row.operands);
  }

  rebindInterrupted(tx: DatabaseTransaction, key: string) {
    const row = this.#work(tx.db, key);
    if (
      !row ||
      row.operands.kind === 'similarity' ||
      keyOf(row.operands) !== key
    )
      return;
    // The handler recaptures the current pair/window and proves its generation
    // before AI may consume the saved slot.
    return this.#enqueue(tx, row.operands, false);
  }

  #work(db: ReadDatabase, key: string) {
    return db
      .select()
      .from(groupingWork)
      .where(eq(groupingWork.key, key))
      .get();
  }
  #row(tx: DatabaseTransaction, o: GroupingOperands) {
    const key = keyOf(o);
    tx.db
      .insert(groupingWork)
      .values({
        key,
        kind: o.kind,
        operands: operands.parse(o),
        generation: 0,
        state: 'dirty',
        raw: [],
        admitted: [],
        guards: [],
      })
      .onConflictDoNothing()
      .run();
    return key;
  }
  #enqueue(
    tx: DatabaseTransaction,
    o: GroupingOperands,
    live = true,
    force = false,
  ) {
    const key = this.#row(tx, o);
    const priority = live
      ? this.jobs.tuning.maxBasePriority
      : this.jobs.tuning.minBasePriority;
    if (o.kind === 'similarity') {
      if (force)
        tx.db
          .update(groupingWork)
          .set({ state: 'dirty' })
          .where(eq(groupingWork.key, key))
          .run();
      this.jobs.enqueue(tx, {
        type: discoverJob,
        key: discoverJob + ':' + o.part,
        payload: { id: o.part },
        priority,
      });
    } else {
      if (o.kind === 'pair') {
        // Keep a reverse route even if access is lost before the first capture.
        for (const id of o.parts) {
          const p = tx.db
            .select()
            .from(groupingParts)
            .where(eq(groupingParts.id, id))
            .get();
          const unit =
            p &&
            tx.db
              .select()
              .from(conversationUnits)
              .where(eq(conversationUnits.id, p.unit))
              .get();
          for (const ref of [
            partRef(id),
            ...(unit
              ? [
                  accessRef(unit.sourceId),
                  accessRef(unit.sourceId, unit.placeId),
                ]
              : []),
          ])
            tx.db
              .insert(groupingSupport)
              .values({ key, ref, role: 'input' })
              .onConflictDoNothing()
              .run();
        }
      }
      const job = this.jobs.enqueue(tx, {
        type: judgeJob,
        key,
        payload: o,
        priority,
      });
      if (o.kind === 'pair') this.#reviewParkedPair(tx, key, o.parts);
      return job;
    }
  }

  #depend(
    tx: DatabaseTransaction,
    key: string,
    refs: string[],
    proof: MaterialEvidence[] = [],
    role: 'signal' | 'input' | 'proof' = 'input',
  ) {
    tx.db
      .delete(groupingSupport)
      .where(
        and(
          eq(groupingSupport.key, key),
          eq(groupingSupport.role, role),
          role === 'input'
            ? sql`${groupingSupport.ref} <> ${readinessRef}`
            : undefined,
        ),
      )
      .run();
    const materials = new Map(proof.map((item) => [item.materialRef, item]));
    const accesses =
      role !== 'signal'
        ? [...materials.keys()].flatMap((ref) =>
            this.#materialAccess(tx.db, ref),
          )
        : [];
    for (const ref of new Set([...refs, ...materials.keys(), ...accesses])) {
      const item = materials.get(ref);
      tx.db
        .insert(groupingSupport)
        .values({
          key,
          ref,
          role,
          version: item?.observedVersion ?? null,
          accessEpoch: item?.accessEpoch ?? null,
        })
        .run();
    }
  }

  #materialAccess(db: ReadDatabase, ref: string) {
    const id = messageIdOf(ref);
    if (id) {
      const row = db
        .select({
          source: sourceMessages.sourceId,
          place: sourceMessages.placeId,
        })
        .from(sourceMessages)
        .where(eq(sourceMessages.id, id))
        .get();
      return row
        ? [accessRef(row.source), accessRef(row.source, row.place)]
        : [];
    }
    if (ref.startsWith('source-place:')) {
      const row = db
        .select()
        .from(sourcePlaces)
        .where(eq(sourcePlaces.id, ref.slice(13)))
        .get();
      return row
        ? [accessRef(row.sourceId), accessRef(row.sourceId, row.identifier)]
        : [];
    }
    if (ref.startsWith('source-evidence:')) {
      const row = db
        .select()
        .from(sourceEvidence)
        .where(eq(sourceEvidence.id, ref.slice(16)))
        .get();
      return row
        ? [
            accessRef(row.sourceId),
            ...(row.visibility.place
              ? [
                  accessRef(
                    row.visibility.place.sourceId,
                    row.visibility.place.identifier,
                  ),
                ]
              : []),
          ]
        : [];
    }
    if (ref.startsWith('source-account:')) {
      const row = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.id, ref.slice(15)))
        .get();
      return row ? [accessRef(row.sourceId)] : [];
    }
    return [];
  }

  hasDependencies(db: ReadDatabase, ref: string) {
    return !!db
      .select({ ref: groupingSupport.ref })
      .from(groupingSupport)
      .where(eq(groupingSupport.ref, ref))
      .limit(1)
      .get();
  }

  invalidate(
    tx: DatabaseTransaction,
    ref: string,
    options: { denied?: boolean; withdrawText?: boolean } = {},
  ) {
    if (ref.startsWith('participant-view:'))
      this.#recurrence.delete(ref.slice('participant-view:'.length));
    const rows = tx.db
      .selectDistinct({ work: groupingWork })
      .from(groupingSupport)
      .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
      .where(eq(groupingSupport.ref, ref))
      .all();
    if (options.withdrawText || options.denied) {
      // Historical judgments keep only their identity and content-free manifest after withdrawal.
      tx.db
        .update(groupingJudgments)
        .set({
          decision: null,
          manifest: sql`(SELECT json_group_array(json_remove(value, '$.signals'))
            FROM json_each(${groupingJudgments.manifest}))`,
        })
        .where(
          sql`${groupingJudgments.decision} IS NOT NULL AND EXISTS (
        SELECT 1 FROM json_each(${groupingJudgments.manifest})
        WHERE json_extract(json_each.value, '$.materialRef') = ${ref}
      )`,
        )
        .run();
    }
    for (const { work } of rows) {
      if (work.kind === 'similarity') {
        const operand = work.operands;
        if (operand.kind !== 'similarity') continue;
        const current = tx.db
          .select()
          .from(groupingParts)
          .where(eq(groupingParts.id, operand.part))
          .get();
        if (current) this.unitsChanged(tx, [current.unit], true, false);
      }
      // Edits do not increment the watermark, but they can resolve an
      // already pending boundary or invalidate an applied cut.
      const reconsiderSplit =
        work.operands.kind === 'split' &&
        !options.denied &&
        (work.operands.cut ||
          (work.state === 'dirty' && work.revision !== null));
      if (reconsiderSplit)
        tx.db
          .update(groupingWork)
          .set({ state: 'dirty' })
          .where(eq(groupingWork.key, work.key))
          .run();
      if (
        work.kind !== 'split' ||
        reconsiderSplit ||
        (!options.denied && this.jobs.waitsOnModelInput(tx, work.key))
      ) {
        if (work.kind !== 'similarity' && !options.denied)
          this.jobs.wakeChangedModelInput(tx, work.key);
        this.#enqueue(tx, work.operands);
      }
    }
  }

  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, heldGrouping(sourceId));
    this.#recurrence.clear();
    // A proof captured before the hold may have failed its publication fence.
    // Reconsider only dirty proofs; unchanged parts don't need a source scan.
    const dependency = accessRef(sourceId);
    if (
      tx.db
        .select({ key: groupingSupport.key })
        .from(groupingSupport)
        .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
        .where(
          and(
            eq(groupingSupport.ref, dependency),
            eq(groupingWork.state, 'dirty'),
            eq(groupingWork.kind, 'pair'),
          ),
        )
        .limit(1)
        .get()
    )
      this.#queueScope(tx, { source: sourceId, dependency, dirtyOnly: true });
  }

  accessChanged(
    tx: DatabaseTransaction,
    place: { sourceId: string; identifier?: string },
    visible: boolean,
  ) {
    this.#recurrence.clear();
    if (!visible) {
      // Manifest references without source text are retained for lineage; only derived text is scrubbed.
      tx.db
        .update(groupingJudgments)
        .set({
          decision: null,
          manifest: sql`(SELECT json_group_array(json_remove(value, '$.signals'))
            FROM json_each(${groupingJudgments.manifest}))`,
        })
        .where(
          sql`${groupingJudgments.decision} IS NOT NULL AND EXISTS (
        SELECT 1 FROM json_each(${groupingJudgments.manifest})
        JOIN ${sourceMessages} ON 'source-message:' || ${sourceMessages.id} = json_extract(json_each.value, '$.materialRef')
        WHERE ${sourceMessages.sourceId} = ${place.sourceId}
        ${place.identifier === undefined ? sql`` : sql`AND ${sourceMessages.placeId} = ${place.identifier}`}
      )`,
        )
        .run();
    }
    const scope = {
      source: place.sourceId,
      ...(place.identifier !== undefined && { place: place.identifier }),
    };
    if (visible) {
      this.#queueScope(tx, scope);
      if (place.identifier === undefined && !groupingHold(tx.db))
        this.jobs.unblock(tx, heldGrouping(place.sourceId));
    }
    if (visible || viewerOf(tx.db)) {
      this.#queueScope(tx, {
        ...scope,
        dependency: accessRef(place.sourceId, place.identifier),
        dirtyOnly:
          place.identifier === undefined &&
          readSlackSource(tx.db)?.id === place.sourceId,
      });
    }
  }

  placementsChanged(tx: DatabaseTransaction, ids: string[]) {
    const units = tx.db
      .selectDistinct({ id: conversationMembership.unitId })
      .from(conversationMembership)
      .where(inArray(conversationMembership.messageId, ids))
      .all();
    this.unitsChanged(
      tx,
      units.map(({ id }) => id),
    );
  }

  sourceMessageChanged(
    tx: DatabaseTransaction,
    id: string,
    removed: readonly z.infer<typeof target>[] = [],
    previousAuthor?: RecordIdentity,
    knownPartId?: string,
  ) {
    if (knownPartId !== undefined) {
      this.#wakePart(tx, knownPartId, true);
    } else {
      const member = tx.db
        .select()
        .from(conversationMembership)
        .where(eq(conversationMembership.messageId, id))
        .get();
      if (member)
        this.#wakePart(
          tx,
          partIdForMember(tx.db, member.unitId, id) ?? '',
          true,
        );
    }
    const row = tx.db
      .select()
      .from(sourceMessages)
      .where(eq(sourceMessages.id, id))
      .get();
    this.invalidate(tx, messageRef(id), {
      denied: row?.sourceVersion.kind === 'inferred-deleted',
      withdrawText: row?.deleted === true,
    });
    const viewer = viewerOf(tx.db);
    if (
      viewer &&
      tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, id))
        .get()
    ) {
      const authors = new Set(
        [row?.author, previousAuthor].flatMap((author) => {
          const visible = author && this.authors(tx.db, author, viewer);
          return visible ? [visible.id] : [];
        }),
      );
      for (const author of authors) this.#wakeRecurrence(tx, author);
    }
    for (const ref of references(tx.db, [id]))
      this.invalidate(tx, targetRef(referenceKey(ref)));
    // A pair may never have been admitted when this bucket was over the cap.
    // Reverse proof alone cannot find such pairs when a citation disappears.
    for (const ref of removed) {
      this.invalidate(tx, targetRef(referenceKey(ref)));
      if (ref.namespace !== 'slack')
        this.jobs.enqueue(tx, {
          type: bucketJob,
          key: workKey('reference-removed', referenceKey(ref)),
          payload: ref,
        });
    }
  }

  /**
   * Called from source transactions. Reading a unit to version its embedding
   * input and find its candidates costs milliseconds on the single writer, so
   * an import must not do it per message: record the unit and let the refresh
   * job do the work when intake goes quiet.
   */
  unitsDirty(tx: DatabaseTransaction, ids: readonly string[]) {
    if (!ids.length) return;
    tx.db
      .insert(groupingDirtyUnits)
      .values([...new Set(ids)].map((unit) => ({ unit })))
      .onConflictDoNothing()
      .run();
    tx.db.run(sql`
      INSERT INTO ai_grouping_channels (source, place, input_frontier)
      SELECT DISTINCT source_id, place_id, 1 FROM conversation_units
      WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
      ON CONFLICT (source, place) DO UPDATE SET input_frontier = input_frontier + 1
    `);
    this.jobs.enqueue(tx, {
      type: refreshJob,
      key: refreshJob + ':units',
      payload: {},
    });
  }

  unitsChanged(
    tx: DatabaseTransaction,
    ids: readonly string[],
    live = true,
    discover = true,
    scoped = false,
    considerSplit = true,
  ) {
    const affectedStarts = new Set<string>();
    const viewer = viewerOf(tx.db);
    if (!viewer && groupingHold(tx.db)) {
      this.unitsDirty(tx, ids);
      return;
    }
    for (const id of new Set(ids)) {
      const current = unitParts(tx.db, id);
      const prior = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.unit, id))
        .all();
      const kept = new Set(current.map((p) => p.id));
      for (const existing of prior) {
        if (kept.has(existing.id)) continue;
        affectedStarts.add(existing.anchor);
        tx.db
          .delete(groupingParts)
          .where(eq(groupingParts.id, existing.id))
          .run();
        this.#embeddingRevision(tx, existing.id, 'remove', '');
        this.#enqueue(tx, { kind: 'similarity', part: existing.id }, live);
        this.#wakePart(tx, existing.id, live);
      }
      const conversations = new Set<string>();
      for (const { members, ...entry } of current) {
        if (!prior.some((p) => p.id === entry.id))
          affectedStarts.add(entry.anchor);
        tx.db
          .insert(groupingParts)
          .values(entry)
          .onConflictDoUpdate({ target: groupingParts.id, set: entry })
          .run();
        const side = viewer && readVectorSide(tx.db, members, viewer);
        if (side)
          this.#embeddingRevision(
            tx,
            entry.id,
            'upsert',
            'unit:v2:' +
              fingerprint([
                side.text,
                side.coverage,
                vectorEvidence(side.evidence.values()),
              ]),
          );
        else if (viewer) this.#embeddingRevision(tx, entry.id, 'remove', '');
        if (discover) {
          this.#enqueue(tx, { kind: 'similarity', part: entry.id }, live);
          if (!scoped) this.#wakePart(tx, entry.id, live);
        }
        const conversation = componentOf(tx.db, entry.anchor);
        if (conversation) conversations.add(conversation);
      }
      for (const conversation of conversations)
        if (discover && considerSplit)
          this.#considerSplit(tx, conversation, live);
    }
    if (viewer)
      for (const anchor of affectedStarts) {
        const m = tx.db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, anchor))
          .get();
        const author = m?.author && this.authors(tx.db, m.author, viewer);
        if (author) this.#wakeRecurrence(tx, author.id);
      }
  }

  #wakeRecurrence(tx: DatabaseTransaction, author: string) {
    this.#recurrence.delete(author);
    this.invalidate(tx, recurrenceRef(author));
  }

  #wakePart(
    tx: DatabaseTransaction,
    id: string,
    live: boolean,
    vectorOnly = false,
  ) {
    const rows = tx.db
      .selectDistinct({ work: groupingWork })
      .from(groupingSupport)
      .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
      .where(eq(groupingSupport.ref, partRef(id)))
      .all();
    for (const { work } of rows)
      if (work.operands.kind === 'pair') {
        if (vectorOnly) this.#queueVectorCheck(tx, work.operands, live);
        else this.#enqueue(tx, work.operands, live);
      }
  }

  vectorChanged(tx: DatabaseTransaction, id: string) {
    tx.db.run(sql`
      UPDATE ai_order_clock SET vector_ms = 0, vector_progress = vector_progress + 1
      WHERE id = 1 AND EXISTS (
        SELECT 1 FROM conversation_grouping_work w
        WHERE w.state = 'pending_vectors' AND (
          w.work_key = ${keyOf({ kind: 'similarity', part: id })}
          OR w.kind = 'pair' AND (
            json_extract(w.operands, '$.parts[0]') = ${id}
            OR json_extract(w.operands, '$.parts[1]') = ${id}
          )
        )
      )`);
    this.#enqueue(tx, { kind: 'similarity', part: id });
    this.#wakePart(tx, id, true, true);
  }

  #embeddingRevision(
    tx: DatabaseTransaction,
    id: string,
    action: 'upsert' | 'remove',
    revision: string,
  ) {
    if (!this.vectors) return;
    const previous = this.#embeddingVersion(tx.db, id, Number.MAX_SAFE_INTEGER);
    if (
      previous?.revision === revision &&
      previous.removed === (action === 'remove')
    )
      return;
    const position = this.vectors.changed(tx, id, action);
    tx.db
      .insert(groupingUnitVersions)
      .values({ id, position, removed: action === 'remove', revision })
      .run();
  }
  #embeddingVersion(db: ReadDatabase, id: string, position: number) {
    return db
      .select()
      .from(groupingUnitVersions)
      .where(
        and(
          eq(groupingUnitVersions.id, id),
          lte(groupingUnitVersions.position, position),
        ),
      )
      .orderBy(desc(groupingUnitVersions.position))
      .limit(1)
      .get();
  }
  embeddingVersionAt(db: ReadDatabase, id: string, position: number) {
    const version = this.#embeddingVersion(db, id, position);
    return version && !version.removed ? version.position : null;
  }
  embeddingPage(
    db: ReadDatabase,
    position: number,
    cursor: string | null,
    limit: number,
  ) {
    const page = db.all<{ id: string; version: number }>(sql`
      SELECT v.id, v.position AS version FROM conversation_grouping_unit_versions v
      WHERE v.id > ${cursor ?? ''} AND v.position <= ${position} AND NOT v.removed
        AND NOT EXISTS (SELECT 1 FROM conversation_grouping_unit_versions n
          WHERE n.id = v.id AND n.position > v.position AND n.position <= ${position})
      ORDER BY v.id LIMIT ${limit + 1}
    `);
    const inputs = page.slice(0, limit);
    return { inputs, next: page.length > limit ? inputs.at(-1)!.id : null };
  }
  embeddingInput(db: ReadDatabase, id: string) {
    const p = part(db, id);
    if (!p) return { status: 'removed' as const };
    const version = this.embeddingVersionAt(db, id, Number.MAX_SAFE_INTEGER);
    const viewer = viewerOf(db);
    const input = viewer && readVectorSide(db, p.members, viewer);
    const saved =
      version === null ? undefined : this.#embeddingVersion(db, id, version);
    if (
      !input ||
      version === null ||
      'unit:v2:' +
        fingerprint([
          input.text,
          input.coverage,
          vectorEvidence(input.evidence.values()),
        ]) !==
        saved?.revision
    )
      return { status: 'denied' as const };
    return {
      status: 'permitted' as const,
      version,
      side: input.side,
      support: [...input.evidence.values()],
    };
  }

  #discover(tx: DatabaseTransaction, id: string) {
    const o = { kind: 'similarity', part: id } as const;
    const key = this.#row(tx, o);
    const viewer = viewerOf(tx.db);
    if (!viewer) return;
    const p = part(tx.db, id);
    const side = p && readSide(tx.db, p.members, viewer, this.authors);
    if (!side) {
      if (!p) {
        this.#retire(tx, key, viewer);
        // Each older history page replaces the part. Keep none of its message
        // rows, or a long conversation stores one full copy per page. A part
        // that comes back is captured again.
        for (const role of ['input', 'proof'] as const)
          this.#depend(tx, key, [], [], role);
        tx.db
          .update(groupingWork)
          .set({ state: 'none', revision: null, cursor: null })
          .where(eq(groupingWork.key, key))
          .run();
      }
      return;
    }
    const tuning = readGroupingTuning(this.config, tx.db);
    const refs = side.references.map((r) => targetRef(referenceKey(r)));
    const vector = this.vectors?.compare(tx.db, id, id);
    const targets = side.references
      .filter((r) => r.namespace === 'slack')
      .flatMap((citation) => {
        const target = resolveSlack(tx.db, citation.identifier);
        const version = target && capture(tx.db, messageRef(target.id));
        return target && version && readable(tx.db, target, viewer)
          ? [[citation, target, version] as const]
          : [];
      });
    const revision = fingerprint([
      side.prompt,
      semanticEvidence(side.evidence.values()),
      tuning.hubTargetCount,
      targets.map(([citation, target, version]) => [
        citation.messageId,
        target.id,
        semanticEvidence([version]),
      ]),
    ]);
    const work = this.#work(tx.db, key);
    const force = work?.state === 'dirty';
    const state = vector?.status === 'pending' ? 'pending_vectors' : 'none';
    if (work?.revision !== revision) {
      if (this.#hidden(tx.db, key, viewer)) return;
      this.#retire(tx, key, viewer, 'link');
      if (isHub(side, tuning)) {
        const qualifying = [
          ...new Map(side.references.map((r) => [referenceKey(r), r])).values(),
        ]
          .slice(0, tuning.hubTargetCount)
          .map((r) => side.evidence.get(messageRef(r.messageId))!);
        const seen = new Set<string>();
        const retained: MaterialEvidence[] = [];
        for (const [citation, target, cited] of targets) {
          if (p.members.some((m) => m.id === target.id)) continue;
          const pair = JSON.stringify([citation.messageId, target.id]);
          if (seen.has(pair)) continue;
          seen.add(pair);
          const support = distinctSupport([
            ...qualifying,
            side.evidence.get(messageRef(citation.messageId))!,
            cited,
          ]);
          this.#effect(
            tx,
            key,
            'link',
            createLink(
              tx,
              this.properties,
              {
                kind: 'mentioned_in',
                from: citation.messageId,
                to: target.id,
                bundles: [support],
              },
              viewer,
              this.now(),
              { disclose: [citation.messageId, target.id] },
            ),
          );
          retained.push(...support);
          refs.push(messageRef(target.id));
        }
        this.#depend(tx, key, [], distinctSupport(retained), 'proof');
      } else {
        this.#depend(tx, key, [], [], 'proof');
      }
      this.#depend(tx, key, refs, [...side.evidence.values()]);
    }
    // Changes on the other side (including newly inserted neighbors) schedule
    // themselves. Only bucket reconsideration can reveal new pairs without a
    // revision change on either operand.
    const scanRevision = fingerprint([revision, pairPolicy(tuning), vector]);
    const cursor = discoveryCursor.safeParse(
      work?.cursor ? JSON.parse(work.cursor) : null,
    );
    if (
      !force &&
      cursor.success &&
      cursor.data.revision === scanRevision &&
      cursor.data.after === null
    )
      return;
    const after =
      !force && cursor.success && cursor.data.revision === scanRevision
        ? (cursor.data.after ?? '')
        : '';
    if (
      work?.revision !== revision ||
      (cursor.success && cursor.data.revision !== scanRevision)
    )
      this.#wakePart(tx, id, false, work?.revision === revision);
    const similarity = vector?.status === 'ready';
    const page = candidateParts(
      tx.db,
      side,
      tuning,
      viewer,
      id,
      after,
      scanSize + 1,
      similarity,
    );
    const slice = page.ids.slice(0, scanSize);
    const near = similarity
      ? this.vectors?.near?.(
          tx.db,
          id,
          slice.filter((other) => !page.explicit.has(other)),
          tuning.similarityCosine,
        )
      : undefined;
    let prepared = 0;
    let last: string | null = null;
    let cut = false;
    for (const other of slice) {
      const pair = { kind: 'pair' as const, parts: pairOf(id, other) };
      const key = keyOf(pair);
      const exists = this.#work(tx.db, key);
      // A waiting pair will capture the latest evidence on admission. In
      // particular, an unevaluated parked pair is not new scan work.
      if (exists && this.jobs.hasObligation(tx, key)) {
        last = other;
        continue;
      }
      // A window neighbor below the threshold, with no work yet, has no
      // signal to admit.
      if (!exists && near && !page.explicit.has(other) && !near.has(other)) {
        last = other;
        continue;
      }
      if (prepared === pageSize) {
        cut = true;
        break;
      }
      prepared++;
      last = other;
      const input = this.#pairInput(tx.db, pair.parts);
      if (!input || input.kind !== 'prepared') continue;
      if (
        exists ? this.#pairChanged(tx.db, exists, input) : input.raw.length > 0
      ) {
        if (exists && exists.revision === input.revision)
          this.#queueVectorCheck(tx, pair, true);
        else this.#enqueue(tx, pair);
      }
    }
    const next = cut || page.ids.length > scanSize ? last : null;
    tx.db
      .update(groupingWork)
      .set({
        revision,
        state,
        cursor: JSON.stringify({ revision: scanRevision, after: next }),
      })
      .where(eq(groupingWork.key, key))
      .run();
    if (next) return continueWith({ id });
  }

  #recurs(
    db: ReadDatabase,
    side: Side,
    viewer: string,
    tuning: GroupingTuning,
  ) {
    const m = side.rows[0]!;
    const start = side.perMessage.get(m.id);
    const proof: MaterialEvidence[] = [];
    if (!start) return { recurring: false, proof };

    // The authorized participant view supplies its native accounts. Drive the
    // SQL from those accounts' indexed starts, not from every unit's anchor.
    const refs =
      start.accounts ??
      start.material.flatMap((ref) =>
        ref.startsWith('source-account:') ? [ref.slice(15)] : [],
      );
    const accounts = refs.length
      ? db
          .select({
            sourceId: sourceAccounts.sourceId,
            identifier: sourceAccounts.identifier,
          })
          .from(sourceAccounts)
          .where(inArray(sourceAccounts.id, refs))
          .all()
      : m.author
        ? [m.author]
        : [];
    const markdown = !m.originalMissing
      ? readModelBodies(db, [m.id]).get(m.id)
      : undefined;
    const plain =
      markdown === undefined ? '' : projectModelBody(markdown).plain;
    if (!plain) return { recurring: false, proof };
    const key = fingerprint([
      viewer,
      m.id,
      plain,
      start.material.map((ref) => {
        const proof = capture(db, ref);
        return [ref, proof?.accessEpoch, proof?.visibilityEpoch];
      }),
      tuning.recurrenceCount,
      tuning.recurrenceCosine,
    ]);
    const actorMemo =
      this.#recurrence.get(start.id) ??
      new Map<string, { recurring: boolean; proof: MaterialEvidence[] }>();
    const cached = actorMemo.get(key);
    if (cached) {
      const proof = cached.proof.map((edge) => {
        const current = capture(db, edge.materialRef);
        return current &&
          materialKey(current) === materialKey(edge) &&
          current.visibilityEpoch === edge.visibilityEpoch
          ? current
          : undefined;
      });
      if (proof.every((edge) => edge !== undefined))
        return { recurring: cached.recurring, proof };
    }

    const matched = new Set<string>();
    const include = (id: string, text: string) => {
      if (
        matched.has(id) ||
        !text ||
        trigramCosine(plain, text) < tuning.recurrenceCosine
      )
        return;
      const item = capture(db, messageRef(id));
      if (!item) return;
      matched.add(id);
      proof.push(item);
    };
    include(m.id, plain);
    for (const account of accounts) {
      let after: { time: number; id: string } = { time: -1, id: '' };
      while (matched.size < tuning.recurrenceCount) {
        const rows = db.all<{
          time: number;
          id: string;
          sourceId: string;
          placeId: string;
        }>(sql`
          SELECT s.id, s.source_time_ms AS time, s.source_id AS sourceId, s.place_id AS placeId
          FROM source_messages s INDEXED BY source_messages_author_time
          WHERE s.source_id = ${account.sourceId} AND json_extract(s.author,'$.identifier') = ${account.identifier}
            AND (s.source_time_ms, s.id) > (${after.time}, ${after.id}) AND NOT s.deleted AND NOT s.original_missing
            AND EXISTS (SELECT 1 FROM conversation_grouping_parts p WHERE p.anchor_id = s.id)
          ORDER BY s.source_time_ms, s.id LIMIT ${pageSize}`);
        const admitted = rows.filter((candidate) =>
          canReadCommittedPlace(
            db,
            { sourceId: candidate.sourceId, identifier: candidate.placeId },
            viewer,
          ),
        );
        const bodies = readModelBodies(
          db,
          admitted.map(({ id }) => id),
        );
        for (const { id } of admitted) {
          const body = bodies.get(id);
          if (body !== undefined) include(id, projectModelBody(body).plain);
          if (matched.size >= tuning.recurrenceCount) break;
        }
        if (rows.length < pageSize) break;
        after = rows.at(-1)!;
      }
      if (matched.size >= tuning.recurrenceCount) break;
    }
    // The author's identity and kind evidence are already in this side's read
    // set. The cache stores only the additional matching messages.
    const result = { recurring: matched.size >= tuning.recurrenceCount, proof };
    if (actorMemo.size >= pageSize)
      actorMemo.delete(actorMemo.keys().next().value!);
    actorMemo.set(key, result);
    if (!this.#recurrence.has(start.id) && this.#recurrence.size >= 128)
      this.#recurrence.delete(this.#recurrence.keys().next().value!);
    this.#recurrence.set(start.id, actorMemo);
    return result;
  }

  #pairInput(
    db: ReadDatabase,
    ids: [string, string],
    // Only publication of an already-sent question may use this admission.
    confirmedSimilarity?: Work['admitted'][number],
  ): PairInput | UnavailablePair | undefined {
    const viewer = viewerOf(db);
    const tuning = readGroupingTuning(this.config, db);
    if (!viewer) return;
    const a = part(db, ids[0]),
      b = part(db, ids[1]);
    const l = a && readSide(db, a.members, viewer, this.authors);
    const r = b && readSide(db, b.members, viewer, this.authors);
    if (!a || !b || !l || !r)
      return {
        kind: 'unavailable',
        viewer,
        inaccessible:
          (!!a &&
            !l &&
            a.members.some(
              (m) => !m.deleted || m.sourceVersion.kind === 'inferred-deleted',
            )) ||
          (!!b &&
            !r &&
            b.members.some(
              (m) => !m.deleted || m.sourceVersion.kind === 'inferred-deleted',
            )),
      } as const;
    const explicit = explicitObservations(db, l, r, tuning, viewer);
    const gap = activityGap(l.prompt, r.prompt);
    const shared = [...l.people].some(
      ([id, kind]) => kind === 'person' && r.people.get(id) === 'person',
    );
    let vector =
      shared && gap <= tuning.similarityWindowMs
        ? this.vectors?.compare(db, a.id, b.id)
        : undefined;
    const vectorSupport =
      vector?.status === 'ready'
        ? vector.support.map((item) => {
            const current = capture(db, item.materialRef);
            return current &&
              current.observedVersion === item.observedVersion &&
              current.accessEpoch === item.accessEpoch &&
              (item.visibilityEpoch === undefined ||
                current.visibilityEpoch === item.visibilityEpoch)
              ? current
              : undefined;
          })
        : [];
    if (vectorSupport.some((item) => item === undefined))
      vector = { status: 'pending' };
    const pending = vector?.status === 'pending';
    const raw = [...explicit.raw];
    if (
      vector?.status === 'ready' &&
      qualifiesSimilarity(vector.score, gap, shared, tuning)
    )
      raw.push({
        code: 'similarity',
        left: l.rows[0]!.id,
        right: r.rows[0]!.id,
        score: vector.score,
        space: vector.space,
        versions: vector.versions,
      });
    const independent = admitSignals(explicit.raw, {}, {}).admitted;
    const confirming =
      pending &&
      confirmedSimilarity &&
      qualifiesSimilarity(
        confirmedSimilarity.score ?? -Infinity,
        gap,
        shared,
        tuning,
      )
        ? confirmedSimilarity
        : undefined;
    const similarityOnly =
      !independent.length &&
      (confirming || raw.some((s) => s.code === 'similarity'));
    const start = (side: Side) => {
      const kind = side.perMessage.get(side.rows[0]!.id)?.kind;
      return {
        ...(kind && { kind }),
        ...(similarityOnly
          ? this.#recurs(db, side, viewer, tuning)
          : { proof: [] }),
      };
    };
    const leftStart = start(l),
      rightStart = start(r);
    const { admitted, codes } = admitSignals(raw, leftStart, rightStart);
    const recurrence = similarityOnly
      ? [l, r].flatMap((side) => {
          const author = side.perMessage.get(side.rows[0]!.id);
          return author ? [recurrenceRef(author.id)] : [];
        })
      : [];
    const left = l.rows.map((m) => m.id),
      right = r.rows.map((m) => m.id);
    const fence = !canJoin(db, left, right);
    if (fence) codes.push('cut');
    // The pair header reflects the messages' source times, not edit clocks.
    // Admission still uses activity spans, including edits.
    const promptSide = (side: Side) => ({
      ...side.prompt,
      end: side.rows.reduce(
        (end, m) => Math.max(end, m.sourceTime),
        side.prompt.start,
      ),
    });
    const question = buildPairPrompt(
      promptSide(l),
      promptSide(r),
      independent,
      tuning.promptSideChars,
    );
    if (!question) codes.push('witness_budget');
    const eligible = !!question && !fence && admitted.length > 0;
    const unresolved = pending && !fence && !!question;
    const confirmed =
      unresolved &&
      !!confirming &&
      admitSignals(
        [...explicit.raw, confirming],
        leftStart,
        rightStart,
      ).admitted.some((s) => s.code === 'similarity');
    const nonVector = distinctSupport([
      ...l.evidence.values(),
      ...r.evidence.values(),
      ...[...explicit.witnesses].flatMap(
        (id) => capture(db, messageRef(id)) ?? [],
      ),
    ]);
    const materials = distinctSupport([
      ...nonVector,
      ...(leftStart.proof ?? []),
      ...(rightStart.proof ?? []),
      ...(vector?.status === 'ready' &&
      admitted.some((s) => s.code === 'similarity')
        ? vectorSupport.flatMap((item) => item ?? [])
        : []),
    ]);
    const metadata = new Map([...l.metadata, ...r.metadata]);
    const facts = (signals: Work['raw']) =>
      signals.map(({ code, left, right, marker }) => [
        code,
        left,
        right,
        marker,
      ]);
    const revision = fingerprint([
      pairPromptVersion,
      viewer,
      question?.input,
      question && [[...question.left], [...question.right]],
      [a.members, b.members].map((members) =>
        members.map((m) => [m.id, m.author, m.deleted, m.originalMissing]),
      ),
      [l, r].map((side) =>
        side.rows.map((m) => [
          m.id,
          side.bodies.get(m.id),
          side.perMessage.get(m.id)?.id,
          side.perMessage.get(m.id)?.kind,
          side.perMessage.get(m.id)?.accounts,
        ]),
      ),
      l.missing,
      r.missing,
      facts(explicit.raw),
      facts(independent),
      nonVector.map(({ materialRef, accessEpoch, visibilityEpoch }) => [
        materialRef,
        accessEpoch,
        visibilityEpoch,
      ]),
    ]);
    return {
      kind: 'prepared' as const,
      viewer,
      left,
      right,
      explicit,
      raw,
      admitted,
      codes,
      question,
      eligible,
      unresolved,
      confirmed,
      materials,
      metadata,
      revision,
      recurrence,
      accountKeys: [l, r].flatMap((s) =>
        [...s.perMessage.values()].flatMap((who) =>
          (who?.accounts ?? []).map((id) => 'source-account:' + id),
        ),
      ),
    };
  }

  #pairChanged(db: ReadDatabase, work: Work, input: PairInput) {
    if (
      work.revision !== input.revision ||
      fingerprint([work.raw, work.admitted, work.guards]) !==
        fingerprint([input.raw, input.admitted, input.codes]) ||
      input.unresolved !==
        (work.state === 'pending_vectors' ||
          this.#awaitingReadiness(db, work.key))
    )
      return true;
    const previous = db
      .select()
      .from(groupingSupport)
      .where(
        and(
          eq(groupingSupport.key, work.key),
          eq(groupingSupport.role, 'input'),
          sql`${groupingSupport.version} IS NOT NULL`,
        ),
      )
      .all();
    return (
      fingerprint(
        previous
          .map((s) => JSON.stringify([s.ref, s.version, s.accessEpoch]))
          .sort(),
      ) !== fingerprint(input.materials.map(materialKey).sort())
    );
  }

  #materialsCurrent(db: ReadDatabase, materials: MaterialEvidence[]) {
    return materials.every((item) => {
      const current = capture(db, item.materialRef);
      return (
        current &&
        materialKey(current) === materialKey(item) &&
        current.visibilityEpoch === item.visibilityEpoch &&
        current.sourceGateGeneration === item.sourceGateGeneration
      );
    });
  }

  #pairDependencies(
    tx: DatabaseTransaction,
    key: string,
    parts: [string, string],
    input: PairInput,
  ) {
    this.#depend(
      tx,
      key,
      [
        ...parts.map(partRef),
        ...input.recurrence,
        ...input.accountKeys,
        ...[...input.explicit.markers].map(targetRef),
      ],
      input.materials,
    );
    const ground = new Set(
      [
        ...input.explicit.witnesses,
        ...input.raw.flatMap(({ left, right }) => [left, right]),
      ].map(messageRef),
    );
    this.#depend(
      tx,
      key,
      [],
      input.materials.filter(({ materialRef }) => ground.has(materialRef)),
      'signal',
    );
  }

  #persistPair(
    tx: DatabaseTransaction,
    work: Work,
    parts: [string, string],
    input: PairInput,
    state: Work['state'],
    accepted?: string,
  ) {
    this.#pairDependencies(tx, work.key, parts, input);
    this.#markReadiness(
      tx,
      work.key,
      input.unresolved && !!(accepted || work.judgment),
    );
    tx.db
      .update(groupingWork)
      .set({
        generation: work.generation + 1,
        state,
        revision: input.revision,
        raw: z.array(observation).parse(input.raw),
        admitted: z.array(observation).parse(input.admitted),
        guards: z.array(guardCode).parse(input.codes),
        ...(accepted && {
          judgment: accepted,
          cursor: JSON.stringify({ answeredQuestion: input.revision }),
        }),
      })
      .where(eq(groupingWork.key, work.key))
      .run();
  }

  #savedPair(db: ReadDatabase, work: Work, input: PairInput) {
    const prompt = input.question;
    if (!work.judgment || !prompt || pairCursor(work) !== input.revision)
      return;
    const row = db
      .select()
      .from(groupingJudgments)
      .where(eq(groupingJudgments.id, work.judgment))
      .get();
    if (
      row?.key !== work.key ||
      row.kind !== 'pair' ||
      row.prompt !== pairPromptVersion
    )
      return;
    const saved = pairDecision.safeParse(row.decision);
    if (saved.success && validatePair(saved.data, prompt.left, prompt.right))
      return { judgment: row.id, answer: saved.data };
  }

  // Compare the actual owned proof, not the historical manifest (which is
  // immutable even when an answer is reused with different support).
  #pairEffectCurrent(
    db: ReadDatabase,
    key: string,
    input: PairInput,
    answer: PairDecision,
  ) {
    const effects = this.#owned(db, key);
    if (answer.relation === 'neither') return !effects.length;
    const effect = effects[0];
    if (effects.length !== 1 || !effect) return false;
    const same = answer.relation === 'same' && answer.confidence === 'high';
    let proof: MaterialEvidence[];
    if (same && effect.kind === 'edge') {
      const edge = db
        .select()
        .from(conversationMergeEdges)
        .where(eq(conversationMergeEdges.id, effect.id))
        .get();
      if (!edge || edge.closed !== null) return false;
      proof = db
        .select({ evidence: conversationMergeEdgeSupport.evidence })
        .from(conversationMergeEdgeSupport)
        .where(eq(conversationMergeEdgeSupport.edgeId, effect.id))
        .all()
        .map(({ evidence }) => evidence);
    } else if (!same && effect.kind === 'link') {
      const [id, bundle] = JSON.parse(effect.id) as [string, number];
      proof = db
        .select({ evidence: conversationLinkEvidence.evidence })
        .from(conversationLinkEvidence)
        .where(
          and(
            eq(conversationLinkEvidence.linkId, id),
            eq(conversationLinkEvidence.bundle, bundle),
          ),
        )
        .all()
        .map(({ evidence }) => evidence);
    } else return false;
    const current = new Set(proof.map(materialKey));
    return (
      input.materials.every((item) => current.has(materialKey(item))) &&
      (input.unresolved
        ? proof.every((item) => {
            const now = capture(db, item.materialRef);
            return now && materialKey(now) === materialKey(item);
          })
        : current.size === input.materials.length)
    );
  }

  async #pair(
    ctx: JobContext,
    o: Extract<GroupingOperands, { kind: 'pair' }>,
    review = false,
  ) {
    const key = keyOf(o);
    if (review && !ctx.read((db) => this.#parkedAnswer(db, key))) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const { snapshot, work } = ctx.read((db) => ({
      snapshot: this.#pairInput(db, o.parts),
      work: this.#work(db, key),
    }));
    if (!snapshot || !work) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const hasHidden = (db: ReadDatabase) =>
      this.#hidden(db, key, snapshot.viewer);
    if (ctx.read(hasHidden)) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    if (snapshot.kind !== 'prepared') {
      ctx.commitIfCurrent(idle, (tx) => {
        if (!snapshot.inaccessible && !hasHidden(tx.db)) {
          this.#retire(tx, key, snapshot.viewer);
          this.#markReadiness(tx, key, false);
          tx.db
            .update(groupingWork)
            .set({ state: 'none', revision: null })
            .where(eq(groupingWork.key, key))
            .run();
        }
      });
      return;
    }
    const notSuperseded = (db: ReadDatabase) =>
      this.#work(db, key)?.generation === work.generation;
    const exact = this.#guards(
      snapshot.viewer,
      snapshot.materials,
      (db) => this.#materialsCurrent(db, snapshot.materials),
      notSuperseded,
    );
    const prompt = snapshot.question;
    if (!snapshot.eligible || !prompt) {
      ctx.commitIfCurrent(exact, (tx, { stale }) => {
        if (stale) return;
        if (
          !snapshot.unresolved &&
          !snapshot.codes.some((c) => c === 'cut' || c === 'witness_budget')
        ) {
          this.#retire(tx, key, snapshot.viewer);
          this.#depend(tx, key, [], [], 'proof');
        }
        this.#persistPair(
          tx,
          work,
          o.parts,
          snapshot,
          snapshot.unresolved
            ? work.judgment
              ? 'judged'
              : 'pending_vectors'
            : snapshot.codes.length
              ? 'guarded'
              : 'none',
        );
      });
      return;
    }
    const saved = ctx.read((db) => this.#savedPair(db, work, snapshot));
    if (saved) {
      ctx.commitIfCurrent(exact, (tx, { stale }) => {
        if (stale) return;
        this.jobs.retireUnclaimed(tx, key);
        if (!this.#pairEffectCurrent(tx.db, key, snapshot, saved.answer))
          this.#applyPair(tx, key, snapshot, saved.answer, saved.judgment);
        else if (saved.answer.relation === 'neither' && !snapshot.unresolved)
          this.#depend(tx, key, [], snapshot.materials, 'proof');
        this.#persistPair(tx, work, o.parts, snapshot, 'judged');
      });
      return;
    }
    if (review) {
      ctx.commitIfCurrent(exact, (tx, { stale }) => {
        if (!stale) this.#persistPair(tx, work, o.parts, snapshot, 'dirty');
      });
      return;
    }
    const handoff = this.#guards(
      snapshot.viewer,
      snapshot.materials,
      (db) => {
        const current = this.#pairInput(db, o.parts);
        return (
          current?.kind === 'prepared' &&
          current.eligible &&
          current.revision === snapshot.revision &&
          this.#materialsCurrent(db, snapshot.materials)
        );
      },
      notSuperseded,
    );
    // Persist the attempted question before AI can acquire a send reservation.
    // Never overwrite the previous answer, even on a newer dirty attempt.
    const capturing = this.database.transaction((tx) => {
      if (
        !this.jobs.ownsAttempt(tx, ctx.job) ||
        !handoff.accessIntact(tx.db) ||
        !handoff.notSuperseded(tx.db) ||
        !handoff.inputsUnchanged(tx.db)
      )
        return false;
      this.#pairDependencies(tx, key, o.parts, snapshot);
      this.#markReadiness(tx, key, snapshot.unresolved && !!work.judgment);
      tx.db
        .update(groupingWork)
        .set({
          state: 'dirty',
          revision: snapshot.revision,
          raw: snapshot.raw,
          admitted: snapshot.admitted,
          guards: snapshot.codes,
        })
        .where(eq(groupingWork.key, key))
        .run();
      return true;
    });
    if (!capturing) {
      ctx.commitIfCurrent(handoff, () => continueWith(o));
      return;
    }
    const judged = await this.call(
      ctx,
      prompt.input,
      pairAnswer,
      {
        ...handoff,
        inputFingerprint: snapshot.revision,
        statusEvidence: snapshot.materials,
      },
      o,
      (value) => validatePair(value, prompt.left, prompt.right),
      'grouping-pair',
    );
    if (judged.kind !== 'result')
      return judged.kind === 'finished' ? undefined : judged;
    const answer = pairAnswer.parse(judged.value);
    if (!validatePair(answer, prompt.left, prompt.right))
      throw new Error('Invalid grouping decision');

    // Refresh proof at publication. Ready score/space metadata need not
    // match the handoff; pending vectors require the previously admitted
    // proof to still be exact, and never give authority for a new send.
    const similarity = snapshot.admitted.find((s) => s.code === 'similarity');
    let published: PairInput | undefined;
    let proof: PairInput | undefined;
    const publication = this.#guards(
      snapshot.viewer,
      snapshot.materials,
      (db) => {
        const current = this.#pairInput(db, o.parts, similarity);
        if (
          current?.kind !== 'prepared' ||
          current.revision !== snapshot.revision ||
          !this.#materialsCurrent(db, snapshot.materials) ||
          (!current.eligible && !current.confirmed)
        )
          return false;
        published = current;
        proof = current.confirmed
          ? {
              ...current,
              materials: distinctSupport([
                ...current.materials,
                ...snapshot.materials,
              ]),
            }
          : current;
        return true;
      },
      notSuperseded,
    );
    ctx.commitIfCurrent(publication, (tx, { stale }) => {
      if (stale || !published || !proof) return;
      const judgment = this.#judgment(
        tx,
        work,
        judged.provenance,
        pairPromptVersion,
        answer,
        proof.materials,
        prompt.selected,
        prompt.witnesses,
      );
      this.#applyPair(tx, key, proof, answer, judgment);
      this.#persistPair(tx, work, o.parts, published, 'judged', judgment);
    });
  }

  #applyPair(
    tx: DatabaseTransaction,
    key: string,
    input: PairInput,
    value: PairDecision,
    judgment: string,
  ) {
    this.#publishMetadata(tx, input.viewer, input.metadata, input.materials);
    const same = value.relation === 'same' && value.confidence === 'high';
    const effects = this.#owned(tx.db, key);
    const proof = input.materials;
    const edge = reviseEdge(
      tx,
      this.properties,
      input.viewer,
      this.now(),
      effects
        .filter((effect) => effect.kind === 'edge')
        .map((effect) => effect.id),
      same
        ? {
            left: input.left,
            right: input.right,
            proof,
            disclose: value.supportingMessageIds,
          }
        : undefined,
      judgment,
    );
    for (const effect of effects)
      if (effect.kind === 'link') retireOwnedLink(tx, effect.id, this.now());
    tx.db.delete(groupingEffects).where(eq(groupingEffects.key, key)).run();
    if (edge) this.#effect(tx, key, 'edge', edge);
    if (!same && value.relation !== 'neither') {
      this.#effect(
        tx,
        key,
        'link',
        createLink(
          tx,
          this.properties,
          {
            kind: 'related',
            from: input.left[0]!,
            to: input.right[0]!,
            bundles: [proof],
          },
          input.viewer,
          this.now(),
          { judgment, disclose: value.supportingMessageIds },
        ),
      );
    }
    this.#depend(tx, key, [], proof, 'proof');
    this.topologyChanged(tx, [...input.left, ...input.right]);
    for (const id of new Set([
      componentOf(tx.db, input.left[0]!),
      componentOf(tx.db, input.right[0]!),
    ]))
      if (id) this.#considerSplit(tx, id, true);
  }

  #guards(
    viewer: string,
    support: MaterialEvidence[],
    current: (db: ReadDatabase) => boolean,
    notSuperseded: DomainGuards['notSuperseded'] = () => true,
  ): DomainGuards {
    return {
      accessIntact: (db) =>
        viewerOf(db) === viewer &&
        support.every((s) => {
          const now = capture(db, s.materialRef);
          if (!now) {
            const id = messageIdOf(s.materialRef);
            const row =
              id &&
              db
                .select()
                .from(sourceMessages)
                .where(eq(sourceMessages.id, id))
                .get();
            // An authoritative deletion is changed input, not a permission loss.
            return (
              !!row &&
              row.deleted &&
              row.sourceVersion.kind !== 'inferred-deleted' &&
              canReadCommittedPlace(
                db,
                { sourceId: row.sourceId, identifier: row.placeId },
                viewer,
              )
            );
          }
          return (
            (!!messageIdOf(s.materialRef) ||
              !!metadataScope(db, s.materialRef, viewer, true)) &&
            now.accessEpoch === s.accessEpoch &&
            now.visibilityEpoch === s.visibilityEpoch &&
            now.sourceGateGeneration === s.sourceGateGeneration
          );
        }),
      notSuperseded,
      inputsUnchanged: current,
    };
  }

  #hidden(db: ReadDatabase, key: string, viewer: string) {
    return db
      .select()
      .from(groupingSupport)
      .where(
        and(eq(groupingSupport.key, key), eq(groupingSupport.role, 'proof')),
      )
      .all()
      .some(({ ref }) => {
        const id = messageIdOf(ref);
        if (!id) {
          if (ref.startsWith('grouping-access:')) return false;
          if (ref.startsWith('source-evidence:')) {
            // A retired assertion is invalid evidence, not lost access.
            const fact = db
              .select()
              .from(sourceEvidence)
              .where(eq(sourceEvidence.id, ref.slice(16)))
              .get();
            return (
              !!fact?.current &&
              (!metadataScope(db, ref, viewer, true) || !capture(db, ref))
            );
          }
          return (
            !ref.startsWith('participant-view:') &&
            (!metadataScope(db, ref, viewer, true) || !capture(db, ref))
          );
        }
        const m = db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, id))
          .get();
        return (
          !!m &&
          (m.sourceVersion.kind === 'inferred-deleted' ||
            !canReadCommittedPlace(
              db,
              { sourceId: m.sourceId, identifier: m.placeId },
              viewer,
            ))
        );
      });
  }

  #owned(db: ReadDatabase, key: string) {
    return db
      .select()
      .from(groupingEffects)
      .where(eq(groupingEffects.key, key))
      .all();
  }
  #effect(
    tx: DatabaseTransaction,
    key: string,
    kind: 'edge' | 'link' | 'cut',
    id: string,
  ) {
    tx.db.insert(groupingEffects).values({ key, kind, id }).run();
  }
  #retire(tx: DatabaseTransaction, key: string, viewer: string, only?: 'link') {
    const effects = this.#owned(tx.db, key).filter((effect) =>
      only ? effect.kind === only : effect.kind !== 'cut',
    );
    const edges = effects.filter((e) => e.kind === 'edge').map((e) => e.id);
    if (edges.length)
      reviseEdge(tx, this.properties, viewer, this.now(), edges);
    for (const { kind, id } of effects) {
      if (kind === 'link') retireOwnedLink(tx, id, this.now());
      tx.db
        .delete(groupingEffects)
        .where(
          and(
            eq(groupingEffects.key, key),
            eq(groupingEffects.kind, kind),
            eq(groupingEffects.id, id),
          ),
        )
        .run();
    }
    if (edges.length) this.topologyChanged(tx, []);
  }
  #judgment(
    tx: DatabaseTransaction,
    work: Work,
    p: GroupingProvenance,
    version: string,
    value: z.infer<typeof decision>,
    manifest: MaterialEvidence[],
    promptIds: readonly string[],
    witnesses: NonNullable<
      ReturnType<typeof buildPairPrompt>
    >['witnesses'] = [],
  ) {
    const id = randomUUID();
    tx.db.run(sql`UPDATE ai_order_clock
      SET judge_ms = 0, judge_progress = judge_progress + 1 WHERE id = 1`);
    const ordinal = new Map(
      promptIds.map((messageId, index) => [messageRef(messageId), index]),
    );
    tx.db
      .insert(groupingJudgments)
      .values({
        id,
        key: work.key,
        generation: work.generation + 1,
        completed: this.now(),
        task: p.task,
        provider: p.provider,
        model: p.model,
        revision: p.revisionId,
        prompt: version,
        kind: work.kind === 'split' ? 'split' : 'pair',
        decision: decision.parse(value),
        manifest: inputManifest.parse(
          manifest.map((entry) => {
            const id = messageIdOf(entry.materialRef);
            const signals = witnesses.filter((w) => w.left === id);
            return {
              ...entry,
              promptOrdinal: ordinal.get(entry.materialRef),
              ...(signals.length ? { signals } : {}),
            };
          }),
        ),
      })
      .run();
    return id;
  }
  #publishMetadata(
    tx: DatabaseTransaction,
    viewer: string,
    metadata: Side['metadata'],
    materials: MaterialEvidence[],
  ) {
    const proofs = materials.flatMap((m) => {
      const fact = metadata.get(m.materialRef);
      return fact
        ? [
            {
              ...fact,
              metadata: true as const,
              ref: m.materialRef,
              viewer,
              version: m.observedVersion,
              ...(m.materialRef.startsWith('participant-account-access:') && {
                accessEpoch: m.accessEpoch,
              }),
              deletion: 'none' as const,
            },
          ]
        : [];
    });
    if (proofs.length)
      recordOperation(tx, 'visibility', 'grouping-metadata', this.now(), [], {
        proofs,
      });
  }

  #splitEligible(db: ReadDatabase, id: string, threshold: number) {
    const forced = db
      .select({ id: groupingAfterOutcome.message })
      .from(groupingAfterOutcome)
      .innerJoin(
        conversationMembership,
        eq(conversationMembership.messageId, groupingAfterOutcome.message),
      )
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, groupingAfterOutcome.message),
      )
      .where(
        and(
          eq(conversationMembership.conversationId, id),
          eq(groupingAfterOutcome.checked, false),
          eq(sourceMessages.deleted, false),
        ),
      )
      .get();
    if (forced) return true;
    return !!db.get(sql`SELECT 1 FROM ${conversationMembership}
      JOIN ${sourceMessages} ON ${sourceMessages.id} = ${conversationMembership.messageId}
      LEFT JOIN ${groupingReviewed} USING(message_id)
      WHERE ${conversationMembership.conversationId} = ${id}
        AND ${groupingReviewed.message} IS NULL AND NOT ${sourceMessages.deleted}
      LIMIT 1 OFFSET ${threshold - 1}`);
  }

  // Progress follows membership. A continuation can drain fewer than five
  // remaining messages, but a new scan still needs the threshold or event.
  #considerSplit(tx: DatabaseTransaction, id: string, live: boolean) {
    const o = { kind: 'split', conversation: id } as const;
    if (
      this.#work(tx.db, keyOf(o))?.cursor ||
      this.#splitEligible(
        tx.db,
        id,
        readGroupingTuning(this.config, tx.db).splitMessageCount,
      )
    )
      this.#enqueue(tx, o, live);
  }
  reconsiderAfterOutcome(
    tx: DatabaseTransaction,
    conversation: string,
    ids: readonly string[],
  ) {
    for (const message of new Set(ids)) {
      if (componentOf(tx.db, message) !== conversation) continue;
      tx.db
        .insert(groupingAfterOutcome)
        .values({ message })
        .onConflictDoNothing()
        .run();
    }
    this.#considerSplit(tx, conversation, true);
  }

  async #split(
    ctx: JobContext,
    o: Extract<GroupingOperands, { kind: 'split' }>,
  ) {
    const key = keyOf(o);
    const prepared = ctx.read((db) => {
      const viewer = viewerOf(db);
      const work = this.#work(db, key);
      if (!viewer || !work) return;
      const { promptSideChars, splitMessageCount } = readGroupingTuning(
        this.config,
        db,
      );
      if (
        !work.cursor &&
        !this.#splitEligible(db, o.conversation, splitMessageCount)
      )
        return;
      const input = splitWindow(
        db,
        o.conversation,
        viewer,
        promptSideChars * 2,
        work.cursor !== null && work.state !== 'dirty',
      );
      return { viewer, work, input, promptSideChars };
    });
    if (!prepared?.input) {
      // If all remaining candidates vanished, close that pass. If an authorized
      // window cannot yet be built, no progress is consumed.
      ctx.commitIfCurrent(idle, (tx) => {
        if (
          prepared?.work.cursor &&
          !this.#splitEligible(tx.db, o.conversation, 1)
        )
          tx.db
            .update(groupingWork)
            .set({ cursor: null })
            .where(eq(groupingWork.key, key))
            .run();
      });
      return;
    }
    const { viewer, work, input, promptSideChars } = prepared;
    const { reviewed, context, manifest } = input;
    const ids = reviewed.map((m) => m.id);
    const revision = fingerprint([
      viewer,
      o.conversation,
      ids,
      input.prompt,
      input.missing,
      semanticEvidence(manifest),
      promptSideChars,
      splitPromptVersion,
      input.full,
    ]);
    // A rejected partial partition stays unchecked. Wait for a material
    // change rather than repeatedly dispatching the identical window.
    if (work.state === 'dirty' && work.revision === revision) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const guards = this.#guards(
      viewer,
      manifest,
      (db) =>
        readGroupingTuning(this.config, db).promptSideChars ===
          promptSideChars &&
        (() => {
          const current = splitWindow(
            db,
            o.conversation,
            viewer,
            promptSideChars * 2,
            work.cursor !== null && work.state !== 'dirty',
          );
          return (
            current?.prompt === input.prompt &&
            fingerprint(current.missing) === fingerprint(input.missing)
          );
        })(),
      (db) => this.#work(db, key)?.generation === work.generation,
    );
    const reviewFresh = (tx: DatabaseTransaction) => {
      tx.db
        .insert(groupingReviewed)
        .values(input.fresh.map((message) => ({ message })))
        .onConflictDoNothing()
        .run();
      tx.db
        .update(groupingAfterOutcome)
        .set({ checked: true })
        .where(inArray(groupingAfterOutcome.message, input.fresh))
        .run();
    };
    // A finished outcome can bring back a window that was already answered.
    if (work.state === 'judged' && work.revision === revision) {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        if (stale) return;
        reviewFresh(tx);
        tx.db
          .update(groupingWork)
          .set({ cursor: input.complete ? null : input.fresh.at(-1)! })
          .where(eq(groupingWork.key, key))
          .run();
        if (!input.complete) return continueWith(o);
      });
      return;
    }
    // A window that gets no usable answer is asked again once a message changes.
    this.database.transaction((tx) => this.#depend(tx, key, [], manifest));
    const result = await this.call(
      ctx,
      input.prompt,
      splitAnswer,
      { ...guards, inputFingerprint: revision, statusEvidence: manifest },
      o,
      (value) => validateSplit(value, ids, input.citeable),
      'grouping-split',
    );
    if (result.kind !== 'result')
      return result.kind === 'finished' ? undefined : result;
    const answer = splitAnswer.parse(result.value);
    if (!validateSplit(answer, ids, input.citeable))
      throw new Error('Invalid split decision');
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      let judgment: string | undefined;
      const recordJudgment = () =>
        (judgment ??= this.#judgment(
          tx,
          work,
          result.provenance,
          splitPromptVersion,
          answer,
          manifest,
          [...context.map((message) => message.id), ...ids],
        ));
      const placement = this.#applySplitWindow(
        tx,
        o.conversation,
        viewer,
        input,
        recordJudgment,
        answer,
      );
      const accepted = placement !== false;
      recordJudgment();
      // Only fresh messages in an accepted window consume progress. Both
      // previously reviewed context and in-flight appends are unaffected.
      if (accepted) reviewFresh(tx);
      if (typeof placement === 'object') {
        this.unitsChanged(tx, placement.units);
        this.topologyChanged(tx, placement.messages);
      }
      this.#depend(tx, key, [], manifest);
      tx.db
        .update(groupingWork)
        .set({
          generation: work.generation + 1,
          state: accepted ? 'judged' : 'dirty',
          judgment,
          revision,
          cursor: accepted
            ? input.complete
              ? null
              : input.fresh.at(-1)!
            : work.cursor,
          watermark: accepted && input.complete ? input.fresh : work.watermark,
        })
        .where(eq(groupingWork.key, key))
        .run();
      if (accepted && !input.complete) return continueWith(o);
    });
  }

  #applySplitWindow(
    tx: DatabaseTransaction,
    conversation: string,
    viewer: string,
    input: NonNullable<ReturnType<typeof splitWindow>>,
    recordJudgment: () => string,
    value: z.infer<typeof splitDecision>,
  ) {
    const [root, ...later] = value.segments;
    // Overlap anchors the original outcome; it is never a movable message.
    if (!later.length) return true;
    if (input.overlap && !root!.messageIds.includes(input.overlap))
      return false;
    const current = tx.db
      .select({ row: sourceMessages, unit: conversationMembership.unitId })
      .from(conversationMembership)
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, conversationMembership.messageId),
      )
      .where(eq(conversationMembership.conversationId, conversation))
      .all()
      .sort((a, b) => compareSource(a.row, b.row));
    if (
      current.some(
        ({ row }) =>
          row.sourceVersion.kind === 'inferred-deleted' ||
          (!row.deleted && !readable(tx.db, row, viewer)),
      )
    )
      return false;
    const ids = input.reviewed.map((m) => m.id);
    const side = { rows: input.rows, references: references(tx.db, ids) };
    if (
      !later.every(
        (segment) =>
          input.full ||
          ('supportingMessageIds' in segment &&
            this.#splitLink(
              tx.db,
              side,
              root!.messageIds,
              segment.messageIds,
              segment.supportingMessageIds,
            )),
      )
    )
      return false;
    const move = new Set(later.flatMap((s) => s.messageIds));
    const rootIds = current
      .filter(({ row }) => !move.has(row.id))
      .map(({ row }) => row.id);
    if (rootIds[0] !== current[0]?.row.id) return false;
    const segments = [rootIds, ...later.map((s) => s.messageIds)];
    const judgment = recordJudgment();
    const cut = applyModelCut(
      tx,
      this.properties,
      viewer,
      conversation,
      segments,
      input.manifest,
      this.now(),
      judgment,
      ids,
    );
    const owner = this.#row(tx, { kind: 'split', conversation, cut });
    tx.db
      .update(groupingWork)
      .set({ state: 'judged' })
      .where(eq(groupingWork.key, owner))
      .run();
    tx.db
      .insert(groupingCuts)
      .values({ id: cut, reviewed: ids, segments })
      .run();
    this.#effect(tx, owner, 'cut', cut);
    this.#depend(tx, owner, [], input.manifest, 'proof');
    this.#publishSplitLinks(
      tx,
      owner,
      viewer,
      side,
      value,
      input.manifest,
      judgment,
    );
    return {
      units: current.map(({ unit }) => unit),
      messages: current.map(({ row }) => row.id),
    };
  }
  #publishSplitLinks(
    tx: DatabaseTransaction,
    owner: string,
    viewer: string,
    side: Pick<Side, 'rows' | 'references'>,
    value: z.infer<typeof splitDecision>,
    proof: MaterialEvidence[],
    judgment: string,
  ) {
    const [root, ...later] = value.segments;
    for (const segment of later) {
      if (
        !('relation' in segment) ||
        segment.relation !== 'related' ||
        !this.#splitLink(
          tx.db,
          side,
          root!.messageIds,
          segment.messageIds,
          segment.supportingMessageIds,
        )
      )
        continue;
      const id = createLink(
        tx,
        this.properties,
        {
          kind: 'related',
          from: root!.messageIds[0]!,
          to: segment.messageIds[0]!,
          bundles: [proof],
        },
        viewer,
        this.now(),
        { judgment, disclose: segment.supportingMessageIds },
      );
      this.#effect(tx, owner, 'link', id);
    }
  }

  #cutInput(db: ReadDatabase, id: string) {
    const cut = db
      .select()
      .from(groupingCuts)
      .where(eq(groupingCuts.id, id))
      .get();
    const viewer = viewerOf(db);
    if (!cut || !viewer) return;
    const rows = db
      .select()
      .from(sourceMessages)
      .where(inArray(sourceMessages.id, cut.reviewed))
      .all()
      .sort(compareSource);
    if (
      rows.some(
        (m) =>
          m.sourceVersion.kind === 'inferred-deleted' ||
          !canReadCommittedPlace(
            db,
            { sourceId: m.sourceId, identifier: m.placeId },
            viewer,
          ),
      )
    )
      return;
    const admitted = rows.filter((m) => readable(db, m, viewer));
    const bodies = readModelBodies(
      db,
      admitted.filter((m) => !m.originalMissing).map(({ id }) => id),
    );
    const manifest = admitted.flatMap(
      (m) => capture(db, messageRef(m.id)) ?? [],
    );
    const reviewed = admitted.map((m) => {
      const body = bodies.get(m.id);
      return {
        id: m.id,
        time: m.sourceTime,
        text: body === undefined ? '' : modelExcerpt(body, 1800),
        meaningful: body !== undefined && projectModelBody(body).meaningful,
      };
    });
    const side = admitted.length
      ? {
          rows: admitted,
          references: references(
            db,
            admitted.map(({ id }) => id),
          ),
        }
      : undefined;
    const tuning = readGroupingTuning(this.config, db);
    const revision = fingerprint([
      viewer,
      rows.map((m) => [m.id, m.deleted, bodies.has(m.id)]),
      reviewed,
      semanticEvidence(manifest),
      tuning.promptSideChars,
      splitPromptVersion,
    ]);
    const prompt =
      side && buildSplitPrompt(reviewed, [], tuning.promptSideChars * 2);
    return {
      cut,
      viewer,
      side,
      manifest,
      revision,
      prompt,
      citeable: reviewed.filter((m) => m.meaningful).map(({ id }) => id),
    };
  }

  async #recheck(
    ctx: JobContext,
    o: Extract<GroupingOperands, { kind: 'split' }>,
    cutId: string,
  ) {
    const key = keyOf(o);
    const { input, work } = ctx.read((db) => ({
      input: this.#cutInput(db, cutId),
      work: this.#work(db, key),
    }));
    if (!input || !work || work.state !== 'dirty') {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const { cut, manifest, viewer, prompt, side, revision } = input;
    const guards = this.#guards(
      viewer,
      manifest,
      (db) => this.#cutInput(db, cutId)?.revision === revision,
    );
    const withdraw = (tx: DatabaseTransaction, judgment?: string) => {
      this.#retire(tx, key, viewer, 'link');
      const ids = withdrawModelCut(tx, cut.id, this.now(), judgment);
      tx.db.delete(groupingCuts).where(eq(groupingCuts.id, cut.id)).run();
      tx.db.delete(groupingEffects).where(eq(groupingEffects.key, key)).run();
      tx.db
        .update(groupingWork)
        .set({
          state: 'none',
          revision,
          ...(judgment && { judgment, generation: work.generation + 1 }),
        })
        .where(eq(groupingWork.key, key))
        .run();
      this.#depend(tx, key, [], [], 'proof');
      this.placementsChanged(tx, ids);
      this.topologyChanged(tx, ids);
      return ids;
    };
    if (!side || side.rows.length < 2) {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        if (!stale) withdraw(tx);
      });
      return;
    }
    if (!prompt) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    // A message can change in ways that the question doesn't show.
    if (work.revision === revision) {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        if (stale) return;
        tx.db
          .update(groupingWork)
          .set({ state: 'judged' })
          .where(eq(groupingWork.key, key))
          .run();
      });
      return;
    }
    const reviewed = side.rows.map((m) => m.id);
    const exact = (value: z.infer<typeof splitDecision>) =>
      validateSplit(value, reviewed, input.citeable);
    const result = await this.call(
      ctx,
      prompt,
      splitAnswer,
      { ...guards, inputFingerprint: revision, statusEvidence: manifest },
      o,
      exact,
      'grouping-cut-recheck',
    );
    if (result.kind !== 'result')
      return result.kind === 'finished' ? undefined : result;
    const answer = splitAnswer.parse(result.value);
    if (!exact(answer)) throw new Error('Invalid cut recheck');
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      const judgment = this.#judgment(
        tx,
        work,
        result.provenance,
        splitPromptVersion,
        answer,
        manifest,
        reviewed,
      );
      const segments = answer.segments.map((segment) => segment.messageIds);
      if (segments.length === 1) {
        withdraw(tx, judgment);
        return;
      }
      const prior = cut.segments
        .map((ids) => ids.filter((id) => reviewed.includes(id)))
        .filter((ids) => ids.length);
      const same = JSON.stringify(prior) === JSON.stringify(segments);
      if (same) {
        this.#retire(tx, key, viewer, 'link');
        recordOperation(
          tx,
          'visibility',
          'grouping-cut-proof-revised',
          this.now(),
          [],
          {
            cutVersion: 1,
            modelCuts: [{ id: cut.id, cohort: reviewed, proof: [manifest] }],
          },
          manifest,
          judgment,
        );
        this.#depend(tx, key, [], manifest, 'proof');
        this.#publishSplitLinks(
          tx,
          key,
          viewer,
          side,
          answer,
          manifest,
          judgment,
        );
        tx.db
          .update(groupingWork)
          .set({
            state: 'judged',
            revision,
            generation: work.generation + 1,
            judgment,
          })
          .where(eq(groupingWork.key, key))
          .run();
        this.topologyChanged(tx, reviewed);
      } else {
        const members = withdraw(tx, judgment);
        // A replacement partitions only a still-contiguous cohort. Previously
        // separated components need new pair evidence rather than an implicit join.
        const component = componentOf(tx.db, reviewed[0]!);
        if (
          !component ||
          !reviewed.every((id) => componentOf(tx.db, id) === component)
        )
          return;
        const move = new Set(segments.slice(1).flat());
        const kept = members.filter(
          (id) => !move.has(id) && componentOf(tx.db, id) === component,
        );
        const nextSegments = [kept, ...segments.slice(1)];
        const id = applyModelCut(
          tx,
          this.properties,
          viewer,
          component,
          nextSegments,
          manifest,
          this.now(),
          judgment,
          reviewed,
        );
        const owner = this.#row(tx, {
          kind: 'split',
          conversation: component,
          cut: id,
        });
        tx.db
          .update(groupingWork)
          .set({ state: 'judged' })
          .where(eq(groupingWork.key, owner))
          .run();
        tx.db
          .insert(groupingCuts)
          .values({ id, reviewed, segments: nextSegments })
          .run();
        this.#effect(tx, owner, 'cut', id);
        this.#depend(tx, owner, [], manifest, 'proof');
        this.#publishSplitLinks(
          tx,
          owner,
          viewer,
          side,
          answer,
          manifest,
          judgment,
        );
        this.placementsChanged(tx, members);
      }
    });
  }

  #splitLink(
    db: ReadDatabase,
    side: Pick<Side, 'rows' | 'references'>,
    root: string[],
    later: string[],
    support: string[],
  ) {
    if (
      support.some((id) => root.includes(id)) &&
      support.some((id) => later.includes(id))
    )
      return true;
    if (support.length !== 1 || !later.includes(support[0]!)) return false;
    const m = side.rows.find((row) => row.id === support[0]);
    if (!m) return false;
    return side.rows.some(
      (other) =>
        root.includes(other.id) &&
        ((other.sourceId === m.sourceId &&
          other.placeId === m.placeId &&
          other.identifier === m.parentId) ||
          side.references.some(
            (ref) =>
              ref.messageId === m.id &&
              ref.namespace === 'slack' &&
              ref.identifier === slackTarget(db, other),
          )),
    );
  }
}
