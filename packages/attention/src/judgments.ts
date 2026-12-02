import * as z from 'zod';
import { and, asc, eq, inArray } from 'drizzle-orm';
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
  attentionValue,
  attentionWhy,
  type AttentionTodo,
  type ConversationAsks,
  type ItemAttention,
} from '@accomplice/contract';
import {
  captureConversationPermission,
  currentConversationBinding,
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
import type { Attention } from './asks/coordinator.js';
import { effective } from './effective.js';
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
  const profile = configuration.routes.find(
    (route) => route.task === task,
  )?.profileId;
  const revision = configuration.revisions.find(
    (row) => row.profileId === profile,
  );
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
  ): readonly string[];
  prepare(tx: DatabaseTransaction, viewer: string): boolean;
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

export class AttentionJudgments implements ConversationProjectionObserver {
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
          if (!binding || !row?.[name] || !row.manifest)
            return {
              state: 'pending',
              pendingReason: 'never-computed',
              stale: false,
              provenance: null,
            };
          return {
            state: 'set',
            value: row[name],
            stale:
              row.state === 'stale' ||
              row.policyVersion !== defaultPolicy.version ||
              row.routeGeneration !==
                (getRefresh(db, binding.viewer)?.routeGeneration ?? 0),
            provenance: {
              origin: 'rule',
              details: {
                ruleId: defaultPolicyKey,
                ruleVersion: row.policyVersion,
              },
              computedAt: row.computedAt,
              valueVersion: row.revision,
              support: row.manifest.support.map((entry) => ({
                ...entry,
                role: 'direct',
                contentVersion: null,
              })),
            },
          };
        },
      );
    }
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
            const page = tx.db
              .select()
              .from(backlog)
              .orderBy(asc(backlog.acceptedAt), asc(backlog.address))
              .limit(drainPage)
              .all();
            for (const { address, acceptedAt } of page) {
              tx.db.delete(backlog).where(eq(backlog.address, address)).run();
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
            if (
              !binding ||
              !cursor?.sweeping ||
              !this.options.prepare(tx, viewer)
            )
              return;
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
    const value = this.asks.project(tx, address).asks;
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
  }

  #observe(tx: DatabaseTransaction, status: string, duration?: number) {
    this.database.afterCommit(tx, () =>
      this.options.onOutcome?.(status, duration),
    );
  }

  #change(tx: DatabaseTransaction, itemId: string, withdrawal = false) {
    tx.recordChange({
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
      if (!seen.has(drainKey)) {
        seen.add(drainKey);
        if (!this.jobs.hasObligation(tx, drainKey))
          this.jobs.enqueue(tx, { type: drain, key: drainKey, payload: {} });
      }
      return;
    }
    this.jobs.enqueue(tx, {
      type,
      key,
      payload: { address, acceptedAt: this.options.now(), reply },
    });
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

  #read(tx: DatabaseTransaction, binding: ConversationBinding, itemId: string) {
    const row = currentConversationRow(tx.db, binding, itemId.slice(2));
    if (!row) return;
    try {
      captureConversationPermission(tx, this.properties, binding, row);
    } catch (error) {
      if (error instanceof PropertyAccessError) return;
      throw error;
    }
    const admitted = this.asks.project(tx, itemId.slice(2)).asks;
    const ranked = outstanding(admitted);
    const topAsk = ranked[0] ?? null;
    const oldestAskSince = ranked.reduce<number | null>(
      (oldest, ask) => Math.min(oldest ?? ask.since, ask.since),
      null,
    );
    const stored = this.#permitted(tx.db, binding, itemId);
    const generation = getRefresh(tx.db, binding.viewer)?.routeGeneration ?? 0;
    const detail: ItemAttention =
      stored?.attention && stored.importance && stored.headline && stored.why
        ? {
            itemId,
            topAsk,
            ...effective({
              attention: stored.attention,
              importance: stored.importance,
            }),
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
        : { itemId, topAsk, state: 'pending', checking: false };
    return { detail, oldestAskSince };
  }

  read(tx: DatabaseTransaction, itemId: string) {
    const binding = currentConversationBinding(tx.db);
    return binding && this.#read(tx, binding, itemId)?.detail;
  }

  todo(tx: DatabaseTransaction): AttentionTodo {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return { items: [] };
    const items = tx.db
      .select({ itemId: judgments.itemId })
      .from(judgments)
      .where(
        and(
          eq(judgments.viewerId, binding.viewer),
          eq(judgments.attention, 'input'),
        ),
      )
      .orderBy(judgments.itemId)
      .all()
      .flatMap(({ itemId }) => {
        const current = this.#read(tx, binding, itemId);
        const item =
          current && todoMember(current.detail, current.oldestAskSince);
        return item ? [item] : [];
      });
    return { items };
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
    const routeChanged =
      !prior ||
      prior.routeIdentity !== identity ||
      prior.recipeVersion !== recipeVersion;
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
    for (const address of changes.retired)
      this.#withdraw(tx, binding.viewer, rowItemId(address), true);
    for (const address of changes.reshaped)
      this.#withdraw(tx, binding.viewer, rowItemId(address), false);
    for (const address of changes.changed)
      if (!changes.retired.has(address))
        this.#queue(
          tx,
          address,
          !changes.deferRefresh && !changes.placeMetadataOnly?.has(address),
        );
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
    if (place)
      for (const address of this.options.placeRows(
        tx.db,
        binding,
        place.identifier,
      ))
        this.#queue(tx, address);
    return true;
  }

  inputsChanged(tx: DatabaseTransaction, address: string) {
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
      for (const { viewer, itemId } of owners) {
        this.#withdraw(tx, viewer, itemId, false);
        // One lost input, such as a participant's profile, can support every
        // row. Recomputing them is background work, not the user's live reply:
        // in the live class they run ahead of everything else until done.
        if (binding?.viewer === viewer) this.#queue(tx, itemId.slice(2), false);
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
    this.jobs.enqueue(tx, { type, key, payload: { address }, priority });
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
    if (!current || current.signals.checking) return;
    const {
      itemId,
      binding: { viewer },
      topology,
      signals,
    } = current;
    const { identity: route, setup } = policyRoute(tx.db);
    const routeGeneration = getRefresh(tx.db, viewer)?.routeGeneration ?? 0;
    const input = recipeInput(defaultPolicy, signals);
    const recipe = fingerprint(
      defaultPolicy,
      routeGeneration + ':' + route,
      input,
    );
    const prior = getJudgment(tx.db, viewer, itemId);
    const result = getModel(tx.db, viewer, itemId);
    const usable =
      !setup &&
      result &&
      result.policyVersion === defaultPolicy.version &&
      result.recipeVersion === recipeVersion &&
      result.routeGeneration === routeGeneration &&
      result.routeIdentity === route &&
      result.topology === topology &&
      this.properties.materialSnapshotAccessible(
        tx.db,
        result.manifest.support,
        { lastKnown: true },
      );
    const settled = usable && result.fingerprint === recipe && !result.stale;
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
    if (changed) {
      for (const name of ['attention', 'importance'] as const)
        if (prior?.[name] !== combined[name])
          tx.recordChange({
            kind: 'property.changed',
            subjectKind: 'conversation',
            subjectId: itemId,
            data: { name },
            viewHints: [],
          });
      this.#change(tx, itemId);
      this.#observe(
        tx,
        setup ? 'formal-setup' : 'formal-published',
        this.options.now() - acceptedAt,
      );
    }
    if (
      !settled &&
      (setup || signals.asks !== null) &&
      prior?.manifest?.semantic !== recipe
    )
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

  async #unstructured(job: JobContext, address: string, live: boolean) {
    const current = this.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, job.job)) return;
      if (!live && currentConversationHistoryImport(tx.db))
        return { hold: historyHold };
      const snapshot = this.#capture(tx, address);
      if (!snapshot) return;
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
      const recipe = fingerprint(
        defaultPolicy,
        generation + ':' + route,
        input,
      );
      const prior = getModel(tx.db, snapshot.binding.viewer, snapshot.itemId);
      if (
        prior?.fingerprint === recipe &&
        !prior.stale &&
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
    const guards: ModelGuards = {
      accessIntact: (db) =>
        currentConversationBinding(db)?.viewer === binding.viewer &&
        currentConversationRow(db, binding, address)?.born === topology &&
        this.properties.materialSnapshotAccessible(db, recipeSupport, {
          lastKnown: true,
        }),
      notSuperseded: (db) =>
        policyRoute(db).identity === route &&
        getRefresh(db, binding.viewer)?.routeGeneration === generation &&
        (getModel(db, binding.viewer, itemId)?.acceptedSequence ?? -1) <=
          job.job.lastTriggerSeq,
      inputsUnchanged: (db) =>
        getJudgment(db, binding.viewer, itemId)?.manifest?.semantic ===
          recipe && this.properties.materialSnapshotCurrent(db, recipeSupport),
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
    const visible = new Set(input.messages.map(({ id }) => id));
    const published = job.commitIfCurrent(guards, (tx) => {
      const admitted = this.#capture(tx, address);
      if (!admitted) return;
      const readable = new Set(admitted.signals.messages.map(({ id }) => id));
      const decisions = {
        decisions: valid.decisions.map((decision) => ({
          ...decision,
          messageIds: [
            ...new Set(
              decision.messageIds.filter(
                (id) => visible.has(id) && readable.has(id),
              ),
            ),
          ].sort(),
        })),
      };
      const previous = getModel(tx.db, binding.viewer, itemId);
      const exact =
        fingerprint(
          defaultPolicy,
          generation + ':' + route,
          recipeInput(defaultPolicy, admitted.signals),
        ) === recipe;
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
        }),
        decisions,
        stale: !exact,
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
      if (!exact)
        this.#modelQueue(tx, address, this.jobs.tuning.minBasePriority, live);
    });
    this.options.onOutcome?.(published);
  }
}
