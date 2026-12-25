import { sourceMaterialPermissions } from '@accomplice/sources';
import type { ItemSignals } from './signals/types.js';
import { modelBodiesCurrent } from './asks/inputs.js';
import { materialSnapshotAccessible } from '@accomplice/properties';
import * as z from 'zod';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  attentionRulesRecipe,
  blockedRoute,
  findPin,
  isPendingModel,
  snapshot,
  resolveTask,
} from '@accomplice/ai';
import {
  attentionImportance,
  extendedItemAttention,
  attentionValue,
  attentionWhy,
  type AttentionTodo,
  type ConversationAsks,
  type ItemAttention,
  type ExtendedItemAttention,
} from '@accomplice/contract';
import {
  currentConversationBinding,
  conversationProjectionHold,
  currentConversationHistoryImport,
  currentConversationMessage,
  currentConversationPlace,
  currentConversationPage,
  currentConversationRow,
  rowItemId,
  type ConversationBinding,
  type ConversationProjectionObserver,
} from '@accomplice/conversations';
import {
  blocked,
  continueWith,
  type Disposition,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { decodeReadJson } from '@accomplice/store';
import type { Attention } from './asks/coordinator.js';
import { effective, legacyAttention, legacyWhy } from './effective.js';
import { AttentionActions } from './actions/commands.js';
import { lastOpenedAt } from './actions/last-opened.js';
import {
  captureScope,
  readScope,
  rowKey,
  rowScope,
  scopeVersion,
  updateScope,
  type Scope,
} from './actions/scopes.js';
import {
  attentionEffective as projections,
  attentionScopeState,
  attentionEffectiveSupport as effectiveSupport,
  type Snapshot,
} from './actions/schema.js';
import {
  growCoverage,
  reopenChoice,
  resolveChoice,
  type Choice,
} from './choices/coverage.js';
import { coveringChoices, newAskIds } from './choices/new-asks.js';
import { capture, unique } from './asks/inputs.js';
import { todoMember } from './todo.js';
import { defaultPolicy, defaultPolicyKey } from './policy/default-policy.js';
import { combine } from './policy/combine.js';
import { evaluateFormal } from './policy/formal/index.js';
import {
  askSetBasis,
  captureAskBases,
  digest,
  fingerprint,
  modelMatches,
  prompt,
  recipeInput,
  validMatrix,
  witnesses,
} from './policy/unstructured/recipe.js';
import {
  decisionsSchema,
  type Decisions,
} from './policy/unstructured/schema.js';
import { writeImportantPlace } from './profile/places.js';
import {
  attentionJudgments as judgments,
  attentionUnstructuredResults as models,
  attentionUserPolicies as policies,
  attentionSupport as edges,
  attentionRefresh as refresh,
  attentionJudgeBacklog as backlog,
  attentionProfileDiscovery as discovery,
  inputManifest,
} from './storage/schema.js';
import {
  assemble,
  messageWitness,
  outstanding,
  witnessSensitivity,
  type WitnessSensitivity,
  type SignalsPort,
} from './signals/assemble.js';
import { judgmentTiming } from './tuning.js';

const judge = 'attention.judge';
const bulk = 'attention.judge.background';
const model = 'attention.unstructured';
const bulkModel = 'attention.unstructured.background';
const sweep = 'attention.sweep';
const drain = 'attention.judge.drain';
const drainKey = drain + ':all';
// Background judgments queued per drain step. Each is about 17 ms on the
// single writer; other background jobs wait behind at most one step.
const drainPage = 8;
const event = 'attention.judgment.changed';
const payload = z.strictObject({
  address: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
const judgePayload = payload.extend({
  acceptedAt: z.int().nonnegative(),
  reply: z.boolean(),
});
const task = attentionRulesRecipe.routingKey;
const recipeVersion = attentionRulesRecipe.promptVersion;
const compatibleRecipe = (version: number) =>
  version === recipeVersion || version === 1;
const ruleFingerprint = (route: string, signals: ItemSignals) =>
  fingerprint(
    defaultPolicy,
    route,
    recipeInput(defaultPolicy, signals),
    signals.modelInput?.targets,
    signals.modelInput?.missingNormalized,
  );
const hold = (sourceId: string) => 'attention-rules-source-held:' + sourceId;
const historyHold = 'attention-rules-history-import';
const checkingHold = (address: string) =>
  'attention-rules-reply-check:' + address;
const retry = { kind: 'safe', maxAttempts: 4, baseDelayMs: 1_000 } as const;
const jobKey = (type: string, address: string) => type + ':' + address;
const policyScope = (viewer: string) => eq(policies.viewerId, viewer);
const refreshScope = (viewer: string) => eq(refresh.viewerId, viewer);
const judgmentScope = (viewer: string, itemId: string) =>
  and(eq(judgments.viewerId, viewer), eq(judgments.itemId, itemId));
const modelScope = (viewer: string, itemId: string) =>
  and(eq(models.viewerId, viewer), eq(models.itemId, itemId));
const getJudgment = (db: ReadDatabase, viewer: string, itemId: string) =>
  db.select().from(judgments).where(judgmentScope(viewer, itemId)).get();
const getModel = (db: ReadDatabase, viewer: string, itemId: string) =>
  db.select().from(models).where(modelScope(viewer, itemId)).get();
const getRefresh = (db: ReadDatabase, viewer: string) =>
  db.select().from(refresh).where(refreshScope(viewer)).get();

// Configuration and confirmed missing setup fence results. Probe health
// (including a temporarily unreadable Keychain slot) only gates dispatch.
function policyRoute(db: ReadDatabase) {
  const configuration = snapshot(db);
  const selected = configuration.routes.find((route) => route.task === task);
  const profile = selected?.profileId;
  const revision = configuration.revisions.find(
    (row) => row.profileId === profile,
  );
  if (revision?.target.kind === 'subscription') {
    const activated = configuration.team.previouslyEnabled.some(
      (grant) =>
        grant.task === task &&
        grant.revisionId === revision.id &&
        grant.routeVersion === selected?.version,
    );
    return {
      setup: !activated,
      dispatchConfigured: !!configuration.team.grant?.selections.some(
        (grant) =>
          grant.task === task &&
          grant.revisionId === revision.id &&
          grant.routeVersion === selected?.version,
      ),
      identity: digest([revision.id, activated]),
    };
  }
  const endpoint = configuration.endpoints.find(
    (row) => row.id === revision?.endpointId,
  );
  const credential = configuration.credentials.find(
    (row) => row.id === endpoint?.credentialId,
  );
  const setup =
    !revision ||
    revision.target.kind !== 'remote' ||
    isPendingModel(revision.model) ||
    !endpoint ||
    (!endpoint.allowInsecureLoopback &&
      (!credential ||
        (!credential.keyPresent && credential.status !== 'invalid')));
  return {
    setup,
    dispatchConfigured: !setup,
    identity: setup
      ? 'needs-setup'
      : digest([revision?.id, endpoint?.version, credential?.version ?? null]),
  };
}

const askStamp = (value: ConversationAsks) => ({
  fingerprint: digest([value.state, outstanding(value)]),
  checking: value.checking,
});

type ModelGuards = DomainGuards & {
  dispatchBlock(db: ReadDatabase): string | undefined;
};
interface ModelOrigin {
  provider: string;
  profileId: string;
  profileRevision: number;
  model: string;
}
export interface JudgmentOptions extends SignalsPort {
  now: () => number;
  onOutcome?: (outcome: string, durationMs?: number) => void;
  placeRows(
    db: ReadDatabase,
    binding: ConversationBinding,
    place: string,
    page?: { after: string; limit: number },
  ): readonly string[];
  authorRows?(
    db: ReadDatabase,
    binding: ConversationBinding,
    author: string,
    page: { after: string; limit: number },
  ): readonly string[];
  activityRows?(
    db: ReadDatabase,
    binding: ConversationBinding,
    actor: string,
    page: { after: string; limit: number },
  ): readonly string[];
  prepare(tx: DatabaseTransaction, viewer: string): boolean;
  prepareAction?(tx: DatabaseTransaction, viewer: string): boolean;
  generate(
    job: JobContext,
    prompt: string,
    schema: typeof decisionsSchema,
    guards: ModelGuards,
    jobPayload: z.infer<typeof payload>,
    validate: (value: Decisions) => boolean,
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | { kind: 'result'; value: Decisions; provenance: ModelOrigin }
  >;
}

function projectedValue(
  detail: ExtendedItemAttention | ItemAttention | undefined,
  name: 'attention' | 'importance' | 'lastOpenedAt',
) {
  if (!detail) return null;
  if (name === 'lastOpenedAt')
    return 'lastOpenedAt' in detail ? detail.lastOpenedAt : null;
  if (name === 'attention')
    return 'attention' in detail ? detail.attention : null;
  return detail.state === 'pending' ? null : detail.importance;
}

export class AttentionJudgments implements ConversationProjectionObserver {
  readonly actions: AttentionActions;
  readonly #queued = new WeakMap<DatabaseTransaction, Set<string>>();
  readonly #requested = new WeakMap<DatabaseTransaction, Set<string>>();
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly properties: Properties,
    private readonly jobs: Jobs,
    private readonly asks: Attention,
    private readonly options: JudgmentOptions,
  ) {
    database.changeLog.registerKind(event, {});
    this.actions = new AttentionActions(database, properties, {
      now: options.now,
      prepare: options.prepareAction ?? options.prepare,
      changed: (tx, itemId) => this.#change(tx, itemId),
      observed: (tx, outcome) => this.#observe(tx, outcome),
      project: (tx, binding, scope) => this.#sync(tx, binding, scope, true),
    });
    for (const [name, choices] of [
      ['attention', [...attentionValue.options]],
      ['importance', [...attentionImportance.options]],
    ] as const) {
      const definition = {
        itemKind: 'conversation',
        name,
        kind: 'choice',
        choices: [...choices],
        origin: 'rule',
        scope: 'personal',
        viewOperations: false,
      } as const;
      properties.defineProperty(definition);
      properties.registerPersonalRead(
        'conversation',
        name,
        (db, { itemId }) => {
          const binding = currentConversationBinding(db);
          const row = binding && this.#permitted(db, binding, itemId);
          const cached = binding && this.#storedProjection(db, binding, itemId);
          const routeChanged = !!(
            binding &&
            cached &&
            !this.#currentProjection(db, binding, itemId, cached)
          );
          const projection =
            cached &&
            this.#projectionAccessible(db, cached) &&
            (!routeChanged || cached.detail.suppressed)
              ? cached
              : undefined;
          // Only upgrade rows with no projection may read raw judgment.
          // A stale or withdrawn projection must never bypass a choice.
          const value = cached
            ? projectedValue(projection?.detail, name)
            : row?.[name];
          const support = projection?.support ?? row?.manifest?.support;
          if (!binding || !value || !support)
            return {
              state: 'pending',
              pendingReason: 'never-computed',
              stale: false,
              provenance: null,
            };
          return {
            state: 'set',
            value,
            stale:
              routeChanged ||
              projection?.detail.state === 'stale' ||
              row?.state === 'stale' ||
              (!!row &&
                (row.policyVersion !== defaultPolicy.version ||
                  row.routeGeneration !==
                    (getRefresh(db, binding.viewer)?.routeGeneration ?? 0))),
            provenance: {
              origin: 'rule',
              details: {
                ruleId: defaultPolicyKey,
                ruleVersion: row?.policyVersion ?? defaultPolicy.version,
              },
              computedAt: row?.computedAt ?? null,
              valueVersion: projection?.revision ?? row?.revision ?? 0,
              support: support.map((entry) => ({
                ...entry,
                role: 'direct',
                contentVersion: null,
              })),
            },
          };
        },
      );
    }
    properties.defineProperty({
      itemKind: 'conversation',
      name: 'lastOpenedAt',
      kind: 'date',
      origin: 'rule',
      scope: 'personal',
    });
    properties.registerPersonalRead(
      'conversation',
      'lastOpenedAt',
      (db, { itemId }) => {
        const binding = currentConversationBinding(db);
        const row = binding && this.#storedProjection(db, binding, itemId);
        const at = row?.detail.lastOpenedAt;
        if (!row || at == null || !this.#projectionAccessible(db, row))
          return { state: 'empty', stale: false, provenance: null };
        return {
          state: 'set',
          value: at,
          stale: false,
          provenance: {
            origin: 'rule',
            details: { ruleId: 'attention-last-opened', ruleVersion: 1 },
            computedAt: at,
            valueVersion: row.revision,
            support: row.support.map((entry) => ({
              ...entry,
              role: 'direct',
              contentVersion: null,
            })),
          },
        };
      },
    );
    for (const name of ['asks', 'asksChecking']) {
      properties.onValueChanged('conversation', name, (tx, { itemId }) => {
        const binding = currentConversationBinding(tx.db);
        if (!binding || !itemId.startsWith('r-')) return;
        const address = itemId.slice(2);
        this.database.beforeCommit(tx, () =>
          this.#askChanged(tx, binding, address, name === 'asksChecking'),
        );
      });
    }
    for (const type of [judge, bulk])
      jobs.defineJobType({
        type,
        payload: judgePayload,
        keyFor: ({ address }) => jobKey(type, address),
        debounceMs: 0,
        maxWaitMs: 0,
        priorityClass: type === judge ? 'live' : 'background',
        retry,
        onLeaseExpired: 'reclaim',
        handler: (job, { address, acceptedAt, reply }) => {
          job.commitIfCurrent(
            {
              accessIntact: (db) => {
                const binding = currentConversationBinding(db);
                return (
                  !!binding && !!currentConversationRow(db, binding, address)
                );
              },
              inputsUnchanged: () => true,
              notSuperseded: () => true,
            },
            (tx) =>
              this.#judge(
                tx,
                address,
                job.job.lastTriggerSeq,
                acceptedAt,
                reply,
                type === judge,
              ),
          );
        },
      });
    for (const type of [model, bulkModel])
      jobs.defineJobType({
        type,
        payload,
        keyFor: ({ address }) => jobKey(type, address),
        debounceMs: judgmentTiming.debounceMs,
        maxWaitMs: judgmentTiming.maxWaitMs,
        priorityClass: type === model ? 'user-visible' : 'background',
        retry,
        onLeaseExpired: 'reclaim',
        handler: (job, { address }) =>
          this.#unstructured(job, address, type === model),
      });
    jobs.defineJobType({
      type: drain,
      payload: z.strictObject({}),
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'background',
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job) => {
        job.commitIfCurrent(
          {
            accessIntact: () => true,
            inputsUnchanged: () => true,
            notSuperseded: () => true,
          },
          (tx) => {
            const binding = currentConversationBinding(tx.db);
            const scope = tx.db
              .select()
              .from(discovery)
              .orderBy(
                discovery.sourceId,
                discovery.viewerId,
                discovery.kind,
                discovery.identifier,
              )
              .limit(1)
              .get();
            if (scope) {
              const key = and(
                eq(discovery.sourceId, scope.sourceId),
                eq(discovery.viewerId, scope.viewerId),
                eq(discovery.kind, scope.kind),
                eq(discovery.identifier, scope.identifier),
              );
              const window = { after: scope.after, limit: 64 };
              const scoped =
                binding &&
                binding.sourceId === scope.sourceId &&
                binding.viewer === scope.viewerId
                  ? scope.kind === 'place'
                    ? this.options.placeRows(
                        tx.db,
                        binding,
                        scope.identifier,
                        window,
                      )
                    : scope.kind === 'activity'
                      ? (this.options.activityRows?.(
                          tx.db,
                          binding,
                          scope.identifier,
                          window,
                        ) ?? [])
                      : scope.kind === 'requester'
                        ? this.asks.requesterRows(
                            tx.db,
                            binding.viewer,
                            scope.identifier,
                            window,
                          )
                        : (this.options.authorRows?.(
                            tx.db,
                            binding,
                            scope.identifier,
                            window,
                          ) ?? [])
                  : [];
              const refreshAsks =
                scope.kind === 'requester' || scope.kind === 'manager-author';
              for (const address of scoped) {
                this.#queue(tx, address, false);
                if (refreshAsks)
                  tx.db
                    .update(backlog)
                    .set({ profileAsks: true })
                    .where(eq(backlog.address, address))
                    .run();
              }
              if (scoped.length === window.limit)
                tx.db
                  .update(discovery)
                  .set({ after: scoped.at(-1)! })
                  .where(key)
                  .run();
              else tx.db.delete(discovery).where(key).run();
              return continueWith({});
            }
            const priority = binding
              ? sql`case when exists (
              select 1 from ${projections}
              where ${projections.viewerId} = ${binding.viewer}
                and ${projections.sourceId} = ${binding.sourceId}
                and ${projections.itemId} = 'r-' || ${backlog.address}
                and (${projections.attention} = 'input' or json_extract(${projections.detail}, '$.importance') = 'high')
            ) then 0 else 1 end`
              : sql`1 + 0`;
            const page = tx.db
              .select()
              .from(backlog)
              .orderBy(priority, asc(backlog.address))
              .limit(drainPage)
              .all();
            if (page.length)
              this.#observe(
                tx,
                'backlog-drained',
                Math.max(
                  0,
                  this.options.now() -
                    Math.min(...page.map(({ acceptedAt }) => acceptedAt)),
                ),
              );
            for (const { address, acceptedAt, profileAsks } of page) {
              tx.db.delete(backlog).where(eq(backlog.address, address)).run();
              if (
                profileAsks &&
                binding &&
                currentConversationRow(tx.db, binding, address)
              )
                this.asks.profileRowChanged(tx, address);
              this.jobs.enqueue(tx, {
                type: bulk,
                key: jobKey(bulk, address),
                payload: { address, acceptedAt, reply: false },
              });
            }
            // The continuation is younger than the jobs it just queued, so it
            // runs after them and after anything else already waiting.
            if (page.length === drainPage) return continueWith({});
          },
        );
      },
    });
    jobs.defineJobType({
      type: sweep,
      payload: z.strictObject({ viewer: z.string() }),
      keyFor: ({ viewer }) => jobKey(sweep, viewer),
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'background',
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { viewer }) => {
        const waiting = this.database.transaction(
          (tx) =>
            currentConversationBinding(tx.db)?.viewer === viewer &&
            getRefresh(tx.db, viewer)?.sweeping &&
            !this.options.prepare(tx, viewer),
        );
        if (waiting) return blocked(conversationProjectionHold);
        job.commitIfCurrent(
          {
            accessIntact: (db) =>
              currentConversationBinding(db)?.viewer === viewer,
            inputsUnchanged: () => true,
            notSuperseded: () => true,
          },
          (tx) => {
            const binding = currentConversationBinding(tx.db);
            const cursor = getRefresh(tx.db, viewer);
            if (!binding || !cursor?.sweeping) return;
            const page = currentConversationPage(
              tx.db,
              binding,
              cursor.after,
              judgmentTiming.pageSize,
            );
            for (const { address } of page) {
              const row = getJudgment(tx.db, viewer, rowItemId(address));
              if (
                !row ||
                row.policyVersion !== defaultPolicy.version ||
                row.routeGeneration !== cursor.routeGeneration
              )
                this.#queue(tx, address, false);
            }
            if (page.length === judgmentTiming.pageSize) {
              tx.db
                .update(refresh)
                .set({ after: page.at(-1)!.address })
                .where(refreshScope(viewer))
                .run();
              return continueWith({ viewer });
            }
            tx.db
              .update(refresh)
              .set({ after: '', sweeping: false })
              .where(refreshScope(viewer))
              .run();
          },
        );
      },
    });
    jobs.registerRecovery((tx) => this.seed(tx));
  }

  #askChanged(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    address: string,
    checkMarker: boolean,
  ) {
    if (!currentConversationRow(tx.db, binding, address)) return;
    const itemId = rowItemId(address);
    const row = getJudgment(tx.db, binding.viewer, itemId);
    const value = this.asks.project(tx.db, address).asks;
    const current = askStamp(value);
    const prior = row?.manifest?.askStamp;
    if (
      prior?.checking === current.checking &&
      prior.fingerprint === current.fingerprint
    )
      return;
    const reply = checkMarker || !!(prior?.checking || current.checking);
    this.#queue(tx, address, reply, reply);
    this.jobs.unblock(tx, checkingHold(address));
    if (row?.manifest) {
      tx.db
        .update(judgments)
        .set({
          manifest: { ...row.manifest, askStamp: current },
          revision: row.revision + 1,
          state: row.state === 'set' && !current.checking ? 'stale' : row.state,
        })
        .where(judgmentScope(binding.viewer, itemId))
        .run();
      this.#change(tx, itemId);
    } else if (value.state === 'set') this.#change(tx, itemId);
    const scope = captureScope(tx, this.properties, binding, itemId);
    if (scope) {
      if (
        !row?.manifest &&
        value.state === 'set' &&
        !value.checking &&
        resolveChoice(tx.db, binding, scope.ids).winner
      )
        this.#judge(tx, address, 0, this.options.now(), reply, reply);
      else this.#sync(tx, binding, scope);
    }
  }

  #observe(tx: DatabaseTransaction, status: string, duration?: number) {
    this.database.afterCommit(tx, () =>
      this.options.onOutcome?.(status, duration),
    );
  }

  #change(tx: DatabaseTransaction, itemId: string, withdrawal = false) {
    return tx.recordChange({
      kind: event,
      subjectKind: 'conversation',
      subjectId: itemId,
      data: {},
      viewHints: [],
      // The withdrawal alone tells a stream to drop this row. A resnapshot
      // flag is global: it would make every client reload every view.
      withdrawal,
    });
  }

  #queue(tx: DatabaseTransaction, address: string, live = true, reply = false) {
    const type = live ? judge : bulk;
    const key = jobKey(type, address);
    const seen = this.#queued.get(tx) ?? new Set<string>();
    if (seen.has(key) && !reply) return;
    seen.add(key);
    this.#queued.set(tx, seen);
    if (!live) {
      // An import, a policy sweep or one lost profile can touch every row. A
      // job per row would be paid for inside that transaction and then sit
      // ahead of other background jobs until all had run. Record the row and
      // let the drain job pace the judgments.
      tx.db
        .insert(backlog)
        .values({ address, acceptedAt: this.options.now() })
        .onConflictDoNothing()
        .run();
      this.#ensureDrain(tx);
      return;
    }
    this.jobs.enqueue(tx, {
      type,
      key,
      payload: { address, acceptedAt: this.options.now(), reply },
    });
  }

  #ensureDrain(tx: DatabaseTransaction) {
    if (!this.jobs.hasObligation(tx, drainKey))
      this.jobs.enqueue(tx, { type: drain, key: drainKey, payload: {} });
  }

  profileScopeChanged(
    tx: DatabaseTransaction,
    binding: Pick<ConversationBinding, 'sourceId' | 'viewer'>,
    kind: typeof discovery.$inferInsert.kind,
    identifier: string,
  ) {
    tx.db
      .insert(discovery)
      .values({
        sourceId: binding.sourceId,
        viewerId: binding.viewer,
        kind,
        identifier,
        after: '',
      })
      .onConflictDoUpdate({
        target: [
          discovery.sourceId,
          discovery.viewerId,
          discovery.kind,
          discovery.identifier,
        ],
        set: { after: '' },
      })
      .run();
    this.#ensureDrain(tx);
    this.#observe(tx, 'profile-refresh-queued');
  }

  #basis(
    tx: DatabaseTransaction,
    viewer: string,
    itemId: string,
    kind: 'judgment' | 'model',
    support: MaterialEvidence[],
  ) {
    tx.db
      .delete(edges)
      .where(
        and(
          eq(edges.viewerId, viewer),
          eq(edges.itemId, itemId),
          eq(edges.payload, kind),
        ),
      )
      .run();
    for (const { materialRef } of support)
      tx.db
        .insert(edges)
        .values({ viewerId: viewer, itemId, payload: kind, materialRef })
        .onConflictDoNothing()
        .run();
  }

  #permitted(db: ReadDatabase, binding: ConversationBinding, itemId: string) {
    if (!itemId.startsWith('r-')) return;
    const current = currentConversationRow(db, binding, itemId.slice(2));
    if (!current) return;
    const row = getJudgment(db, binding.viewer, itemId);
    if (
      !row?.manifest ||
      row.topology !== current.born ||
      !this.properties.materialSnapshotAccessible(
        db,
        inputManifest.parse(row.manifest).support,
        { lastKnown: true },
      )
    )
      return;
    const generation = getRefresh(db, binding.viewer)?.routeGeneration ?? 0;
    if (
      row.modelRevision !== null &&
      row.policyVersion === defaultPolicy.version &&
      row.routeGeneration !== generation
    ) {
      const marker = this.properties.readValue(
        db,
        { itemKind: 'conversation', itemId },
        'asksChecking',
      );
      if (marker.state !== 'set' || marker.value !== true) return;
    }
    return row;
  }

  #storedProjection(
    db: ReadDatabase,
    binding: ConversationBinding,
    itemId: string,
  ) {
    return db
      .select()
      .from(projections)
      .where(rowScope(projections, binding, itemId))
      .get();
  }

  #projectionAccessible(
    db: ReadDatabase,
    row: typeof projections.$inferSelect,
  ) {
    return this.properties.materialSnapshotAccessible(db, row.support, {
      lastKnown: true,
    });
  }

  #currentProjection(
    db: ReadDatabase,
    binding: ConversationBinding,
    itemId: string,
    row: typeof projections.$inferSelect,
  ) {
    return (
      row.routeGeneration ===
        (getRefresh(db, binding.viewer)?.routeGeneration ?? 0) ||
      !!(row.detail.checking && this.#permitted(db, binding, itemId))
    );
  }

  #effectiveStored(
    db: ReadDatabase,
    binding: ConversationBinding,
    itemId: string,
  ) {
    const row = this.#storedProjection(db, binding, itemId);
    return row &&
      this.#currentProjection(db, binding, itemId, row) &&
      this.#projectionAccessible(db, row)
      ? row
      : undefined;
  }

  #sync(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    scope: Scope,
    invalidated = false,
  ): Snapshot {
    const start = this.options.now();
    const { itemId, ids } = scope;
    updateScope(tx, binding, itemId, ids, new Set(), false, true);
    const address = itemId.slice(2);
    const read = this.asks.judgmentInput(tx, binding, address);
    const admitted = read.admitted;
    const full = outstanding(admitted).map((ask) => {
      if (!ask.mergeOrigin) return ask;
      const intro = read.introductions.get(ask.id);
      const visible =
        intro?.kind === 'message' &&
        currentConversationMessage(tx.db, binding, intro.id);
      // The ledger remembers continuity. It does not grant permission to
      // expose a historical join after the viewer loses its proof.
      return visible && visible.address === address && visible.origin
        ? ask
        : { ...ask, mergeOrigin: false };
    });
    const prior = tx.db
      .select()
      .from(projections)
      .where(rowScope(projections, binding, itemId))
      .get();
    const stored = this.#permitted(tx.db, binding, itemId);
    const generation = getRefresh(tx.db, binding.viewer)?.routeGeneration ?? 0;
    const base: ItemAttention =
      stored?.attention && stored.importance && stored.headline && stored.why
        ? {
            itemId,
            topAsk: full[0] ?? null,
            attention: stored.attention,
            importance: stored.importance,
            state:
              stored.state === 'stale' ||
              stored.policyVersion !== defaultPolicy.version ||
              generation !== stored.routeGeneration
                ? 'stale'
                : 'set',
            headline: stored.headline,
            checking: admitted.checking,
            why: {
              ...attentionWhy.parse(stored.why),
              checking: admitted.checking,
            },
          }
        : {
            itemId,
            topAsk: full[0] ?? null,
            state: 'pending',
            checking: false,
          };
    const resolved = resolveChoice(tx.db, binding, ids);
    let { winner, partial } = resolved;
    let eligible = new Set<string>();
    let contributingMute: Choice | undefined;
    let reopened = false;
    // Reopening affects this row only and never restores a predecessor. A
    // losing choice still owns its part, so it retains its own ask boundary.
    for (const { choice, footprint } of coveringChoices(resolved.candidates)) {
      const asks = newAskIds(tx.db, read.introductions, choice, footprint);
      if (!asks.size) continue;
      if (choice.kind === 'done') {
        reopenChoice(tx, binding, choice.actionId, this.#change(tx, itemId), [
          ...footprint,
        ]);
        reopened = true;
        this.#observe(tx, 'choice-reopened');
      } else {
        if (!contributingMute || choice.sequence > contributingMute.sequence)
          contributingMute = choice;
        for (const id of asks) eligible.add(id);
      }
    }
    if (reopened) ({ winner, partial } = resolveChoice(tx.db, binding, ids));
    const token = scopeVersion(tx.db, binding, scope);
    const priorCause = prior?.detail.why?.choice;
    const safePrior =
      winner &&
      prior?.detail.breakthrough &&
      priorCause?.kind === 'mute' &&
      resolved.candidates.some(
        ({ actionId }) => actionId === priorCause.actionId,
      ) &&
      prior.detail.activeChoice?.actionId === winner.actionId &&
      prior.detail.scopeVersion === token &&
      this.#projectionAccessible(tx.db, prior)
        ? prior
        : undefined;
    if (safePrior && admitted.state === 'pending') {
      eligible = new Set(safePrior.eligibleAskIds);
      contributingMute = resolved.candidates.find(
        ({ actionId }) => actionId === priorCause?.actionId,
      );
    }
    // Partial coverage always uses normal judgment: there is no suppressing
    // overlay to suspend. Otherwise every qualifying mute contributes.
    const breakthrough = !!(winner && contributingMute && eligible.size);
    if (!breakthrough) eligible.clear();
    const eligibleAskIds = [...eligible].sort();
    const held =
      breakthrough &&
      !!safePrior &&
      (admitted.checking || admitted.state === 'pending') &&
      digest(eligibleAskIds) === digest(safePrior.eligibleAskIds);
    const ranked = breakthrough
      ? full.filter(({ id }) => eligible.has(id))
      : full;
    let filtered = null;
    const support = [
      ...scope.support,
      ...(stored?.manifest?.support ?? []),
      ...(capture(tx.db, read.material) ?? []),
    ];
    if (held && safePrior.detail.state !== 'pending') {
      const why = legacyWhy(safePrior.detail.why);
      filtered = {
        attention: safePrior.detail.attention,
        headline: safePrior.detail.headline,
        topAsk: safePrior.detail.topAsk,
        why: { ...why, checking: admitted.checking },
      };
      support.push(...safePrior.support);
    } else if (breakthrough) {
      const current = this.#capture(tx, address);
      const { identity: route, setup } = policyRoute(tx.db);
      const signals = current && {
        ...current.signals,
        asks:
          current.signals.asks?.filter(({ id }) => eligible.has(id)) ?? null,
      };
      if (current && signals?.asks) {
        const model = getModel(tx.db, binding.viewer, itemId);
        const usable =
          !setup &&
          model &&
          model.topology === current.topology &&
          model.policyVersion === defaultPolicy.version &&
          compatibleRecipe(model.recipeVersion) &&
          model.routeIdentity === route &&
          model.routeGeneration === generation &&
          this.properties.materialSnapshotAccessible(
            tx.db,
            model.manifest.support,
            { lastKnown: true },
          );
        const carried = usable
          ? modelMatches(decisionsSchema.parse(model.decisions), model, signals)
          : [];
        const combined = combine(defaultPolicy, [
          ...evaluateFormal(defaultPolicy, signals),
          ...carried,
        ]);
        const fullRecipe = ruleFingerprint(
          generation + ':' + route,
          current.signals,
        );
        filtered = {
          attention: combined.attention,
          headline: combined.headline,
          topAsk: ranked[0] ?? null,
          why: attentionWhy.parse({
            matches: combined.matches,
            corrections: null,
            checking: admitted.checking,
            model: recipeInput(defaultPolicy, signals).rules.map(({ id }) => ({
              ruleId: id,
              state: setup
                ? 'waiting for AI setup'
                : usable &&
                    (model.recipeVersion === recipeVersion
                      ? !model.stale && model.fingerprint === fullRecipe
                      : this.#legacySettled(
                          tx.db,
                          model,
                          stored,
                          current.signals,
                        ))
                  ? 'ready'
                  : 'checking',
            })),
          }),
        };
        support.push(
          ...current.support,
          ...(carried.length && usable ? model.manifest.support : []),
        );
      } else {
        // Failing to assemble a permitted basis must never reuse full-row input.
        filtered = {
          attention: 'none' as const,
          headline: 'muted · asked you',
          topAsk: ranked[0] ?? null,
          why: {
            matches: [],
            corrections: null,
            checking: admitted.checking,
            model: [],
          },
        };
      }
    }
    const detail = extendedItemAttention.parse(
      effective(
        base,
        token,
        lastOpenedAt(tx.db, binding, ids),
        winner ? { kind: winner.kind, actionId: winner.actionId } : null,
        partial,
        filtered,
        breakthrough && contributingMute
          ? { kind: 'mute', actionId: contributingMute.actionId }
          : null,
      ),
    );
    const proof = unique(support);
    const oldestAskSince = held
      ? safePrior.oldestAskSince
      : (detail.suppressed ? [] : ranked).reduce<number | null>(
          (oldest, { since }) => Math.min(oldest ?? since, since),
          null,
        );
    const changed =
      digest(prior?.detail ?? null) !== digest(detail) ||
      prior?.oldestAskSince !== oldestAskSince;
    const next = {
      ...rowKey(binding, itemId),
      detail,
      support: proof,
      oldestAskSince,
      routeGeneration: generation,
      eligibleAskIds,
      revision: (prior?.revision ?? 0) + Number(changed),
      attention: detail.attention ?? null,
    };
    const proofChanged = digest(prior?.support ?? []) !== digest(proof);
    if (
      changed ||
      proofChanged ||
      prior?.routeGeneration !== generation ||
      digest(prior?.eligibleAskIds ?? []) !== digest(eligibleAskIds)
    )
      tx.db
        .insert(projections)
        .values(next)
        .onConflictDoUpdate({
          target: [
            projections.viewerId,
            projections.sourceId,
            projections.itemId,
          ],
          set: next,
        })
        .run();
    if (proofChanged) {
      tx.db
        .delete(effectiveSupport)
        .where(rowScope(effectiveSupport, binding, itemId))
        .run();
      for (const { materialRef } of proof)
        tx.db
          .insert(effectiveSupport)
          .values({ ...rowKey(binding, itemId), materialRef })
          .run();
    }
    if (changed) {
      const previous = prior?.detail;
      for (const name of ['attention', 'importance', 'lastOpenedAt'] as const) {
        if (projectedValue(previous, name) !== projectedValue(detail, name))
          tx.recordChange({
            kind: 'property.changed',
            subjectKind: 'conversation',
            subjectId: itemId,
            data: { name },
            viewHints: [],
          });
      }
      if (!invalidated) this.#change(tx, itemId);
      if (!!prior?.detail.breakthrough !== breakthrough)
        this.#observe(
          tx,
          breakthrough ? 'breakthrough-started' : 'breakthrough-ended',
        );
      if (winner || prior?.detail.activeChoice)
        this.#observe(tx, 'choice-projected', this.options.now() - start);
    }
    return { itemId, members: ids, detail, support: proof };
  }

  #read(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    itemId: string,
    seal = false,
  ) {
    const scope = captureScope(tx, this.properties, binding, itemId);
    if (!scope) return;
    const prior = this.#effectiveStored(tx.db, binding, itemId);
    if (
      prior &&
      prior.detail.scopeVersion === scopeVersion(tx.db, binding, scope) &&
      (!seal || this.#sameScope(tx.db, binding, scope))
    )
      return prior;
    updateScope(tx, binding, itemId, scope.ids, new Set());
    this.#sync(tx, binding, scope);
    return this.#effectiveStored(tx.db, binding, itemId);
  }

  read(tx: DatabaseTransaction, itemId: string, extended = false) {
    const binding = currentConversationBinding(tx.db);
    const detail = binding && this.#read(tx, binding, itemId)?.detail;
    return detail && (extended ? detail : legacyAttention(detail));
  }

  prepareRead(tx: DatabaseTransaction, itemId: string) {
    const binding = currentConversationBinding(tx.db);
    if (binding) this.#read(tx, binding, itemId, true);
  }

  sealRead(db: ReadDatabase, itemId: string, extended = false) {
    const binding = currentConversationBinding(db);
    if (!binding) return;
    const row = this.#seal(db, binding, itemId);
    if (!row) return;
    const mayRead = sourceMaterialPermissions(
      db,
      binding,
      row.support.map(({ materialRef }) => materialRef),
    );
    if (row.support.every(({ materialRef }) => mayRead(materialRef)))
      return extended ? row.detail : legacyAttention(row.detail);
  }

  #seal(db: ReadDatabase, binding: ConversationBinding, itemId: string) {
    const scope = readScope(db, this.properties, binding, itemId);
    if (!scope) return;
    const row = this.#effectiveStored(db, binding, itemId);
    if (!row || row.detail.scopeVersion !== scopeVersion(db, binding, scope))
      return;
    if (this.#sameScope(db, binding, scope)) return row;
  }

  #sameScope(db: ReadDatabase, binding: ConversationBinding, scope: Scope) {
    const saved = db
      .select({ members: attentionScopeState.members })
      .from(attentionScopeState)
      .where(rowScope(attentionScopeState, binding, scope.itemId))
      .get();
    return (
      !!saved && JSON.stringify(saved.members) === JSON.stringify(scope.ids)
    );
  }

  #todoCandidates(db: ReadDatabase, binding: ConversationBinding) {
    const projected = db
      .select({ itemId: projections.itemId })
      .from(projections)
      .where(
        and(
          eq(projections.viewerId, binding.viewer),
          eq(projections.sourceId, binding.sourceId),
          eq(projections.attention, 'input'),
        ),
      )
      .all();
    // Upgrade: computed rows predating the effective projection are still
    // candidates until they are first projected. A projected row never
    // competes with its raw input rating.
    const legacy = db
      .select({ itemId: judgments.itemId })
      .from(judgments)
      .leftJoin(
        projections,
        and(
          eq(projections.viewerId, binding.viewer),
          eq(projections.sourceId, binding.sourceId),
          eq(projections.itemId, judgments.itemId),
        ),
      )
      .where(
        and(
          eq(judgments.viewerId, binding.viewer),
          eq(judgments.attention, 'input'),
          isNull(projections.itemId),
        ),
      )
      .all();
    return [...projected, ...legacy].sort((a, b) =>
      a.itemId === b.itemId ? 0 : a.itemId < b.itemId ? -1 : 1,
    );
  }

  prepareTodo(tx: DatabaseTransaction) {
    const binding = currentConversationBinding(tx.db);
    if (binding)
      for (const { itemId } of this.#todoCandidates(tx.db, binding))
        this.#read(tx, binding, itemId, true);
  }

  sealTodo(db: ReadDatabase): AttentionTodo {
    const binding = currentConversationBinding(db);
    if (!binding) return { items: [] };
    const candidates = this.#todoCandidates(db, binding).flatMap(
      ({ itemId }) => this.#seal(db, binding, itemId) ?? [],
    );
    const mayRead = sourceMaterialPermissions(
      db,
      binding,
      candidates.flatMap(({ support }) =>
        support.map(({ materialRef }) => materialRef),
      ),
    );
    return {
      items: candidates.flatMap((row) => {
        if (!row.support.every(({ materialRef }) => mayRead(materialRef)))
          return [];
        return (
          todoMember(legacyAttention(row.detail), row.oldestAskSince) ?? []
        );
      }),
    };
  }

  todo(tx: DatabaseTransaction): AttentionTodo {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return { items: [] };
    return this.#todo(tx.db, binding, (id) => this.#read(tx, binding, id));
  }

  #todo(
    db: ReadDatabase,
    binding: ConversationBinding,
    read: (id: string) => typeof projections.$inferSelect | undefined,
  ): AttentionTodo {
    return {
      items: this.#todoCandidates(db, binding).flatMap(({ itemId }) => {
        const current = read(itemId);
        const item =
          current &&
          todoMember(legacyAttention(current.detail), current.oldestAskSince);
        return item ? [item] : [];
      }),
    };
  }

  routeChanged(tx: DatabaseTransaction) {
    this.seed(tx);
  }

  seed(tx: DatabaseTransaction) {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return;
    const viewer = binding.viewer;
    const { identity } = policyRoute(tx.db);
    const prior = getRefresh(tx.db, viewer);
    const assignment = tx.db
      .select()
      .from(policies)
      .where(policyScope(viewer))
      .get();
    const upgrade = assignment?.policyVersion !== defaultPolicy.version;
    const routeChanged = !prior || prior.routeIdentity !== identity;
    if (upgrade) {
      tx.db
        .insert(policies)
        .values({
          viewerId: viewer,
          policyKey: defaultPolicyKey,
          policyVersion: defaultPolicy.version,
        })
        .onConflictDoUpdate({
          target: policies.viewerId,
          set: { policyVersion: defaultPolicy.version },
        })
        .run();
    }
    if (
      prior &&
      !routeChanged &&
      !upgrade &&
      prior.recipeVersion !== recipeVersion
    )
      tx.db
        .update(refresh)
        .set({ recipeVersion })
        .where(refreshScope(viewer))
        .run();
    if (upgrade || routeChanged) {
      const state = {
        viewerId: viewer,
        recipeVersion,
        routeIdentity: identity,
        routeGeneration: (prior?.routeGeneration ?? 0) + 1,
        after: '',
        sweeping: true,
      };
      tx.db
        .insert(refresh)
        .values(state)
        .onConflictDoUpdate({ target: refresh.viewerId, set: state })
        .run();
      // The sweep is durable; this marker also fences an already rendered response.
      tx.recordChange({
        kind: event,
        subjectKind: 'conversation',
        subjectId: 'attention-policy',
        data: {},
        requiresResnapshot: true,
      });
    }
    const key = jobKey(sweep, viewer);
    if (
      (upgrade || routeChanged || prior?.sweeping) &&
      !this.jobs.hasObligation(tx, key)
    )
      this.jobs.enqueue(tx, { type: sweep, key, payload: { viewer } });
  }

  reconcile(
    tx: DatabaseTransaction,
    changes: Parameters<ConversationProjectionObserver['reconcile']>[1],
  ) {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return;
    const byRow = new Map<string, Set<string>>();
    for (const { address, messageId, parents } of changes.growth ?? []) {
      const message = currentConversationMessage(tx.db, binding, messageId);
      if (message && !message.deleted) {
        growCoverage(tx, binding, messageId, parents);
        const members = byRow.get(address) ?? new Set<string>();
        members.add(messageId);
        byRow.set(address, members);
      }
    }
    for (const address of changes.retired) {
      const itemId = rowItemId(address);
      updateScope(tx, binding, itemId, [], new Set(), true);
      this.#withdraw(tx, binding.viewer, itemId, true);
      tx.db
        .delete(projections)
        .where(rowScope(projections, binding, itemId))
        .run();
    }
    for (const address of changes.reshaped)
      this.#withdraw(tx, binding.viewer, rowItemId(address), false);
    for (const address of changes.changed) {
      if (changes.retired.has(address)) continue;
      const itemId = rowItemId(address);
      const scope = captureScope(tx, this.properties, binding, itemId);
      updateScope(
        tx,
        binding,
        itemId,
        scope?.ids ?? [],
        byRow.get(address) ?? new Set(),
        changes.reshaped.has(address),
      );
      if (scope) {
        if (!this.actions.recordReplies(tx, binding, scope))
          this.#sync(tx, binding, scope);
      } else {
        tx.db
          .delete(projections)
          .where(rowScope(projections, binding, itemId))
          .run();
      }
      if (changes.asksChanged.has(address))
        this.#markLegacyInputChanged(tx, binding.viewer, itemId);
      this.#queue(
        tx,
        address,
        !changes.deferRefresh && !changes.placeMetadataOnly?.has(address),
      );
    }
  }

  admitNewMessages() {}
  project() {
    return {};
  }
  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, hold(sourceId));
  }

  historyFinished(tx: DatabaseTransaction) {
    this.jobs.unblock(tx, historyHold);
    this.seed(tx);
  }

  importantPlaceChanged(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    placeId: string,
    important: boolean,
  ) {
    if (
      currentConversationBinding(tx.db)?.sourceId !== binding.sourceId ||
      currentConversationBinding(tx.db)?.viewer !== binding.viewer
    )
      return false;
    if (!writeImportantPlace(tx, binding, placeId, important)) return false;
    const place = currentConversationPlace(tx.db, binding, placeId, 'opaque');
    if (place) this.profileScopeChanged(tx, binding, 'place', place.identifier);
    return true;
  }

  #markLegacyInputChanged(
    tx: DatabaseTransaction,
    viewer: string,
    itemId: string,
  ) {
    if (getModel(tx.db, viewer, itemId)?.recipeVersion !== 1) return;
    const manifest = getJudgment(tx.db, viewer, itemId)?.manifest;
    if (manifest && !manifest.normalizedInputsChanged)
      tx.db
        .update(judgments)
        .set({ manifest: { ...manifest, normalizedInputsChanged: true } })
        .where(judgmentScope(viewer, itemId))
        .run();
  }

  #legacySettled(
    db: ReadDatabase,
    result: NonNullable<ReturnType<typeof getModel>>,
    judgment: ReturnType<typeof getJudgment>,
    signals: ItemSignals,
  ) {
    return (
      result.recipeVersion === 1 &&
      !result.stale &&
      !judgment?.manifest?.normalizedInputsChanged &&
      judgment?.manifest?.askStamp?.checking !== true &&
      result.manifest.semantic === result.fingerprint &&
      askSetBasis(signals) === result.askSet &&
      Object.entries(signals.revisions).every(
        ([name, revision]) => result.manifest.revisions[name] === revision,
      ) &&
      this.properties.materialSnapshotAccessible(db, result.manifest.support, {
        lastKnown: true,
      })
    );
  }

  inputsChanged(tx: DatabaseTransaction, address: string) {
    const binding = currentConversationBinding(tx.db);
    if (binding)
      this.#markLegacyInputChanged(tx, binding.viewer, rowItemId(address));
    this.#queue(tx, address, false);
  }

  materialChanged(tx: DatabaseTransaction, ref: string) {
    const binding = currentConversationBinding(tx.db);
    if (!binding || ref.startsWith('conversation-row:')) return;
    const messageId = ref.startsWith('source-message:')
      ? ref.slice('source-message:'.length)
      : undefined;
    const affected = tx.db
      .selectDistinct({ itemId: edges.itemId })
      .from(edges)
      .where(
        and(eq(edges.viewerId, binding.viewer), eq(edges.materialRef, ref)),
      )
      .all();
    for (const { itemId } of affected) {
      const prior =
        messageId || ref.startsWith('source-activity:')
          ? getJudgment(tx.db, binding.viewer, itemId)
          : undefined;
      let changedWitness = false;
      if (messageId) {
        const witness = prior?.manifest?.citations?.[messageId];
        if (witness) {
          const current = currentConversationMessage(tx.db, binding, messageId);
          changedWitness =
            !current ||
            current.deleted ||
            messageWitness(current, witness.sensitivity) !== witness.digest;
        }
      } else if (ref.startsWith('source-activity:')) {
        changedWitness =
          prior?.manifest?.support.find((edge) => edge.materialRef === ref)
            ?.observedVersion !== this.properties.materialVersion(tx.db, ref);
      }
      if (changedWitness && prior?.why) {
        const matches = prior.why.matches.filter(
          ({ evidence }) =>
            !evidence.some(
              (entry) =>
                (entry.kind === 'message' && entry.id === messageId) ||
                (entry.kind === 'activity' &&
                  ref === 'source-activity:' + entry.id),
            ),
        );
        if (matches.length !== prior.why.matches.length) {
          // The result is still authorized. Hide an outdated witness immediately
          // without clearing the held value or discarding the paid model result.
          tx.db
            .update(judgments)
            .set({
              why: { ...prior.why, matches },
              state: 'stale',
              revision: prior.revision + 1,
            })
            .where(judgmentScope(binding.viewer, itemId))
            .run();
          this.#change(tx, itemId);
          this.database.beforeCommit(tx, () => {
            const scope = captureScope(tx, this.properties, binding, itemId);
            if (scope) this.#sync(tx, binding, scope);
          });
        }
      }
      this.#queue(tx, itemId.slice(2), false);
    }
  }

  materialLost(tx: DatabaseTransaction, refs: readonly string[]) {
    for (let start = 0; start < refs.length; start += 100) {
      const owners = tx.db
        .selectDistinct({ viewer: edges.viewerId, itemId: edges.itemId })
        .from(edges)
        .where(inArray(edges.materialRef, refs.slice(start, start + 100)))
        .all();
      const binding = currentConversationBinding(tx.db);
      const affected = new Set<string>();
      for (const { viewer, itemId } of owners) {
        this.#withdraw(tx, viewer, itemId, false);
        if (binding?.viewer === viewer) {
          affected.add(itemId);
          this.#queue(tx, itemId.slice(2), false);
        }
      }
      if (binding) {
        for (const { itemId } of tx.db
          .selectDistinct({ itemId: effectiveSupport.itemId })
          .from(effectiveSupport)
          .where(
            and(
              eq(effectiveSupport.viewerId, binding.viewer),
              eq(effectiveSupport.sourceId, binding.sourceId),
              inArray(
                effectiveSupport.materialRef,
                refs.slice(start, start + 100),
              ),
            ),
          )
          .all())
          affected.add(itemId);
        for (const itemId of affected)
          this.database.beforeCommit(tx, () => {
            const scope = captureScope(tx, this.properties, binding, itemId);
            if (scope) this.#sync(tx, binding, scope);
          });
      }
    }
  }

  #withdraw(
    tx: DatabaseTransaction,
    viewer: string,
    itemId: string,
    retire: boolean,
  ) {
    const prior = getJudgment(tx.db, viewer, itemId);
    if (retire)
      tx.db.delete(judgments).where(judgmentScope(viewer, itemId)).run();
    else if (prior?.state !== 'pending')
      tx.db
        .update(judgments)
        .set({
          state: 'pending',
          attention: null,
          importance: null,
          headline: null,
          why: null,
          manifest: null,
          modelRevision: null,
          computedAt: null,
        })
        .where(judgmentScope(viewer, itemId))
        .run();
    tx.db.delete(models).where(modelScope(viewer, itemId)).run();
    tx.db
      .delete(edges)
      .where(and(eq(edges.viewerId, viewer), eq(edges.itemId, itemId)))
      .run();
    if (prior?.state === 'set' || prior?.state === 'stale') {
      this.#change(tx, itemId, true);
      this.#observe(tx, 'withdrawn');
    }
  }

  #capture(tx: DatabaseTransaction, address: string) {
    const binding = currentConversationBinding(tx.db);
    const row = binding && currentConversationRow(tx.db, binding, address);
    if (!binding || !row) return;
    try {
      const snapshot = assemble(
        tx,
        this.properties,
        this.asks,
        this.options,
        binding,
        row,
      );
      if (snapshot)
        return {
          ...snapshot,
          binding,
          topology: row.born,
          itemId: rowItemId(address),
        };
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
    }
  }

  #priority(value: { attention: string; importance: string }, reply: boolean) {
    const { minBasePriority: min, maxBasePriority: max } = this.jobs.tuning;
    return reply
      ? max
      : value.attention === 'input'
        ? Math.max(min, max - 1)
        : value.importance === 'high'
          ? Math.min(max, min + 1)
          : min;
  }

  rebindInterrupted(tx: DatabaseTransaction, address: string, key: string) {
    const binding = currentConversationBinding(tx.db);
    const type = [model, bulkModel].find(
      (lane) => jobKey(lane, address) === key,
    );
    if (
      !type ||
      !binding ||
      !currentConversationRow(tx.db, binding, address) ||
      this.jobs.hasObligation(
        tx,
        jobKey(type === model ? bulkModel : model, address),
      )
    )
      return;
    return this.#modelQueue(
      tx,
      address,
      this.jobs.tuning.minBasePriority,
      type === model,
    );
  }

  #modelQueue(
    tx: DatabaseTransaction,
    address: string,
    priority: number,
    live: boolean,
    supersedesRoute = false,
  ) {
    const type = live ? model : bulkModel;
    const key = jobKey(type, address);
    const other = jobKey(live ? bulkModel : model, address);
    const seen = this.#requested.get(tx) ?? new Set<string>();
    if (seen.has(key)) return;
    if (live || supersedesRoute) this.jobs.retireUnclaimed(tx, other);
    // Within one route generation an in-flight call owns any refresh. A new
    // generation must create its own obligation: the old attempt cannot commit.
    if (!supersedesRoute && this.jobs.hasObligation(tx, other)) return;
    seen.add(key);
    this.#requested.set(tx, seen);
    return this.jobs.enqueue(tx, { type, key, payload: { address }, priority });
  }

  #judge(
    tx: DatabaseTransaction,
    address: string,
    trigger: number,
    acceptedAt: number,
    reply: boolean,
    live: boolean,
  ) {
    const current = this.#capture(tx, address);
    if (
      !current ||
      (current.signals.checking && !current.model.coverage.missingNormalized)
    )
      return;
    const {
      itemId,
      binding: { viewer },
      topology,
      signals,
    } = current;
    const { identity: route, setup, dispatchConfigured } = policyRoute(tx.db);
    const routeGeneration = getRefresh(tx.db, viewer)?.routeGeneration ?? 0;
    const input = recipeInput(defaultPolicy, signals);
    const recipe = ruleFingerprint(routeGeneration + ':' + route, signals);
    const prior = getJudgment(tx.db, viewer, itemId);
    const result = getModel(tx.db, viewer, itemId);
    const usable =
      !setup &&
      result &&
      result.policyVersion === defaultPolicy.version &&
      compatibleRecipe(result.recipeVersion) &&
      result.routeGeneration === routeGeneration &&
      result.routeIdentity === route &&
      result.topology === topology &&
      this.properties.materialSnapshotAccessible(
        tx.db,
        result.manifest.support,
        { lastKnown: true },
      );
    const settled =
      usable &&
      (result.recipeVersion === recipeVersion
        ? result.fingerprint === recipe && !result.stale
        : this.#legacySettled(tx.db, result, prior, signals));
    const carried = usable
      ? modelMatches(decisionsSchema.parse(result.decisions), result, signals)
      : [];
    const combined = combine(defaultPolicy, [
      ...evaluateFormal(defaultPolicy, signals),
      ...carried,
    ]);
    const support = [
      ...new Map(
        [
          ...current.support,
          ...(carried.length && result ? result.manifest.support : []),
        ].map((edge) => [edge.materialRef, edge]),
      ).values(),
    ];
    const state = carried.length && !settled ? 'stale' : 'set';
    const why = attentionWhy.parse({
      matches: combined.matches,
      corrections: null,
      checking: false,
      model: input.rules.map(({ id }) => ({
        ruleId: id,
        state: setup ? 'waiting for AI setup' : settled ? 'ready' : 'checking',
      })),
    });
    const citationSensitivity = new Map<string, WitnessSensitivity>();
    for (const { ruleId, evidence } of why.matches) {
      const trigger = defaultPolicy.rules.find(
        ({ id }) => id === ruleId,
      )!.trigger;
      const needed =
        trigger.kind === 'unstructured'
          ? 'content'
          : trigger.predicate === 'direct-mention'
            ? 'mentions'
            : 'author';
      for (const ref of evidence) {
        if (ref.kind !== 'message' || !current.messages.has(ref.id)) continue;
        const prior = citationSensitivity.get(ref.id);
        if (
          !prior ||
          witnessSensitivity.indexOf(prior) < witnessSensitivity.indexOf(needed)
        )
          citationSensitivity.set(ref.id, needed);
      }
    }
    const citations = Object.fromEntries(
      [...citationSensitivity].map(([id, sensitivity]) => [
        id,
        {
          sensitivity,
          digest: messageWitness(current.messages.get(id)!, sensitivity),
        },
      ]),
    );
    const manifest = inputManifest.parse({
      support,
      revisions: { ...signals.revisions, ...current.versions },
      semantic: recipe,
      normalizedInputsChanged: prior?.manifest?.normalizedInputsChanged,
      askStamp: askStamp(current.admittedAsks),
      citations,
    });
    const changed =
      prior?.state !== state ||
      prior.attention !== combined.attention ||
      prior.importance !== combined.importance ||
      prior.headline !== combined.headline ||
      digest(prior.why) !== digest(why);
    const next = {
      viewerId: viewer,
      itemId,
      topology,
      policyVersion: defaultPolicy.version,
      routeGeneration,
      acceptedTrigger: Math.max(prior?.acceptedTrigger ?? 0, trigger),
      revision: (prior?.revision ?? 0) + Number(changed),
      state,
      attention: combined.attention,
      importance: combined.importance,
      headline: combined.headline,
      why,
      manifest,
      modelRevision: carried.length && result ? result.revision : null,
      computedAt:
        changed || !prior?.computedAt ? this.options.now() : prior.computedAt,
    } as const;
    tx.db
      .insert(judgments)
      .values(next)
      .onConflictDoUpdate({
        target: [judgments.viewerId, judgments.itemId],
        set: next,
      })
      .run();
    this.#basis(tx, viewer, itemId, 'judgment', support);
    const scope = captureScope(tx, this.properties, current.binding, itemId);
    if (scope) this.#sync(tx, current.binding, scope);
    if (changed) {
      this.#observe(
        tx,
        setup ? 'formal-setup' : 'formal-published',
        this.options.now() - acceptedAt,
      );
    }
    if (
      !settled &&
      !current.model.coverage.missingNormalized &&
      dispatchConfigured &&
      signals.asks !== null &&
      prior?.manifest?.semantic !== recipe
    ) {
      this.jobs.wakeChangedModelInput(
        tx,
        jobKey(bulkModel, address),
        jobKey(model, address),
      );
      if (!this.jobs.hasObligation(tx, jobKey(bulkModel, address)))
        this.jobs.wakeChangedModelInput(tx, jobKey(model, address));
      this.#modelQueue(
        tx,
        address,
        this.#priority(combined, reply),
        live,
        !prior?.manifest ||
          prior.routeGeneration !== routeGeneration ||
          prior.policyVersion !== defaultPolicy.version,
      );
    }
  }

  async #unstructured(job: JobContext, address: string, live: boolean) {
    const current = this.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, job.job)) return;
      const snapshot = this.#capture(tx, address);
      if (!snapshot || snapshot.model.coverage.missingNormalized) return;
      if (!live && currentConversationHistoryImport(tx.db))
        return { hold: historyHold };
      if (snapshot.signals.checking) return { hold: checkingHold(address) };
      if (!snapshot.binding.dispatchAllowed(tx.db))
        return { hold: hold(snapshot.binding.sourceId) };
      const generation =
        getRefresh(tx.db, snapshot.binding.viewer)?.routeGeneration ?? 0;
      const judgment = getJudgment(
        tx.db,
        snapshot.binding.viewer,
        snapshot.itemId,
      );
      // An unblock may wake a previous lane before the readiness sweep gets
      // here. Formal recomputation owns the first request for the new route.
      if (
        judgment?.routeGeneration !== generation ||
        judgment.policyVersion !== defaultPolicy.version
      )
        return;
      const { identity: route, setup } = policyRoute(tx.db);
      const selected = resolveTask(tx.db, task);
      if (setup || selected.status !== 'ready')
        return { hold: blockedRoute(task) };
      const pin = findPin(tx.db, job.job);
      if (pin && pin.revisionId !== selected.revision.id)
        return { reselect: true as const };
      // All ask rules require admitted asks, and neither absence-based item
      // rule can be used while that upstream projection is unknown.
      if (snapshot.signals.asks === null)
        return { hold: checkingHold(address) };
      const input = recipeInput(defaultPolicy, snapshot.signals);
      const recipe = ruleFingerprint(
        generation + ':' + route,
        snapshot.signals,
      );
      if (judgment.manifest?.semantic !== recipe) {
        this.#queue(tx, address, live);
        return;
      }
      const prior = getModel(tx.db, snapshot.binding.viewer, snapshot.itemId);
      if (
        prior &&
        (prior.recipeVersion === recipeVersion
          ? prior.fingerprint === recipe && !prior.stale
          : this.#legacySettled(tx.db, prior, judgment, snapshot.signals)) &&
        prior.policyVersion === defaultPolicy.version &&
        prior.routeGeneration === generation &&
        prior.routeIdentity === route &&
        prior.topology === snapshot.topology &&
        this.properties.materialSnapshotAccessible(
          tx.db,
          prior.manifest.support,
          { lastKnown: true },
        )
      )
        return;
      return { ...snapshot, input, recipe, route, generation };
    });
    if (!current || 'reselect' in current) {
      job.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        },
        () => (current ? continueWith({ address }) : undefined),
      );
      return;
    }
    if ('hold' in current) {
      this.options.onOutcome?.(
        current.hold === blockedRoute(task) &&
          this.database.read((db) => policyRoute(db).setup)
          ? 'model-setup'
          : 'model-held',
      );
      return blocked(current.hold);
    }
    const {
      input,
      recipe,
      route,
      generation,
      signals,
      topology,
      binding,
      itemId,
      recipeSupport,
    } = current;
    const recipeIsCurrent = (db: ReadDatabase) =>
      getJudgment(db, binding.viewer, itemId)?.manifest?.semantic === recipe &&
      this.asks.judgmentBasis(db, binding, address) === current.askBasis &&
      modelBodiesCurrent(db, binding, address, current.model);
    const guards: ModelGuards = {
      inputFingerprint: ruleFingerprint('', signals),
      accessIntact: (db) =>
        currentConversationBinding(db)?.viewer === binding.viewer &&
        currentConversationBinding(db)?.sourceId === binding.sourceId &&
        currentConversationRow(db, binding, address)?.born === topology &&
        this.properties.materialSnapshotAccessible(db, recipeSupport, {
          lastKnown: true,
        }),
      notSuperseded: (db) =>
        policyRoute(db).identity === route &&
        getRefresh(db, binding.viewer)?.routeGeneration === generation &&
        getJudgment(db, binding.viewer, itemId)?.policyVersion ===
          defaultPolicy.version &&
        recipeIsCurrent(db) &&
        (getModel(db, binding.viewer, itemId)?.acceptedSequence ?? -1) <=
          job.job.lastTriggerSeq,
      inputsUnchanged: (db) =>
        recipeIsCurrent(db) &&
        this.properties.materialSnapshotCurrent(db, recipeSupport),
      dispatchBlock: (db) => {
        if (!binding.dispatchAllowed(db)) return hold(binding.sourceId);
        if (!live && currentConversationHistoryImport(db)) return historyHold;
        if (resolveTask(db, task).status !== 'ready') return blockedRoute(task);
        const marker = this.properties.readValue(
          db,
          { itemKind: 'conversation', itemId },
          'asksChecking',
        );
        return marker.state === 'set' && marker.value === true
          ? checkingHold(address)
          : undefined;
      },
    };
    const result = await this.options.generate(
      job,
      prompt(input),
      decisionsSchema,
      guards,
      { address },
      (value) => validMatrix(value, input),
    );
    if (result.kind !== 'result')
      return result.kind === 'finished' ? undefined : result;
    const valid = decisionsSchema.parse(result.value);
    if (!validMatrix(valid, input))
      throw new Error('Invalid attention rules matrix');
    const published = job.commitIfCurrent(guards, (tx) => {
      const admitted = this.#capture(tx, address);
      if (
        !admitted ||
        admitted.model.coverage.missingNormalized ||
        ruleFingerprint(generation + ':' + route, admitted.signals) !==
          recipe ||
        admitted.askBasis !== current.askBasis ||
        !validMatrix(valid, recipeInput(defaultPolicy, admitted.signals))
      )
        return;
      const previous = getModel(tx.db, binding.viewer, itemId);
      const next = {
        viewerId: binding.viewer,
        itemId,
        topology,
        policyVersion: defaultPolicy.version,
        acceptedSequence: job.job.lastTriggerSeq,
        revision: (previous?.revision ?? 0) + 1,
        recipeVersion,
        fingerprint: recipe,
        askSet: askSetBasis(signals),
        askBases: captureAskBases(signals),
        witnesses: witnesses(signals),
        manifest: inputManifest.parse({
          support: recipeSupport,
          revisions: signals.revisions,
          semantic: recipe,
          coverage: current.model.coverage,
          messagesRead: current.model.messagesRead,
          witnessContinuity: Object.fromEntries(
            current.model.messagesRead.flatMap(({ id }) => {
              const stamp = signals.modelInput?.witnessContinuity.get(id);
              return stamp ? [[id, stamp]] : [];
            }),
          ),
        }),
        decisions: valid,
        stale: false,
        routeGeneration: generation,
        routeIdentity: route,
        ...result.provenance,
        completedAt: this.options.now(),
      };
      tx.db
        .insert(models)
        .values(next)
        .onConflictDoUpdate({
          target: [models.viewerId, models.itemId],
          set: next,
        })
        .run();
      this.#basis(tx, binding.viewer, itemId, 'model', recipeSupport);
      this.#queue(tx, address, live);
    });
    this.options.onOutcome?.(published);
  }
}

function viewAttentionRow(
  db: ReadDatabase,
  binding: ConversationBinding,
  itemId: string,
) {
  return db
    .select()
    .from(projections)
    .where(rowScope(projections, binding, itemId))
    .get();
}

function projectViewAttention(
  db: ReadDatabase,
  binding: ConversationBinding,
  row: Pick<
    NonNullable<ReturnType<typeof viewAttentionRow>>,
    'detail' | 'routeGeneration' | 'oldestAskSince'
  >,
) {
  const current =
    row.routeGeneration ===
    (getRefresh(db, binding.viewer)?.routeGeneration ?? 0);
  return {
    detail: row.detail,
    // Choice coverage is still effective during a route change, but cannot
    // make the old policy judgment usable for view operations.
    current,
    oldestAskSince: row.oldestAskSince,
  };
}

export function readViewAttention(
  db: ReadDatabase,
  binding: ConversationBinding,
  itemId: string,
) {
  const row = viewAttentionRow(db, binding, itemId);
  if (row && materialSnapshotAccessible(db, row.support, { lastKnown: true }))
    return projectViewAttention(db, binding, row);
}

export function* readViewAttentionSteps(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  itemId: string,
): Generator<void, ReturnType<typeof readViewAttention>> {
  const row = db()
    .select({
      detail: sql<string>`${projections.detail}`,
      support: sql<string>`${projections.support}`,
      routeGeneration: projections.routeGeneration,
      oldestAskSince: projections.oldestAskSince,
    })
    .from(projections)
    .where(rowScope(projections, binding, itemId))
    .get();
  yield;
  if (!row) return;
  const support = (yield* decodeReadJson(row.support)) as MaterialEvidence[];
  for (const edge of support) {
    if (!materialSnapshotAccessible(db(), [edge], { lastKnown: true })) return;
    yield;
  }
  const detail = (yield* decodeReadJson(row.detail)) as NonNullable<
    ReturnType<typeof viewAttentionRow>
  >['detail'];
  return projectViewAttention(db(), binding, { ...row, detail });
}
