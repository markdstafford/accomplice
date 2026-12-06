import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import {
  readSlackSource,
  placeAccessEvidence,
  slackModelOpen,
  evidenceMaterial,
  sourceEvidence,
  sourceMessages,
  sourcePlaces,
  type CommonRecords,
  type RecordIdentity,
  type RecordProjectionChange,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import { z } from 'zod';
import {
  blocked,
  continueWith,
  defer,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { merge, split, type JoinEvidence } from './identity/mutations.js';
import {
  captureProof,
  currentGroupingFact,
  groupingFact,
  messageRef,
  messageIdOf,
  InvalidConversationOperation,
} from './identity/proof.js';
import {
  activeEdges,
  conversationEvents,
  recordOperation,
  type StoredMessage,
} from './identity/storage.js';
import {
  createLink,
  maintainLinks,
  retireLinkProof,
  visibleLinks,
  type LinkInput,
} from './links/links.js';
import { OutcomeGrouping } from './grouping/writer.js';
import type { GroupingJudge, GroupingVectors } from './grouping/ports.js';
import { Maintenance } from './maintenance.js';
import {
  conversationHistory,
  conversationHistoryMembers,
  conversationMembership,
  conversationReplay,
  conversationLiveReplies as liveReplies,
  conversationModelBacklog as modelBacklog,
  conversationStructuralCheckpoint as structuralCheckpoint,
} from './schema/conversations.js';
import { conversationHistoryPageDebt as historyDebt } from './schema/replay.js';
import { placeKey, compareKey } from './units/partition.js';
import {
  authorKey,
  ConversationProperties,
  summary,
  type AuthorLookup,
} from './visibility/properties.js';
import {
  destinations,
  captureRetainedGeneration,
  commitReplay,
  prepareReplay,
  prepareReplaySnapshot,
  preparedBaseCurrent,
  project,
  projectSuffix,
  projectionLedgerHead,
  projectionPosition,
  replayNeedsHydration,
  actionPosition,
  type Row,
  type ProjectionChanges,
  type ReplayPreparation,
  type VisibleRowTransfer,
  type VisibleGrowth,
} from './visibility/replay.js';
import {
  abandonReplayBuild,
  acknowledgeReplayTransition,
  activeReplayBuild,
  advanceReplayActionPosition,
  addressedReplayStructureReady,
  beginReplayBuild,
  commitReplayPage,
  invalidateReplayAuthority,
  nextReplayTransition,
  promoteReplayBuild,
  reclaimAbandonedReplay,
  reclaimOldReplayIntervals,
  replayAuthority,
  replayBuildCurrent,
  replayGrowth,
  readLegacyMarker,
  registerRetainedGeneration,
  viewerHead,
  type ReplayTransition,
} from './visibility/replay-store.js';
import { GeneratedJobs, type GeneratedOptions } from './generated/jobs.js';
import {
  normalizeReplayKey,
  operationPartsReady,
  registerOperationConversion,
  scheduleOperationConversion,
} from './visibility/operation-parts.js';
import { generatedProjection } from './generated/projection.js';
import {
  currentConversationBinding,
  currentConversationHistoryImport as importing,
  currentConversationHistoryAccepting as acceptingHistory,
  holdConversationHistoryModels,
  conversationHistoryModelHold as importInProgress,
  conversationLiveReplyHold,
  currentConversationPage,
  conversationProjectionHold,
  currentConversationMessages,
  currentConversationRow,
  currentConversationAddress,
  currentConversationMessage,
  conversationMessageAuthor,
  projectedRetirementDestinations,
  projectedScopeLookup,
  projectedConversationScope,
  actionScopeCovered,
  actionScopeThrough,
  type ActionScopeTarget,
  type ConversationBinding,
} from './visibility/read-port.js';
import {
  closeCut,
  cutCapacity,
  cutWindowMs,
  finishCut,
  refreshCut,
  replayNormalizationHold,
  requestCut,
} from './visibility/cuts.js';
import type { ReplayStagePlanner } from './visibility/staged-plan.js';

export interface ConversationScope {
  readonly address: string;
  readonly messageIds: readonly string[];
}

export class ConversationUnavailable extends Error {
  constructor() {
    super('Conversation projection unavailable');
  }
}

const refresh = 'conversations.refresh';
const refreshKey = refresh + ':installation';
const refreshObligation = { type: refresh, key: refreshKey, payload: {} };
// Let the import's final receipts and immediate Originals requests settle.
const historyFrontierHold = (sourceId: string) =>
  'conversation-history-frontier:' + sourceId;
type HistoryPageIdentity = {
  viewer: string;
  sourceId: string;
  pageId: string;
  checkpoint: number;
};
const importQuietMs = 2_000;
const replyType = 'conversations.live-reply';
const replyObligation = {
  type: replyType,
  key: replyType + ':installation',
  payload: {},
};
const replySeed = 'conversation-live-reply-seed';
const replyFrontier = 'conversation-live-reply-frontier';
const models = 'conversations.model-drain';
const modelObligation = {
  type: models,
  key: models + ':installation',
  payload: {},
};
const nextOwnReply = (db: ReadDatabase) =>
  db
    .select()
    .from(liveReplies)
    .orderBy(liveReplies.sequence, liveReplies.messageId)
    .limit(1)
    .get();
const guards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};

export interface AcceptedConversationMessage {
  id: string;
  change: 'new' | 'edited' | 'deleted' | 'access-changed';
  replyContentChanged: boolean;
  live: boolean;
}

/** Service composition port. Consumers never receive a saved address redirect. */
export interface ConversationProjectionObserver {
  /** Browse can consume the first import prefix without admitting model work. */
  observeImportPrefix?: boolean;
  reconcileStructure?: ConversationProjectionObserver['reconcile'];
  reconcileModel?: ConversationProjectionObserver['reconcile'];
  modelCutReady?(tx: DatabaseTransaction): void;
  reconcile(
    tx: DatabaseTransaction,
    changes: {
      changed: ReadonlySet<string>;
      asksChanged: ReadonlySet<string>;
      retired: ReadonlySet<string>;
      reshaped: ReadonlySet<string>;
      permissions: ReadonlySet<string>;
      /** Rows touched only because the source place record was edited. */
      placeMetadataOnly?: ReadonlySet<string>;
      deferRefresh?: boolean;
      background?: boolean;
      transfers?: readonly VisibleRowTransfer[];
      acceptedMessages?: readonly AcceptedConversationMessage[];
      growth?: readonly VisibleGrowth[];
    },
  ): void;
  admitNewMessages(
    tx: DatabaseTransaction,
    messages: ReadonlySet<string>,
    reshaped: ReadonlySet<string>,
  ): void;
  project(tx: DatabaseTransaction, address: string): Record<string, unknown>;
  projectAsks?(
    tx: DatabaseTransaction,
    address: string,
  ): Record<string, unknown>;
  wakeSource(tx: DatabaseTransaction, sourceId: string): void;
  seed(tx: DatabaseTransaction): void;
}

export class Conversations {
  readonly #maintenance;
  readonly #projection;
  readonly grouping?: OutcomeGrouping;
  readonly #generated?: GeneratedJobs;
  #observers: ConversationProjectionObserver[] = [];
  #structuralConsumers = new Set<string>();
  #modelObservers = new Map<string, ConversationProjectionObserver>();
  #actionFrontierListeners = new Set<() => void>();

  observeProjection(name: string, observer: ConversationProjectionObserver) {
    if (
      !this.#generated ||
      this.#observers.includes(observer) ||
      name === '' ||
      name === 'generated' ||
      this.#modelObservers.has(name) ||
      this.#structuralConsumers.has(name)
    )
      throw new Error('Expected a new observer on the generated projection');
    this.#observers.push(observer);
    if (!observer.observeImportPrefix) this.#modelObservers.set(name, observer);
    if (observer.observeImportPrefix || observer.reconcileStructure)
      this.#structuralConsumers.add(name);
  }

  prepareProjection(tx: DatabaseTransaction, viewer: string) {
    return this.prepareActionScope(tx, viewer);
  }

  /** Read/structural readiness must not inherit model-release policy. */
  prepareModelProjection(tx: DatabaseTransaction, viewer: string) {
    return (
      !holdConversationHistoryModels(tx.db) &&
      this.prepareProjection(tx, viewer)
    );
  }

  prepareActionScope(
    tx: DatabaseTransaction,
    viewer: string,
    target?: ActionScopeTarget,
  ) {
    return this.#actionScopeReady(tx.db, viewer, target);
  }

  #actionScopeReady(
    db: ReadDatabase,
    viewer: string,
    target?: ActionScopeTarget,
  ) {
    if (!this.#maintenance.state(db)?.seeded) return false;
    const binding = currentConversationBinding(db);
    if (!binding || binding.viewer !== viewer) return false;
    const position = actionPosition(db, viewer);
    if (position === projectionLedgerHead(db)) return true;
    if (!target) return false;
    if (actionScopeCovered(db, binding, position, target)) return true;
    // A promoted coherent root may still be draining structural changes.
    // Do not wait for unrelated rows once the direct request's effects have
    // been acknowledged. Undo and retired aliases use the normal frontier.
    if (target.messages?.length || !target.addresses.length) return false;
    const head = viewerHead(db, viewer);
    return !!(
      head?.sourceId === binding.sourceId &&
      head.position > position &&
      target.addresses.every((address) =>
        currentConversationRow(db, binding, address),
      ) &&
      actionScopeCovered(db, binding, head.position, target) &&
      addressedReplayStructureReady(db, head, target.addresses)
    );
  }

  /** Capture a warm outstanding checkpoint inside the failed action's
   * transaction. Unknown or presently withdrawn addresses don't get a wait. */
  pendingActionScope(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    target: ActionScopeTarget,
  ) {
    const { db } = tx;
    if (!this.stagePlanner || !target.addresses.length) return;
    const head = viewerHead(db, binding.viewer);
    if (
      head?.sourceId !== binding.sourceId ||
      (!head.serving && !head.retainsLegacy)
    )
      return;
    const cut = refreshCut(db, binding);
    if (
      target.addresses.some(
        (address) =>
          projectedConversationScope(db, binding, address).kind === 'not_found',
      )
    )
      return;
    const dirty = actionScopeThrough(db, binding, head.actionPosition, target);
    const through = Math.max(dirty ?? 0, head.position);
    if (head.actionPosition >= through) return;
    if (cut?.target == null) {
      // A live waiter can pull in an open cut's deadline; refresh still
      // owns reducing and publishing that fixed cut.
      requestCut(
        tx,
        binding,
        Math.max(cut?.queuedThrough ?? 0, through),
        this.now(),
      );
      this.jobs.enqueueAt(
        tx,
        {
          ...refreshObligation,
          priority: this.jobs.tuning.maxBasePriority,
        },
        this.now(),
      );
    }
    return {
      viewer: binding.viewer,
      sourceId: binding.sourceId,
      target,
      through,
    };
  }

  /** The caller has released the action transaction and has not acquired a
   * response publication permit. A covering commit supplies the wake. */
  async waitForActionScope(
    request: NonNullable<ReturnType<Conversations['pendingActionScope']>>,
    signal: AbortSignal,
  ): Promise<boolean> {
    return this.#waitForProjection((db) => {
      const binding = currentConversationBinding(db);
      if (
        binding?.viewer !== request.viewer ||
        binding.sourceId !== request.sourceId ||
        request.target.addresses.some(
          (address) =>
            projectedConversationScope(db, binding, address).kind ===
            'not_found',
        )
      )
        return 'obsolete';
      return this.#actionScopeReady(db, request.viewer, request.target) ||
        actionPosition(db, request.viewer) >= request.through
        ? 'ready'
        : 'wait';
    }, signal);
  }

  /** Detail and topic reads used to materialize live placement in the read
   * transaction. Request the already committed cut instead. Bulk import
   * reads deliberately keep using the current authorized prefix. */
  async waitForLiveProjection(signal: AbortSignal): Promise<void> {
    if (!this.stagePlanner || signal.aborted) return;
    const pending = this.db.read((db) => {
      const binding = currentConversationBinding(db);
      if (
        !binding ||
        acceptingHistory(db) ||
        !this.#maintenance.state(db)?.seeded
      )
        return;
      const through = projectionLedgerHead(db);
      const head = viewerHead(db, binding.viewer);
      if (
        (!through && !head) ||
        (head?.sourceId === binding.sourceId &&
          head.actionPosition >= through &&
          head.authority === replayAuthority(db, binding.sourceId))
      )
        return;
      return { binding, through };
    });
    if (!pending) return;
    const { binding, through } = pending;
    this.db.transaction((tx) => {
      const cut = refreshCut(tx.db, binding);
      if (cut?.target == null) {
        requestCut(tx, binding, through, this.now());
        this.jobs.enqueueAt(tx, refreshObligation, this.now());
      }
    });
    await this.#waitForProjection((db) => {
      const current = currentConversationBinding(db);
      if (
        current?.viewer !== binding.viewer ||
        current.sourceId !== binding.sourceId ||
        acceptingHistory(db)
      )
        return 'obsolete';
      const head = viewerHead(db, binding.viewer);
      return head?.sourceId === binding.sourceId &&
        head.authority === replayAuthority(db, binding.sourceId) &&
        head.actionPosition >= through
        ? 'ready'
        : 'wait';
    }, signal);
  }

  #waitForProjection(
    state: (db: ReadDatabase) => 'ready' | 'wait' | 'obsolete',
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    const deadline = AbortSignal.timeout(2_000);
    return new Promise((resolve, reject) => {
      const releasePriority = this.jobs.prioritizeInteractive([
        refreshKey,
        normalizeReplayKey,
      ]);
      const cleanup = () => {
        unsubscribe();
        releasePriority();
        this.#actionFrontierListeners.delete(check);
        deadline.removeEventListener('abort', stop);
        signal.removeEventListener('abort', stop);
      };
      const finish = (ready: boolean) => {
        cleanup();
        resolve(ready);
      };
      const stop = () => finish(false);
      const check = () => {
        try {
          const status = this.db.read(state);
          if (status !== 'wait') finish(status === 'ready');
        } catch (error) {
          cleanup();
          reject(error);
        }
      };
      const unsubscribe = this.db.changeLog.subscribe(check);
      this.#actionFrontierListeners.add(check);
      deadline.addEventListener('abort', stop, { once: true });
      signal.addEventListener('abort', stop, { once: true });
      check();
    });
  }

  readonly #generation = new WeakMap<
    DatabaseTransaction,
    {
      topology: boolean;
      messages: Set<string>;
      askMessages: Set<string>;
      newMessages: Set<string>;
      acceptedMessages: Map<string, AcceptedConversationMessage>;
      authors: Map<string, RecordIdentity>;
      places: Map<string, RecordIdentity>;
      permissions: Set<string>;
    }
  >();
  readonly #dirty = new WeakSet<DatabaseTransaction>();
  readonly #releaseModels = new WeakSet<DatabaseTransaction>();
  constructor(
    private db: ApplicationDatabase,
    private jobs: Jobs,
    private records: CommonRecords,
    private properties: Properties,
    config: ConfigurationStore,
    authors: AuthorLookup,
    private now = Date.now,
    grouping?: { judge: GroupingJudge; vectors?: GroupingVectors },
    generated?: GeneratedOptions,
    private stagePlanner?: ReplayStagePlanner,
  ) {
    for (const kind of conversationEvents) db.changeLog.registerKind(kind, {});
    db.changeLog.registerKind('conversation.projection.promoted', {});
    if (stagePlanner) {
      registerOperationConversion(jobs);
      const queued = new WeakSet<DatabaseTransaction>();
      db.changeLog.onRecord((tx, entry) => {
        if (entry.subjectKind !== 'conversation-operation' || queued.has(tx))
          return;
        queued.add(tx);
        db.beforeCommit(tx, () => scheduleOperationConversion(jobs, tx));
      });
    }
    this.#projection = new ConversationProperties(properties, authors);
    if (grouping)
      this.grouping = new OutcomeGrouping(
        db,
        jobs,
        properties,
        config,
        authors,
        grouping.judge,
        now,
        (tx, ids) => {
          this.#projection.invalidate(tx, ids);
          this.#schedule(tx);
        },
        grouping.vectors,
      );
    this.#maintenance = new Maintenance(
      db,
      config,
      jobs,
      now,
      (tx, dependencies) => this.#projection.invalidate(tx, dependencies),
      (tx, topology, imported) => this.#schedule(tx, topology, imported),
      (tx, ids) => this.grouping?.unitsDirty(tx, ids),
      (tx) => {
        this.jobs.unblock(tx, replySeed);
        this.grouping?.seed(tx);
        this.#generated?.seed(tx);
        for (const observer of this.#observers) observer.seed(tx);
      },
    );
    jobs.defineJobType({
      type: refresh,
      payload: z.strictObject({}),
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 250,
      maxWaitMs: 2_000,
      timing(db) {
        const binding = currentConversationBinding(db);
        const cut = binding && refreshCut(db, binding);
        return cut && cut.target !== null
          ? { debounceMs: 0, maxWaitMs: 0 }
          : { debounceMs: 250, maxWaitMs: 2_000 };
      },
      handler: async (ctx) => {
        const state = ctx.read((db) => {
          const binding = currentConversationBinding(db);
          if (!binding || !this.#maintenance.state(db)?.seeded) return;
          const cut = refreshCut(db, binding);
          return {
            binding,
            cut,
            deadline:
              cut?.target === null && acceptingHistory(db) ? cut.closeAt : 0,
          };
        });
        if (!state) return;
        const retained = ctx.read((db) =>
          captureRetainedGeneration(
            db,
            state.binding.viewer,
            state.binding.sourceId,
          ),
        );
        if (retained) {
          ctx.commitIfCurrent(guards, (tx) => {
            if (
              registerRetainedGeneration(tx, state.binding, retained) &&
              (state.cut || retained.position < projectionLedgerHead(tx.db))
            )
              return continueWith({});
          });
          return;
        }
        if (state.deadline > this.now()) return defer(state.deadline);
        if (state.cut?.target == null) {
          // Persist the immutable upper bound before computing a projection.
          // A crash or an ordinary append cannot move a closing cut's target.
          ctx.commitIfCurrent(
            {
              ...guards,
              accessIntact: (db) => {
                const current = currentConversationBinding(db);
                return (
                  current?.viewer === state.binding.viewer &&
                  current.sourceId === state.binding.sourceId
                );
              },
            },
            (tx) => {
              const { target } = closeCut(
                tx,
                refreshCut(tx.db, state.binding) ??
                  requestCut(
                    tx,
                    state.binding,
                    projectionLedgerHead(tx.db),
                    this.now(),
                  ),
              );
              // A settled predecessor and an accepted page leave nothing to
              // drain before starting this cut. Commit the fixed target and
              // its empty draft together, without another no-work claim.
              if (
                this.stagePlanner &&
                target !== null &&
                this.#historyPageDebt(tx.db, state.binding)
              ) {
                const head = viewerHead(tx.db, state.binding.viewer);
                if (
                  head?.sourceId === state.binding.sourceId &&
                  head.serving &&
                  head.activeBuild === null &&
                  head.actionPosition === head.position &&
                  target > head.position
                )
                  beginReplayBuild(tx, state.binding, target);
              }
              return continueWith({});
            },
          );
          return;
        }
        ctx.signal.throwIfAborted();
        const target = state.cut.target;
        if (this.stagePlanner)
          return this.#stagedRefresh(
            ctx,
            state.binding,
            target,
            this.stagePlanner,
          );
        const request = ctx.read((db) => this.#captureReplay(db, target));
        if (!request) return;
        const plan = ctx.read((db) => prepareReplaySnapshot(db, request));
        ctx.signal.throwIfAborted();
        if (!plan || !ctx.read((db) => preparedBaseCurrent(db, request)))
          return defer(this.now());
        ctx.commitIfCurrent(
          {
            ...guards,
            notSuperseded: (db) =>
              refreshCut(db, state.binding)?.target === target &&
              preparedBaseCurrent(db, request),
          },
          (tx) => this.#refresh(tx, plan),
        );
      },
    });
    jobs.defineJobType({
      type: replyType,
      payload: z.strictObject({}),
      priorityClass: 'live',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: async (ctx) => {
        if (!ctx.read((db) => this.#maintenance.state(db)?.seeded))
          return blocked(replySeed);
        ctx.signal.throwIfAborted();
        if (this.stagePlanner) {
          const waiting = ctx.read((db) => {
            const pending = nextOwnReply(db);
            const binding = currentConversationBinding(db);
            if (
              !pending ||
              binding?.viewer !== pending.viewer ||
              binding.sourceId !== pending.sourceId ||
              actionPosition(db, binding.viewer) >= pending.sequence
            )
              return;
            const cut = refreshCut(db, binding);
            return {
              ready:
                cut?.target != null &&
                Math.max(cut.target, cut.queuedThrough) >= pending.sequence,
            };
          });
          if (waiting?.ready) return blocked(replyFrontier);
          if (waiting) {
            ctx.commitIfCurrent(guards, (tx) => {
              const binding = currentConversationBinding(tx.db);
              if (!binding) return continueWith({});
              closeCut(
                tx,
                requestCut(
                  tx,
                  binding,
                  projectionLedgerHead(tx.db),
                  this.now(),
                ),
              );
              this.jobs.enqueueAt(tx, refreshObligation, this.now());
              return continueWith({});
            });
            return;
          }
          ctx.commitIfCurrent(guards, (tx) => this.#deliverOwnReply(tx));
          return;
        }
        const request = ctx.read((db) => {
          const pending = nextOwnReply(db);
          const binding = currentConversationBinding(db);
          if (
            pending &&
            binding?.sourceId === pending.sourceId &&
            binding.viewer === pending.viewer &&
            projectionPosition(db, binding.viewer) < pending.sequence
          )
            return this.#captureReplay(db, pending.sequence);
        });
        const plan =
          request && ctx.read((db) => prepareReplaySnapshot(db, request));
        ctx.signal.throwIfAborted();
        if (
          request &&
          (!plan || !ctx.read((db) => preparedBaseCurrent(db, request!)))
        )
          return defer(this.now());
        ctx.commitIfCurrent(
          {
            ...guards,
            notSuperseded: (db) => !request || preparedBaseCurrent(db, request),
          },
          (tx) => this.#deliverOwnReply(tx, plan),
        );
      },
    });
    jobs.defineJobType({
      type: models,
      payload: z.strictObject({}),
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx) => {
        const reason = ctx.read((db) => {
          if (holdConversationHistoryModels(db)) return importInProgress;
          const binding = currentConversationBinding(db);
          if (
            binding &&
            actionPosition(db, binding.viewer) !== projectionLedgerHead(db)
          )
            return conversationProjectionHold;
        });
        if (reason) return blocked(reason);
        ctx.commitIfCurrent(guards, (tx) => this.#drainModels(tx));
      },
    });
    if (generated)
      this.#generated = new GeneratedJobs(
        db,
        jobs,
        properties,
        authors,
        (tx, viewer) => this.prepareProjection(tx, viewer),
        (db) =>
          holdConversationHistoryModels(db) ? importInProgress : undefined,
        generated,
      );
    records.onProjectionChange((tx, change) => this.#change(tx, change));
  }

  seedGenerated(tx: DatabaseTransaction) {
    this.#generated?.seed(tx, true);
  }

  initialize(): void {
    this.#maintenance.initialize();
    // Establish the generation-zero bridge before startup reports ready.
    // The read checks current binding and place authority, not the old blob.
    if (this.stagePlanner) {
      const retained = this.db.read((db) => {
        const binding = currentConversationBinding(db);
        if (!binding) return;
        const marker = captureRetainedGeneration(
          db,
          binding.viewer,
          binding.sourceId,
        );
        if (marker) return { binding, marker };
      });
      if (retained)
        this.db.transaction((tx) =>
          registerRetainedGeneration(tx, retained.binding, retained.marker),
        );
    }
    this.jobs.registerRecovery((tx) => {
      this.resumeProjection(tx);
      if (
        nextOwnReply(tx.db) &&
        !this.jobs.hasObligation(tx, replyObligation.key)
      )
        this.jobs.enqueue(tx, replyObligation);
      this.#scheduleModels(tx);
    });
  }

  resumeProjection(tx: DatabaseTransaction): void {
    const binding = currentConversationBinding(tx.db);
    const head = binding && viewerHead(tx.db, binding.viewer);
    if (
      binding &&
      (refreshCut(tx.db, binding) ||
        replayNeedsHydration(tx.db, binding.viewer) ||
        (!head?.serving &&
          head?.retainsLegacy !== false &&
          !!readLegacyMarker(tx.db, binding.viewer)) ||
        projectionPosition(tx.db, binding.viewer) < projectionLedgerHead(tx.db))
    )
      this.#schedule(tx, false, true);
  }

  tuningChanged(tx: DatabaseTransaction, key?: string): void {
    if (!key || key === 'runGapMs' || key === 'dmSegmentGapMs')
      this.#maintenance.reflow(tx);
    else this.grouping?.tuningChanged(tx, key);
  }

  /** Stored source permission changed, independently of connector liveness. */
  bindingChanged(tx: DatabaseTransaction, sourceId: string): void {
    invalidateReplayAuthority(tx, sourceId);
    if (this.stagePlanner) this.jobs.unblock(tx, replyFrontier);
    this.#collect(tx)?.permissions.add(sourceId);
    const source = readSlackSource(tx.db);
    this.grouping?.accessChanged(
      tx,
      { sourceId },
      source?.status === 'connected' && !source.health.accessIssue,
    );
    this.#projection.invalidate(tx, [sourceId]);
    this.#schedule(tx);
  }

  authorsChanged(
    tx: DatabaseTransaction,
    refs: readonly RecordIdentity[],
  ): void {
    this.#projection.invalidate(tx, refs.map(authorKey));
    this.grouping?.authorsChanged(tx, refs);
    const changes = this.#collect(tx);
    if (changes)
      for (const ref of refs) changes.authors.set(authorKey(ref), ref);
  }

  #collect(tx: DatabaseTransaction) {
    const generated = this.#generated;
    if (!generated) return;
    let changes = this.#generation.get(tx);
    if (changes) return changes;
    changes = {
      topology: false,
      messages: new Set(),
      askMessages: new Set(),
      newMessages: new Set(),
      acceptedMessages: new Map(),
      authors: new Map(),
      places: new Map(),
      permissions: new Set(),
    };
    this.#generation.set(tx, changes);
    const { messages, authors, places, permissions } = changes;
    const state = changes;
    this.db.beforeCommit(tx, () => {
      this.#generation.delete(tx);
      const changed = new Set<string>();
      const asksChanged = new Set<string>();
      const placeMetadataOnly = new Set<string>();
      const retired = new Set<string>();
      const reshaped = new Set<string>();
      const transfers: VisibleRowTransfer[] = [];
      const growth: VisibleGrowth[] = [];
      const source = readSlackSource(tx.db);
      if (source && this.#maintenance.state(tx.db)?.seeded) {
        const viewer = source.identity.slackUserId;
        let topology = state.topology;
        // An inferred deletion can be reversed by a new authoritative observation
        // without changing shared membership. Re-admit that visible slice.
        if (!topology)
          for (const id of messages) {
            if (generated.forMessages(tx.db, viewer, [id]).length) continue;
            const message = tx.db
              .select({
                sourceId: sourceMessages.sourceId,
                identifier: sourceMessages.placeId,
                deleted: sourceMessages.deleted,
              })
              .from(sourceMessages)
              .where(eq(sourceMessages.id, id))
              .get();
            if (
              message &&
              !message.deleted &&
              placeAccessEvidence(tx.db, message, viewer)?.visible === true
            ) {
              topology = true;
              break;
            }
          }
        const binding = currentConversationBinding(tx.db);
        let acceptedOwnReply = false;
        for (const message of state.acceptedMessages.values()) {
          if (
            !binding ||
            !message.live ||
            !message.replyContentChanged ||
            message.change === 'deleted'
          )
            continue;
          const author = conversationMessageAuthor(tx.db, binding, message.id);
          if (
            author?.sourceId !== binding.sourceId ||
            author.identifier !== viewer
          )
            continue;
          const row = {
            viewer,
            sourceId: binding.sourceId,
            messageId: message.id,
            sequence: projectionLedgerHead(tx.db),
            change: message.change,
          };
          tx.db
            .insert(liveReplies)
            .values(row)
            .onConflictDoUpdate({
              target: [
                liveReplies.viewer,
                liveReplies.sourceId,
                liveReplies.messageId,
              ],
              set: row,
            })
            .run();
          acceptedOwnReply = true;
          state.acceptedMessages.delete(message.id);
        }
        if (
          acceptedOwnReply &&
          !this.jobs.hasObligation(tx, replyObligation.key)
        )
          this.jobs.enqueue(tx, replyObligation);
        if (
          topology &&
          !permissions.size &&
          !importing(tx.db) &&
          !acceptedOwnReply &&
          !this.stagePlanner
        )
          projectSuffix(
            tx,
            viewer,
            (after, removed, imported, moves, rowTransfers, rowGrowth) => {
              growth.push(...rowGrowth);
              transfers.push(...rowTransfers);
              for (const id of moves) reshaped.add(id);
              for (const row of after) {
                changed.add(row.id);
                asksChanged.add(row.id);
              }
              for (const row of removed) retired.add(row.id);
              for (const id of generated.forMessages(tx.db, viewer, imported)) {
                changed.add(id);
                asksChanged.add(id);
              }
            },
          );
        for (const id of generated.forMessages(tx.db, viewer, [...messages]))
          changed.add(id);
        for (const id of generated.forMessages(tx.db, viewer, [
          ...state.askMessages,
        ]))
          asksChanged.add(id);
        for (const ref of authors.values())
          for (const id of generated.forAuthor(tx.db, viewer, ref)) {
            changed.add(id);
            asksChanged.add(id);
          }
        for (const ref of places.values())
          for (const id of generated.forPlace(tx.db, viewer, ref))
            if (!changed.has(id)) placeMetadataOnly.add(id);
      }
      if (!this.stagePlanner)
        for (const observer of this.#observers)
          observer.admitNewMessages(tx, state.newMessages, reshaped);
      for (const id of placeMetadataOnly) changed.add(id);
      generated.reconcile(tx, changed, retired, permissions);
      for (const observer of this.#observers)
        observer.reconcile(tx, {
          changed,
          asksChanged,
          retired,
          reshaped,
          permissions,
          placeMetadataOnly,
          transfers,
          growth,
          acceptedMessages: [...state.acceptedMessages.values()],
        });
    });
    return changes;
  }

  #deliverOwnReply(
    tx: DatabaseTransaction,
    plan?: ReturnType<typeof prepareReplay>,
  ) {
    const pending = nextOwnReply(tx.db);
    if (!pending) return;
    const binding = currentConversationBinding(tx.db);
    if (
      binding?.sourceId === pending.sourceId &&
      binding.viewer === pending.viewer
    ) {
      const author = conversationMessageAuthor(
        tx.db,
        binding,
        pending.messageId,
      );
      if (
        author?.sourceId === binding.sourceId &&
        author.identifier === binding.viewer
      ) {
        if (projectionPosition(tx.db, binding.viewer) < pending.sequence) {
          if (this.stagePlanner) return continueWith({});
          this.#project(
            tx,
            binding.viewer,
            100,
            importing(tx.db),
            pending.sequence,
            plan,
          );
          if (projectionPosition(tx.db, binding.viewer) < pending.sequence)
            return continueWith({});
        }
        const message = currentConversationMessage(
          tx.db,
          binding,
          pending.messageId,
        );
        if (message && !message.deleted && !message.missing) {
          // A newer intersecting placement may have displaced this address.
          // Leave the reply durable; recapture the scope at the next checkpoint.
          if (
            !this.prepareActionScope(tx, binding.viewer, {
              addresses: [message.address],
              messages: [message.id],
            })
          ) {
            tx.db
              .update(liveReplies)
              .set({ sequence: projectionLedgerHead(tx.db) })
              .where(
                and(
                  eq(liveReplies.viewer, pending.viewer),
                  eq(liveReplies.sourceId, pending.sourceId),
                  eq(liveReplies.messageId, pending.messageId),
                ),
              )
              .run();
            return continueWith({});
          }
          const changed = new Set([message.address]);
          for (const observer of this.#observers)
            observer.reconcile(tx, {
              changed,
              asksChanged: changed,
              retired: new Set(),
              permissions: new Set(),
              reshaped: new Set(),
              acceptedMessages: [
                {
                  id: message.id,
                  change: pending.change,
                  live: true,
                  replyContentChanged: true,
                },
              ],
            });
        }
      }
    }
    tx.db
      .delete(liveReplies)
      .where(
        and(
          eq(liveReplies.viewer, pending.viewer),
          eq(liveReplies.sourceId, pending.sourceId),
          eq(liveReplies.messageId, pending.messageId),
        ),
      )
      .run();
    if (nextOwnReply(tx.db)) return continueWith({});
    this.jobs.unblock(tx, conversationLiveReplyHold);
  }

  #historyPageDebt(
    db: ReadDatabase,
    { viewer, sourceId }: Pick<HistoryPageIdentity, 'viewer' | 'sourceId'>,
  ) {
    return db
      .select()
      .from(historyDebt)
      .where(
        and(eq(historyDebt.viewer, viewer), eq(historyDebt.sourceId, sourceId)),
      )
      .get();
  }

  historyPageWaiting(db: ReadDatabase, scope: HistoryPageIdentity) {
    const debt = this.#historyPageDebt(db, scope);
    if (debt && debt.through > actionPosition(db, scope.viewer))
      return historyFrontierHold(scope.sourceId);
  }

  historyPageAccepting(tx: DatabaseTransaction) {
    return projectionLedgerHead(tx.db);
  }

  historyPageAccepted(
    tx: DatabaseTransaction,
    page: HistoryPageIdentity,
    before: number,
  ) {
    const through = projectionLedgerHead(tx.db);
    if (through === before || actionPosition(tx.db, page.viewer) >= through)
      return;
    const debt = this.#historyPageDebt(tx.db, page);
    if (debt && debt.through > actionPosition(tx.db, page.viewer))
      throw new Error(
        'Accepted history page while its predecessor still owes action scope',
      );
    const marker = {
      viewer: page.viewer,
      sourceId: page.sourceId,
      pageId: page.pageId + ':' + page.checkpoint,
      through,
    };
    tx.db
      .insert(historyDebt)
      .values(marker)
      .onConflictDoUpdate({
        target: [historyDebt.viewer, historyDebt.sourceId],
        set: marker,
      })
      .run();
  }

  #releaseHistoryPage(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    through: number,
  ) {
    const debt = this.#historyPageDebt(tx.db, binding);
    if (!debt || debt.through > through) return;
    tx.db
      .delete(historyDebt)
      .where(
        and(
          eq(historyDebt.viewer, debt.viewer),
          eq(historyDebt.sourceId, debt.sourceId),
        ),
      )
      .run();
    this.jobs.unblock(tx, historyFrontierHold(binding.sourceId));
  }

  #schedule(tx: DatabaseTransaction, topology = true, imported = false): void {
    const changes = imported ? undefined : this.#collect(tx);
    if (changes && topology) changes.topology = true;
    if (this.#dirty.has(tx)) return;
    this.#dirty.add(tx);
    if (imported || importing(tx.db)) {
      this.db.beforeCommit(tx, () => {
        const binding = currentConversationBinding(tx.db);
        if (!binding) return;
        const through = projectionLedgerHead(tx.db);
        const position = projectionPosition(tx.db, binding.viewer);
        const bootstrap = !currentConversationPage(tx.db, binding, '', 1)
          .length;
        const debt = this.#historyPageDebt(tx.db, binding);
        const wait =
          imported &&
          acceptingHistory(tx.db) &&
          !bootstrap &&
          !debt &&
          through - position < cutCapacity;
        const cut = requestCut(
          tx,
          binding,
          through,
          this.now() + (wait ? cutWindowMs : 0),
          this.#releaseModels.has(tx),
        );
        if (cut.target === null || !this.jobs.hasObligation(tx, refreshKey))
          this.jobs.enqueueAt(
            tx,
            debt
              ? {
                  ...refreshObligation,
                  priority: this.jobs.tuning.maxBasePriority,
                }
              : refreshObligation,
            cut.target === null ? cut.closeAt : this.now(),
          );
      });
    } else {
      // Ordinary live work already coalesces in the transaction and at the
      // durable job key. Do not add a bulk import delay to row reconciliation.
      this.jobs.enqueueAt(tx, refreshObligation, this.now());
    }
  }

  #captureReplay(
    db: ReadDatabase,
    through: number,
  ): ReplayPreparation | undefined {
    const binding = currentConversationBinding(db);
    if (!binding) return;
    return {
      sourceId: binding.sourceId,
      viewer: binding.viewer,
      base: projectionPosition(db, binding.viewer),
      authority: replayAuthority(db, binding.sourceId),
      through,
      pageSize: cutCapacity,
      notify: !!this.#generated,
    };
  }

  #refresh(tx: DatabaseTransaction, plan: ReturnType<typeof prepareReplay>) {
    if (!this.#maintenance.state(tx.db)?.seeded) return;
    const binding = currentConversationBinding(tx.db);
    if (!binding) return;
    const { viewer } = binding;
    const early = !!this.#generated && acceptingHistory(tx.db);
    const cut = refreshCut(tx.db, binding);
    const target = cut?.target;
    if (!cut || target == null) return;
    this.#project(tx, viewer, cutCapacity, early, target, plan);
    return this.#finishRefresh(tx, binding);
  }

  #finishRefresh(tx: DatabaseTransaction, binding: ConversationBinding) {
    const { viewer } = binding;
    const head = projectionLedgerHead(tx.db);
    const early = !!this.#generated && acceptingHistory(tx.db);
    const cut = refreshCut(tx.db, binding);
    if (cut?.target == null) return;
    const target = cut.target;
    const position = projectionPosition(tx.db, viewer);
    for (const consumer of this.#structuralConsumers)
      tx.db
        .insert(structuralCheckpoint)
        .values({
          viewer,
          sourceId: binding.sourceId,
          consumer,
          through: position,
        })
        .onConflictDoUpdate({
          target: [
            structuralCheckpoint.viewer,
            structuralCheckpoint.sourceId,
            structuralCheckpoint.consumer,
          ],
          set: { through: position },
          setWhere: sql`${structuralCheckpoint.through} < ${position}`,
        })
        .run();
    if (position < target) return continueWith({});
    const next = finishCut(tx, cut);
    if (next) {
      this.jobs.enqueueAt(
        tx,
        refreshObligation,
        early ? next.closeAt : this.now(),
      );
      return;
    }
    if (!early) {
      if (position >= head) this.jobs.unblock(tx, conversationProjectionHold);
      if (cut.releaseModels) {
        this.jobs.unblock(tx, importInProgress, importQuietMs);
        this.#generated?.seed(tx);
        for (const observer of this.#observers) observer.modelCutReady?.(tx);
      }
      this.#scheduleModels(
        tx,
        cut.releaseModels ? this.now() + importQuietMs : undefined,
      );
    }
    if (position < head) return continueWith({});
  }

  async #stagedRefresh(
    ctx: JobContext,
    binding: ConversationBinding,
    target: number,
    planner: ReplayStagePlanner,
  ) {
    const { viewer, sourceId } = binding;
    const state = ctx.read((db) => {
      const head = viewerHead(db, viewer);
      return {
        head,
        revision: replayAuthority(db, sourceId),
        build: activeReplayBuild(db, viewer),
      };
    });
    const currentCut = (db: ReadDatabase) =>
      refreshCut(db, binding)?.target === target;
    const guardCut = { ...guards, notSuperseded: currentCut };
    const { build, head } = state;
    if (build?.phase === 'abandon') {
      ctx.commitIfCurrent(guardCut, (tx) => {
        reclaimAbandonedReplay(tx, build);
        return continueWith({});
      });
      return;
    }
    if (
      build &&
      // An unpublished draft from the output-only planner has no reducer
      // workspace. Reclaim it in pages; preserve the serving generation.
      (build.substep === 'projection-output' ||
        !ctx.read((db) => replayBuildCurrent(db, build)))
    ) {
      ctx.commitIfCurrent(guardCut, (tx) => {
        abandonReplayBuild(tx, build);
        return continueWith({});
      });
      return;
    }
    if (!build) {
      const serving = head?.sourceId === sourceId && head.serving > 0;
      const alreadyServesCut =
        serving && head.position >= target && head.authority === state.revision;
      ctx.commitIfCurrent(guardCut, (tx) => {
        if (serving && viewerHead(tx.db, viewer)?.serving === head.serving) {
          // Apply an ordered small batch under the serving generation and
          // current read fences. Acknowledgements roll back with the effects.
          const observerStarted = process.threadCpuUsage();
          let applied = 0;
          for (; applied < 8; applied++) {
            const elapsed = process.threadCpuUsage(observerStarted);
            if (applied && elapsed.user + elapsed.system >= 10_000) break;
            const next = nextReplayTransition(tx.db, head);
            if (!next) break;
            this.#applyReplayTransition(tx, binding, head, next);
            acknowledgeReplayTransition(tx, head, next);
          }
          if (applied) {
            this.#wakeActionWaiters(tx);
            return continueWith({});
          }
          if (alreadyServesCut && advanceReplayActionPosition(tx, head)) {
            this.#releaseHistoryPage(tx, binding, head.position);
            if (head.actionPosition !== head.position) {
              this.jobs.unblock(tx, replyFrontier);
              this.#wakeActionWaiters(tx);
            }
            if (reclaimOldReplayIntervals(tx, viewer)) return continueWith({});
            return this.#finishRefresh(tx, binding);
          }
        }
        const cutTarget = Math.max(target, serving ? head.position : 0);
        beginReplayBuild(
          tx,
          binding,
          cutTarget,
          !head ||
            head.sourceId !== sourceId ||
            (!head.serving && !head.retainsLegacy),
        );
        return continueWith({});
      });
      return;
    }
    const guardBuild = {
      ...guards,
      notSuperseded: (db: ReadDatabase) =>
        currentCut(db) && replayBuildCurrent(db, build),
    };
    if (build.phase === 'ready') {
      ctx.commitIfCurrent(guardBuild, (tx) => {
        if (!promoteReplayBuild(tx, build)) return;
        tx.recordChange({
          kind: 'conversation.projection.promoted',
          subjectKind: 'conversation',
          subjectId: 'projection',
          data: {},
          requiresResnapshot: true,
        });
        return continueWith({});
      });
      return;
    }
    if (!ctx.read((db) => operationPartsReady(db, build.target)))
      return blocked(replayNormalizationHold);
    ctx.signal.throwIfAborted();
    const page = await planner(
      { build, notify: !!this.#generated },
      ctx.signal,
    );
    ctx.signal.throwIfAborted();
    if (!page) return defer(this.now());
    ctx.commitIfCurrent(guardBuild, (tx) => {
      commitReplayPage(tx, build, page.work, page.empty);
      return continueWith({});
    });
  }

  #wakeActionWaiters(tx: DatabaseTransaction) {
    if (this.#actionFrontierListeners.size)
      this.db.afterCommit(tx, () => {
        for (const wake of this.#actionFrontierListeners) wake();
      });
  }

  #applyReplayTransition(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    head: NonNullable<ReturnType<typeof viewerHead>>,
    event: ReplayTransition,
  ) {
    const address = event.address;
    const row: Row = { id: address, born: 0, members: [], explanations: [] };
    const early = acceptingHistory(tx.db);
    if (event.kind === 'transfer') {
      const [messageId, from, origin, retirement] = event.members;
      if (
        !messageId ||
        !from ||
        currentConversationMessage(tx.db, binding, messageId)?.address !==
          address
      )
        return;
      this.#notifyProjection(
        tx,
        binding.viewer,
        early,
        [],
        [],
        [],
        new Set(),
        [
          {
            messageId,
            from,
            to: address,
            ...(origin && { mergeOrigin: origin }),
            fullRetirement: retirement === 'true',
          },
        ],
        [],
      );
    } else if (event.kind === 'retirement') {
      this.#notifyProjection(
        tx,
        binding.viewer,
        early,
        [],
        [row],
        [],
        new Set(),
        [],
        [],
      );
    } else if (event.kind === 'placement') {
      const parents = new Map<string, string[]>();
      const intake = new Set<string>();
      for (const {
        members: [message, parent],
      } of replayGrowth(tx.db, head, address)) {
        if (!message) continue;
        if (!parent) {
          const current = currentConversationMessage(tx.db, binding, message);
          if (current?.address === address && !current.deleted)
            intake.add(message);
          continue;
        }
        const list = parents.get(message) ?? [];
        list.push(parent);
        parents.set(message, list);
      }
      const reshaped = new Set(event.members);
      if (intake.size)
        for (const observer of this.#observers)
          observer.admitNewMessages(tx, intake, reshaped);
      this.#notifyProjection(
        tx,
        binding.viewer,
        early,
        [row],
        [],
        [],
        reshaped,
        [],
        [...parents].map(([messageId, parents]) => ({
          address,
          messageId,
          parents,
        })),
      );
    }
  }

  #scheduleModels(tx: DatabaseTransaction, at?: number) {
    if (
      !this.jobs.hasObligation(tx, modelObligation.key) &&
      tx.db
        .select({ address: modelBacklog.address })
        .from(modelBacklog)
        .limit(1)
        .get()
    )
      if (at === undefined) this.jobs.enqueue(tx, modelObligation);
      else this.jobs.enqueueAt(tx, modelObligation, at);
  }

  #drainModels(tx: DatabaseTransaction) {
    const started = process.threadCpuUsage();
    const binding = currentConversationBinding(tx.db);
    const consumers = ['generated', ...this.#modelObservers.keys()].sort();
    for (let i = 0; i < 32; i++) {
      const cpu = process.threadCpuUsage(started);
      if (i && cpu.user + cpu.system >= 20_000) return continueWith({});
      const pending = tx.db
        .select()
        .from(modelBacklog)
        .orderBy(
          modelBacklog.viewer,
          modelBacklog.sourceId,
          modelBacklog.address,
        )
        .limit(1)
        .get();
      if (!pending) return;
      const { viewer, sourceId, address } = pending;
      const key = and(
        eq(modelBacklog.viewer, viewer),
        eq(modelBacklog.sourceId, sourceId),
        eq(modelBacklog.address, address),
      );
      const next = consumers.findIndex((id) => id > pending.consumerAfter);
      const consumer = consumers[next];
      if (
        consumer &&
        binding?.viewer === viewer &&
        binding.sourceId === sourceId
      ) {
        const retired =
          pending.retired || !currentConversationRow(tx.db, binding, address);
        const changed = new Set(retired ? [] : [address]);
        const dropped = new Set(retired ? [address] : []);
        const reshaped = new Set(pending.reshaped ? [address] : []);
        if (consumer === 'generated')
          this.#generated?.reconcile(tx, changed, dropped, new Set());
        else {
          const observer = this.#modelObservers.get(consumer)!;
          const reconcile = observer.reconcileModel ?? observer.reconcile;
          reconcile.call(observer, tx, {
            changed,
            asksChanged: changed,
            retired: dropped,
            reshaped,
            permissions: new Set<string>(),
            background: true,
          });
        }
        if (next + 1 < consumers.length) {
          tx.db
            .update(modelBacklog)
            .set({ consumerAfter: consumer })
            .where(key)
            .run();
          continue;
        }
      }
      tx.db.delete(modelBacklog).where(key).run();
    }
    return continueWith({});
  }

  #change(tx: DatabaseTransaction, input: RecordProjectionChange): void {
    switch (input.kind) {
      case 'message': {
        if (
          input.change !== 'new' &&
          (input.change !== 'edited' || input.messageInputChanged)
        ) {
          const source = readSlackSource(tx.db);
          if (source) invalidateReplayAuthority(tx, source.id);
        }
        const message = tx.db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, input.id))
          .get()!;
        const imported = this.records.isHistoryPage(tx);
        const live = !imported && !this.records.isOriginalsFetch(tx);
        this.#maintenance.place(
          tx,
          message.sourceId,
          message.placeId,
          message.id,
          imported,
          this.stagePlanner && live && input.change === 'new'
            ? message.id
            : undefined,
        );
        maintainLinks(tx, message, this.now());
        this.grouping?.sourceMessageChanged(
          tx,
          message.id,
          input.removedReferences,
          input.previousAuthor,
        );
        this.#projection.invalidate(tx, [messageRef(message.id)]);
        if (!imported) {
          const changes = this.#collect(tx);
          if (changes) {
            const previous = changes.acceptedMessages.get(message.id);
            changes.messages.add(message.id);
            if (
              input.messageInputChanged ||
              input.change === 'deleted' ||
              input.change === 'access-changed'
            )
              changes.askMessages.add(message.id);
            // Coalesce metadata changes without losing a substantive live
            // placement earlier in the transaction. Check the final version.
            changes.acceptedMessages.delete(message.id);
            changes.acceptedMessages.set(message.id, {
              id: message.id,
              change: input.change,
              replyContentChanged:
                (live && input.replyContentChanged === true) ||
                previous?.replyContentChanged === true,
              live: live || previous?.live === true,
            });
            if (input.change === 'new' && live)
              changes.newMessages.add(message.id);
          }
        }
        break;
      }
      case 'place': {
        if (input.change === 'access-changed') break;
        this.groupingMaterialChanged(tx, 'source-place:' + input.id);
        const place = tx.db
          .select()
          .from(sourcePlaces)
          .where(eq(sourcePlaces.id, input.id))
          .get()!;
        this.#maintenance.place(tx, place.sourceId, place.identifier);
        this.#collect(tx)?.places.set(
          placeKey({ sourceId: place.sourceId, placeId: place.identifier }),
          {
            sourceId: place.sourceId,
            identifier: place.identifier,
          },
        );
        break;
      }
      case 'account':
      case 'account-access':
        if (input.kind === 'account-access' && !input.visible) {
          const source = readSlackSource(tx.db);
          if (source) invalidateReplayAuthority(tx, source.id);
        }
        if (input.kind === 'account' && input.authorKindChanged) {
          const ref = input.authorKindChanged;
          this.#collect(tx)?.authors.set(authorKey(ref), ref);
        }
        this.groupingMaterialChanged(
          tx,
          'source-account:' + input.id,
          input.kind === 'account-access' && !input.visible,
        );
        break;
      case 'evidence': {
        const proof = groupingFact({ id: input.id, ...input.fact });
        const before = input.previous
          ? tx.db
              .select()
              .from(sourceEvidence)
              .where(eq(sourceEvidence.id, input.previous))
              .get()
          : undefined;
        const previous =
          before && groupingFact(before)
            ? evidenceMaterial(before.id)
            : undefined;
        if (input.previous)
          this.grouping?.invalidate(tx, evidenceMaterial(input.previous), {
            withdrawText: true,
          });
        if (!proof && !previous) break;
        const source = readSlackSource(tx.db);
        if (source) invalidateReplayAuthority(tx, source.id);
        recordOperation(tx, 'visibility', 'proof-revised', this.now(), [], {
          ...(proof ? { proofs: [proof] } : {}),
          ...(previous ? { removedProofs: [previous] } : {}),
        });
        if (previous) {
          retireLinkProof(tx, previous, this.now());
          this.#projection.invalidate(tx, [previous]);
        }
        this.#schedule(tx);
        break;
      }
      case 'place-access': {
        invalidateReplayAuthority(tx, input.place.sourceId);
        const key = placeKey({
          sourceId: input.place.sourceId,
          placeId: input.place.identifier,
        });
        recordOperation(tx, 'visibility', 'place-access', this.now(), [], {
          access: [{ key, viewer: input.viewer, visible: input.visible }],
        });
        this.grouping?.accessChanged(tx, input.place, input.visible);
        if (!input.visible)
          for (const ref of input.scopedEvidence)
            this.grouping?.invalidate(tx, evidenceMaterial(ref), {
              denied: true,
            });
        this.#projection.invalidate(tx, [key]);
        this.#schedule(tx);
        break;
      }
      case 'history-finished':
      case 'history-access-blocked':
      case 'history-admission-stopped':
        if (
          'sourceId' in input &&
          currentConversationBinding(tx.db)?.sourceId !== input.sourceId
        )
          break;
        if (this.#generated) {
          this.#releaseModels.add(tx);
          this.#schedule(tx, false, true);
        }
        break;
      case 'source-gate':
        // A gate transition is a connector health event, not a row mutation.
        // Wake only work already parked for this source.
        if (!input.held && slackModelOpen(tx.db, input.sourceId)) {
          this.grouping?.wakeSource(tx, input.sourceId);
          this.#generated?.wakeSource(tx, input.sourceId);
          for (const observer of this.#observers)
            observer.wakeSource(tx, input.sourceId);
        }
        break;
    }
  }

  groupingMaterialChanged(
    tx: DatabaseTransaction,
    ref: string,
    denied = false,
  ): void {
    if (!this.grouping?.hasDependencies(tx.db, ref)) return;
    const source = readSlackSource(tx.db);
    if (source) invalidateReplayAuthority(tx, source.id);
    this.grouping.invalidate(tx, ref, { withdrawText: true, denied });
    recordOperation(
      tx,
      'visibility',
      'grouping-support-changed',
      this.now(),
      [],
      { removedProofs: [ref] },
    );
    this.#schedule(tx);
  }

  reconsiderAfterOutcome(
    tx: DatabaseTransaction,
    conversationId: string,
    messageIds: readonly string[],
  ) {
    this.grouping?.reconsiderAfterOutcome(tx, conversationId, messageIds);
  }

  #viewer(tx: DatabaseTransaction): string {
    const bound = readSlackSource(tx.db);
    if (!bound || bound.status !== 'connected' || bound.health.accessIssue)
      throw new InvalidConversationOperation();
    return bound.identity.slackUserId;
  }

  merge(
    conversationIds: string[],
    evidence: readonly JoinEvidence[],
    judgment?: string,
  ): string {
    return this.db.transaction((tx) => {
      const inputs = this.#members(tx, conversationIds);
      const id = merge(
        tx,
        this.properties,
        this.#viewer(tx),
        conversationIds,
        evidence,
        this.now(),
        judgment,
      );
      this.grouping?.placementsChanged(tx, inputs);
      this.#projection.invalidate(tx, inputs);
      this.#schedule(tx);
      return id;
    });
  }

  split(
    conversationId: string,
    messageIds: string[],
    evidence: readonly (readonly MaterialEvidence[])[],
    judgment?: string,
  ): string[] {
    return this.db.transaction((tx) => {
      const inputs = this.#members(tx, [conversationId]);
      const result = split(
        tx,
        this.properties,
        this.#viewer(tx),
        conversationId,
        messageIds,
        evidence,
        this.now(),
        judgment,
      );
      this.grouping?.placementsChanged(tx, inputs);
      this.#projection.invalidate(tx, inputs);
      this.#schedule(tx);
      return result;
    });
  }

  link(input: LinkInput): string {
    return this.db.transaction((tx) =>
      createLink(tx, this.properties, input, this.#viewer(tx), this.now()),
    );
  }

  #members(tx: DatabaseTransaction, ids: string[]): string[] {
    return tx.db
      .select({ id: conversationMembership.messageId })
      .from(conversationMembership)
      .where(inArray(conversationMembership.conversationId, ids))
      .all()
      .map(({ id }) => id);
  }

  #project(
    tx: DatabaseTransaction,
    viewer: string,
    pageSize?: number,
    early = false,
    cutoff?: number,
    plan?: ReturnType<typeof prepareReplay>,
  ): Row[] {
    if (this.stagePlanner)
      throw new Error(
        'Legacy replay is not available in the emitted conversation worker',
      );
    const onChange: ProjectionChanges | undefined = this.#generated
      ? (...args) => this.#notifyProjection(tx, viewer, early, ...args)
      : undefined;
    return plan
      ? commitReplay(tx, plan, onChange)
      : project(tx, viewer, onChange, pageSize, cutoff);
  }

  #notifyProjection(
    tx: DatabaseTransaction,
    viewer: string,
    early: boolean,
    ...[
      changed,
      retired,
      imported,
      reshaped,
      transfers,
      growth,
    ]: Parameters<ProjectionChanges>
  ) {
    const generated = this.#generated;
    if (!generated) return;
    const touched = new Set([
      ...changed.map(({ id }) => id),
      ...generated.forMessages(tx.db, viewer, imported),
    ]);
    const dropped = new Set(retired.map(({ id }) => id));
    const binding = currentConversationBinding(tx.db);
    const deferModels =
      early ||
      holdConversationHistoryModels(tx.db) ||
      !!(
        binding &&
        tx.db
          .select({ address: modelBacklog.address })
          .from(modelBacklog)
          .where(
            and(
              eq(modelBacklog.viewer, viewer),
              eq(modelBacklog.sourceId, binding.sourceId),
            ),
          )
          .limit(1)
          .get()
      );
    if (deferModels && binding) {
      generated.admitStructure(tx, touched, dropped);
      for (const address of new Set([...touched, ...dropped])) {
        const pending = {
          viewer,
          sourceId: binding.sourceId,
          address,
          retired: dropped.has(address),
          reshaped: reshaped.has(address),
        };
        tx.db
          .insert(modelBacklog)
          .values(pending)
          .onConflictDoUpdate({
            target: [
              modelBacklog.viewer,
              modelBacklog.sourceId,
              modelBacklog.address,
            ],
            set: {
              retired: pending.retired,
              reshaped: sql`${modelBacklog.reshaped} OR ${Number(pending.reshaped)}`,
              consumerAfter: '',
            },
          })
          .run();
      }
    } else generated.reconcile(tx, touched, dropped, new Set());
    const changes = {
      changed: touched,
      asksChanged: touched,
      retired: dropped,
      reshaped,
      permissions: new Set<string>(),
      // A small ordered live transition already names the affected row. Do
      // not turn it into a full seed sweep: seeds skip rows with a settled
      // basis and don't apply normal live lifecycle or topic updates.
      deferRefresh: deferModels,
      transfers,
      growth,
    };
    for (const observer of this.#observers) {
      if (!deferModels || observer.observeImportPrefix)
        observer.reconcile(tx, changes);
      else observer.reconcileStructure?.(tx, changes);
    }
  }

  #current(tx: DatabaseTransaction, viewer: string): Row[] {
    if (!this.#maintenance.state(tx.db)?.seeded)
      throw new ConversationUnavailable();
    return this.#project(tx, viewer);
  }

  #messages(tx: DatabaseTransaction, row: Row): StoredMessage[] {
    const indexed = new Map(
      tx.db
        .select()
        .from(sourceMessages)
        .where(inArray(sourceMessages.id, row.members))
        .all()
        .map((message) => [message.id, message]),
    );
    return row.members.map((id) => indexed.get(id)!);
  }

  /**
   * A grouped view needs committed rule values even before its preview has
   * been opened. This projects one currently readable placement; it does not
   * resolve historical addresses or trigger a scan of the conversation index.
   */
  materializeViewRules(tx: DatabaseTransaction, address: string): boolean {
    const binding = currentConversationBinding(tx.db);
    const placement =
      binding && currentConversationRow(tx.db, binding, address);
    if (!binding || !placement) return false;
    const visible = currentConversationMessages(tx.db, binding, address);
    if (!visible.some((message) => !message.deleted)) return false;
    const row: Row = {
      id: address,
      born: placement.born,
      members: visible.map(({ id }) => id),
      explanations: placement.explanations,
    };
    this.#publishRules(tx, row, this.#messages(tx, row), binding.viewer);
    return true;
  }

  #publishRules(
    tx: DatabaseTransaction,
    row: Row,
    messages: StoredMessage[],
    viewer: string,
  ) {
    // Track the entire shared lineage's potential proof dependencies in the
    // private index, including proofs not currently eligible for the viewer.
    const ids = tx.db
      .selectDistinct({ id: conversationMembership.conversationId })
      .from(conversationMembership)
      .where(inArray(conversationMembership.messageId, row.members))
      .all()
      .map(({ id }) => id);
    const edges = activeEdges(tx.db, ids);
    const proofIds = [
      ...new Set(
        edges.flatMap((edge) => [
          ...edge.left,
          ...edge.right,
          ...edge.proof.flatMap((bundle) =>
            bundle.flatMap(({ materialRef }) => messageIdOf(materialRef) ?? []),
          ),
        ]),
      ),
    ];
    const dependencies = tx.db
      .select({
        sourceId: sourceMessages.sourceId,
        placeId: sourceMessages.placeId,
        id: sourceMessages.id,
      })
      .from(sourceMessages)
      .where(inArray(sourceMessages.id, proofIds))
      .all()
      .flatMap((message) => [placeKey(message), messageRef(message.id)]);
    for (const edge of edges)
      for (const { materialRef } of edge.proof.flat()) {
        const proof = currentGroupingFact(tx.db, materialRef);
        if (proof) {
          dependencies.push(materialRef);
          if (proof.placeId !== null)
            dependencies.push(
              placeKey({ sourceId: proof.sourceId, placeId: proof.placeId }),
            );
        }
      }
    return this.#projection.publish(tx, row, messages, viewer, dependencies);
  }

  #resolve(
    tx: DatabaseTransaction,
    address: string,
    viewer: string,
    generated = false,
    lifecycle = false,
    asks = false,
  ) {
    const binding = this.#generated && currentConversationBinding(tx.db);
    if (this.#generated && !binding) return { kind: 'not_found' } as const;
    let found: Row[];
    let addressOf: (messageId: string) => string | undefined;
    if (binding) {
      if (binding.viewer !== viewer) return { kind: 'not_found' } as const;
      const scope = projectedScopeLookup(tx.db, binding);
      const admitted = new Map<string, Row | undefined>();
      const readRow = (address: string) => {
        if (!admitted.has(address)) {
          const placement = currentConversationRow(tx.db, binding, address);
          const current = placement && scope(address);
          let row: Row | undefined;
          if (
            placement &&
            current &&
            placement.explanations.every((bundle) =>
              bundle.every(
                (proof) =>
                  !!captureProof(tx, this.properties, viewer, proof, true),
              ),
            )
          ) {
            row = {
              id: address,
              born: placement.born,
              members: [...current.messageIds],
              explanations: placement.explanations,
            };
          }
          admitted.set(address, row);
        }
        return admitted.get(address);
      };
      const exact = readRow(address);
      if (!exact && currentConversationRow(tx.db, binding, address))
        return { kind: 'not_found' } as const;
      found = exact
        ? [exact]
        : projectedRetirementDestinations(tx.db, binding, address).flatMap(
            ({ address }) => readRow(address) ?? [],
          );
      addressOf = (messageId) => {
        const current = currentConversationAddress(tx.db, binding, messageId);
        if (current && readRow(current)?.members.includes(messageId))
          return current;
      };
    } else {
      const rows = this.#current(tx, viewer);
      found = destinations(tx.db, address, viewer, rows);
      const membership = new Map(
        rows.flatMap((row) => row.members.map((id) => [id, row.id] as const)),
      );
      addressOf = (messageId) => membership.get(messageId);
    }
    if (!found.length) return { kind: 'not_found' } as const;
    if (found.length > 1) {
      const choices = found
        .map((row) => summary(row.id, this.#messages(tx, row)))
        .sort(
          (a, b) =>
            a.startedAt - b.startedAt || compareKey(a.address, b.address),
        );
      return { kind: 'choices', choices } as const;
    }
    const row = found[0]!;
    const messages = this.#messages(tx, row);
    const properties = this.#publishRules(tx, row, messages, viewer);
    const links = visibleLinks(tx, row, addressOf, viewer, this.properties);
    const mergeExplanations = row.explanations.map((bundle) => ({
      support: bundle.flatMap((input) => {
        const captured = captureProof(tx, this.properties, viewer, input, true);
        if (!captured) throw new PropertyAccessError();
        return input.disclose === false ? [] : [captured];
      }),
    }));
    return {
      kind: 'row',
      row: {
        address: row.id,
        properties: {
          ...properties,
          ...(generated
            ? generatedProjection(tx, this.properties, row.id)
            : {}),
          ...(lifecycle
            ? Object.assign(
                {},
                ...this.#observers.map((observer) =>
                  observer.project(tx, row.id),
                ),
              )
            : {}),
          ...(asks
            ? Object.assign(
                {},
                ...this.#observers.map((observer) =>
                  observer.projectAsks?.(tx, row.id),
                ),
              )
            : {}),
        },
        visibleMessageIds: row.members,
        links,
        mergeExplanations,
        messages: messages.map(({ id, timestamp, deleted, text }) => ({
          id,
          sourceTime: timestamp,
          deleted,
          text: deleted ? null : text,
        })),
      },
    } as const;
  }

  resolveAddress(address: string, viewer: string) {
    return this.db.transaction((tx) => this.#resolve(tx, address, viewer));
  }

  readMeasurements(db: ReadDatabase, viewer?: string) {
    const seed = this.#maintenance.state(db);
    const now = this.now();
    const position =
      viewer === undefined
        ? undefined
        : db
            .select({ position: conversationReplay.position })
            .from(conversationReplay)
            .where(eq(conversationReplay.viewer, viewer))
            .get()?.position;
    const next =
      viewer === undefined
        ? undefined
        : db
            .select({ time: conversationHistory.time })
            .from(conversationHistory)
            .where(gt(conversationHistory.sequence, position ?? 0))
            .orderBy(conversationHistory.sequence)
            .limit(1)
            .get();
    return {
      seedMs: seed
        ? Math.max(0, (seed.seedFinished ?? now) - seed.seedStarted)
        : 0,
      replayBacklogMs: next ? Math.max(0, now - next.time) : 0,
    };
  }

  latestSourceCommit(db: ReadDatabase, ids: string[]): number | null {
    if (!ids.length) return null;
    const states = db.get<{ at: number | null }>(sql`
      SELECT MAX(c.committed_at) AS at
      FROM ${conversationHistoryMembers}
      JOIN ${conversationHistory} ON ${conversationHistory.sequence} = ${conversationHistoryMembers.sequence}
      JOIN change_log c ON c.position = ${conversationHistory.logPosition}
      WHERE ${inArray(conversationHistoryMembers.messageId, ids)}
        AND ${conversationHistoryMembers.beforeConversation} IS NULL
    `);
    return states?.at ?? null;
  }

  readInstallation(
    tx: DatabaseTransaction,
    address: string,
    generated = false,
    lifecycle = false,
    asks = false,
  ) {
    if (!this.#maintenance.state(tx.db)?.seeded)
      throw new ConversationUnavailable();
    const source = readSlackSource(tx.db);
    if (!source || source.status !== 'connected' || source.health.accessIssue)
      return { kind: 'not_found' } as const;
    try {
      return this.#resolve(
        tx,
        address,
        source.identity.slackUserId,
        generated,
        lifecycle,
        asks,
      );
    } catch (error) {
      if (error instanceof PropertyAccessError)
        throw new ConversationUnavailable();
      throw error;
    }
  }

  scopeOf(address: string, viewer: string): ConversationScope | undefined {
    return this.db.transaction((tx) => {
      const result = this.currentScope(tx, address, viewer, 'read');
      return result.kind === 'row' ? result.scope : undefined;
    });
  }

  /** Writer-side scope resolution for consumers capturing an atomic user action. */
  rowsForPlace(
    db: ReadDatabase,
    viewer: string,
    ref: RecordIdentity,
    page?: { after: string; limit: number },
  ) {
    return this.#generated?.forPlace(db, viewer, ref, page) ?? [];
  }

  rowsForAuthor(
    db: ReadDatabase,
    viewer: string,
    ref: RecordIdentity,
    page?: { after: string; limit: number },
  ) {
    return this.#generated?.forAuthor(db, viewer, ref, page) ?? [];
  }

  currentScope(
    tx: DatabaseTransaction,
    address: string,
    viewer: string,
    intent: 'action' | 'read' = 'action',
  ) {
    if (!this.#maintenance.state(tx.db)?.seeded)
      return { kind: 'not_found' } as const;

    if (this.#generated) {
      const binding = currentConversationBinding(tx.db);
      if (binding?.viewer !== viewer) return { kind: 'not_found' } as const;
      // Reads can use the last covering placement. The caller still proves
      // the row's current permission and support before publishing it.
      if (
        intent === 'read' ||
        this.prepareActionScope(tx, viewer, { addresses: [address] })
      )
        return projectedConversationScope(tx.db, binding, address);
      return { kind: 'catching_up' } as const;
    }
    const rows = this.#current(tx, viewer);
    const found = destinations(tx.db, address, viewer, rows);
    if (found.length !== 1)
      return { kind: found.length ? 'ambiguous' : 'not_found' } as const;
    const row = found[0]!;
    return {
      kind: 'row',
      scope: Object.freeze({
        address: row.id,
        messageIds: Object.freeze([...row.members]),
      }),
    } as const;
  }

  rowsWithin(scope: ConversationScope, viewer: string): string[] {
    if (this.stagePlanner)
      return this.db.read((db) => {
        const binding = currentConversationBinding(db);
        if (binding?.viewer !== viewer) return [];
        return [
          ...new Set(
            scope.messageIds.flatMap(
              (message) =>
                currentConversationAddress(db, binding, message) ?? [],
            ),
          ),
        ];
      });
    const ids = new Set(scope.messageIds);
    return this.db.transaction((tx) =>
      this.#current(tx, viewer)
        .filter((row) => row.members.some((id) => ids.has(id)))
        .map((row) => row.id),
    );
  }

  /** Internal lookup for a source-driven consumer, never an address export for a hidden row. */
  addressOf(messageId: string, viewer: string): string | undefined {
    if (this.stagePlanner)
      return this.db.read((db) => {
        const binding = currentConversationBinding(db);
        return binding?.viewer === viewer
          ? currentConversationAddress(db, binding, messageId)
          : undefined;
      });
    return this.db.transaction(
      (tx) =>
        this.#current(tx, viewer).find((row) => row.members.includes(messageId))
          ?.id,
    );
  }
}
