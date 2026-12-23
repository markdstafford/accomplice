import { eq, gt, inArray, sql } from 'drizzle-orm';
import {
  readSlackSource,
  placeAccessEvidence,
  slackModelOpen,
  evidenceMaterial,
  sourceEvidence,
  sourceMessages,
  sourceAccounts,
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
  captureLastKnownProof,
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
import { partId } from './grouping/inputs.js';
import { OutcomeGrouping } from './grouping/writer.js';
import type { GroupingJudge, GroupingVectors } from './grouping/ports.js';
import { Maintenance } from './maintenance.js';
import {
  conversationHistory,
  conversationHistoryMembers,
  conversationMembership,
  conversationReplay,
} from './schema/conversations.js';
import { placeKey, compareKey } from './units/partition.js';
import {
  authorKey,
  ConversationProperties,
  summary,
  type AuthorLookup,
} from './visibility/properties.js';
import {
  clearRebuild,
  destinations,
  hasRebuild,
  prepareProject,
  prepareRebuildStep,
  publishProject,
  readRebuild,
  settledProjection,
  rebuildHandoff,
  type ProjectionChanges,
  type RebuildWrite,
  project,
  projectionLedgerHead,
  projectionPosition,
  type Row,
  type VisibleRowTransfer,
  type VisibleGrowth,
} from './visibility/replay.js';
import { GeneratedJobs, type GeneratedOptions } from './generated/jobs.js';
import { generatedProjection } from './generated/projection.js';
import {
  currentConversationBinding,
  currentConversationHistoryImport as importing,
  currentConversationPage,
  conversationProjectionHold,
  currentConversationMessages,
  currentConversationRow,
  projectedConversationScope,
} from './visibility/read-port.js';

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
const importInProgress = 'conversations-history-import';
// Let the import's final receipts and immediate Originals requests settle.
const importQuietMs = 2_000;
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
  /** The terminal step passed its publication fences, but has not written yet. */
  beforePrefixPublication?(tx: DatabaseTransaction): void;
  reconcile(
    tx: DatabaseTransaction,
    changes: {
      changed: ReadonlySet<string>;
      asksChanged: ReadonlySet<string>;
      /** Rows notified only by a committed paired body change. */
      bodyOnly?: ReadonlySet<string>;
      retired: ReadonlySet<string>;
      reshaped: ReadonlySet<string>;
      permissions: ReadonlySet<string>;
      /** Rows touched only because the source place record was edited. */
      placeMetadataOnly?: ReadonlySet<string>;
      identityOnly?: ReadonlySet<string>;
      deferRefresh?: boolean;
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
  project(db: ReadDatabase, address: string): Record<string, unknown>;
  projectAsks?(db: ReadDatabase, address: string): Record<string, unknown>;
  wakeSource(tx: DatabaseTransaction, sourceId: string): void;
  seed(tx: DatabaseTransaction): void;
}

export class Conversations {
  readonly #maintenance;
  readonly #projection;
  readonly grouping?: OutcomeGrouping;
  readonly #generated?: GeneratedJobs;
  #observers: ConversationProjectionObserver[] = [];

  observeProjection(observer: ConversationProjectionObserver) {
    if (!this.#generated || this.#observers.includes(observer))
      throw new Error('Expected a new observer on the generated projection');
    this.#observers.push(observer);
  }

  prepareProjection(tx: DatabaseTransaction, viewer: string) {
    if (importing(tx.db)) return false;
    return this.prepareActionScope(tx, viewer);
  }

  /** A fresh action must see all placement already committed, even while
   * background refresh defers projection during a history import. */
  prepareActionScope(tx: DatabaseTransaction, viewer: string) {
    if (!this.#maintenance.state(tx.db)?.seeded) return false;
    return projectionPosition(tx.db, viewer) === projectionLedgerHead(tx.db);
  }

  readonly #generation = new WeakMap<
    DatabaseTransaction,
    {
      topology: boolean;
      messages: Set<string>;
      askMessages: Set<string>;
      bodyMessages: Set<string>;
      newMessages: Set<string>;
      acceptedMessages: Map<string, AcceptedConversationMessage>;
      authors: Map<string, RecordIdentity>;
      places: Map<string, RecordIdentity>;
      permissions: Set<string>;
    }
  >();
  readonly #dirty = new WeakSet<DatabaseTransaction>();
  constructor(
    private db: ApplicationDatabase,
    private jobs: Jobs,
    private records: CommonRecords,
    private properties: Properties,
    config: ConfigurationStore,
    authors: AuthorLookup,
    private now = Date.now,
    grouping?: {
      judge: GroupingJudge;
      identityAuthors?: AuthorLookup;
      vectors?: GroupingVectors;
      teamSplitPending?(db: ReadDatabase, key: string): boolean;
    },
    generated?: GeneratedOptions,
    private readonly traceRebuild?: (
      tag: RebuildWrite,
      commit: () => void,
    ) => void,
    // Private fixture gate, checked before preparing the final write.
  ) {
    for (const kind of conversationEvents) db.changeLog.registerKind(kind, {});
    this.#projection = new ConversationProperties(properties, authors);
    if (grouping)
      this.grouping = new OutcomeGrouping(
        db,
        jobs,
        properties,
        config,
        grouping.identityAuthors ?? authors,
        grouping.judge,
        now,
        (tx, ids) => {
          this.#projection.invalidate(tx, ids);
          this.#schedule(tx);
        },
        grouping.vectors,
        grouping.teamSplitPending,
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
      handler: (ctx) => this.#refresh(ctx),
    });
    if (generated)
      this.#generated = new GeneratedJobs(
        db,
        jobs,
        properties,
        authors,
        (tx, viewer) => this.prepareProjection(tx, viewer),
        (db) => (importing(db) ? importInProgress : undefined),
        generated,
      );
    records.onProjectionChange((tx, change) => this.#change(tx, change));
  }

  #refresh(ctx: JobContext) {
    const admission = ctx.read((db) => {
      if (!this.jobs.isCurrentAttempt(db, ctx.job)) return;
      const binding = currentConversationBinding(db);
      if (!binding || !this.#maintenance.state(db)?.seeded)
        return { kind: 'idle' } as const;
      const early = !!this.#generated && importing(db);
      if (early && currentConversationPage(db, binding, '', 1).length > 0)
        return { kind: 'blocked' } as const;
      const viewer = binding.viewer;
      const work = readRebuild(db, viewer);
      return work
        ? ({ kind: 'resume', viewer, early, work } as const)
        : ({
            kind: 'plan',
            viewer,
            early,
            plan: prepareProject(db, viewer, 100, true),
          } as const);
    });
    if (!admission) return;
    if (admission.kind === 'blocked') return blocked(importInProgress);
    if (admission.kind === 'idle') {
      ctx.commitIfCurrent(guards, () => {});
      return;
    }
    const { viewer, early } = admission;
    if (admission.kind === 'resume') {
      return prepareRebuildStep(
        ctx,
        admission.work,
        (db) => this.jobs.isCurrentAttempt(db, ctx.job),
        !!this.#generated,
      ).then((step) => {
        if (step) this.#commitRebuild(ctx, viewer, early, step);
      });
    }
    if (admission.plan.kind === 'rebuild') {
      this.#commitRebuild(ctx, viewer, early, rebuildHandoff(admission.plan));
      return;
    }
    const plan = admission.plan;
    // This is the ordinary suffix path: no yield between reading its
    // committed inputs and reserving the writer on this worker.
    ctx.commitIfCurrent(guards, (tx) => {
      // An unsupported checkpoint version is not work we can resume.
      if (plan.kind === 'cached') clearRebuild(tx, viewer);
      const rows = publishProject(
        tx,
        viewer,
        plan,
        this.#projectionObserver(tx, viewer, early),
      );
      return this.#finishRefresh(tx, viewer, early, rows.length > 0);
    });
  }

  #commitRebuild(
    ctx: JobContext,
    viewer: string,
    early: boolean,
    step: ReturnType<typeof rebuildHandoff>,
  ) {
    const commit = () => {
      ctx.commitIfCurrent(guards, (tx) => {
        if (early !== (!!this.#generated && importing(tx.db)))
          return continueWith({});
        const result = step.commit(
          tx,
          this.#projectionObserver(tx, viewer, early),
          early
            ? undefined
            : () => {
                for (const observer of this.#observers)
                  observer.beforePrefixPublication?.(tx);
              },
        );
        if (result === 'continue') return continueWith({});
        const binding = currentConversationBinding(tx.db);
        return this.#finishRefresh(
          tx,
          viewer,
          early,
          !!binding &&
            currentConversationPage(tx.db, binding, '', 1).length > 0,
        );
      });
    };
    if (this.traceRebuild) this.traceRebuild(step.tag, commit);
    else commit();
  }

  #finishRefresh(
    tx: DatabaseTransaction,
    viewer: string,
    early: boolean,
    rows: boolean,
  ) {
    const after = projectionPosition(tx.db, viewer);
    const head = projectionLedgerHead(tx.db);
    if (!early && after === head && !hasRebuild(tx.db, viewer))
      this.jobs.unblock(tx, conversationProjectionHold);
    if ((!early || !rows) && after < head) return continueWith({});
  }

  seedGenerated(tx: DatabaseTransaction) {
    this.#generated?.seed(tx, true);
  }

  initialize(): void {
    this.#maintenance.initialize();
    this.jobs.registerRecovery((tx) => this.resumeProjection(tx));
  }

  resumeProjection(tx: DatabaseTransaction): void {
    const binding = currentConversationBinding(tx.db);
    if (
      binding &&
      (hasRebuild(tx.db, binding.viewer) ||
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
    clearRebuild(tx);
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
      bodyMessages: new Set(),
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
      const bodyOnly = new Set<string>();
      const placeMetadataOnly = new Set<string>();
      const identityOnly = new Set<string>();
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
        // Keep the live reply check atomic with the message that triggered
        // it. Imported pages never enter this path; they still use refresh.
        const acceptedOwnReply = () =>
          [...state.acceptedMessages.values()].some((message) => {
            if (!message.live || !message.replyContentChanged) return false;
            const author = tx.db
              .select({ author: sourceMessages.author })
              .from(sourceMessages)
              .where(eq(sourceMessages.id, message.id))
              .get()?.author;
            return (
              author?.sourceId === source.id && author.identifier === viewer
            );
          });
        if (
          topology &&
          !permissions.size &&
          (!importing(tx.db) || acceptedOwnReply())
        )
          project(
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
            if (!changed.has(id)) identityOnly.add(id);
            changed.add(id);
            asksChanged.add(id);
          }
        for (const ref of places.values())
          for (const id of generated.forPlace(tx.db, viewer, ref))
            if (!changed.has(id)) placeMetadataOnly.add(id);
      }
      if (source && state.bodyMessages.size) {
        for (const address of generated.forMessages(
          tx.db,
          source.identity.slackUserId,
          [...state.bodyMessages],
        )) {
          if (!asksChanged.has(address)) bodyOnly.add(address);
          identityOnly.delete(address);
          changed.add(address);
          asksChanged.add(address);
        }
      }
      for (const observer of this.#observers)
        observer.admitNewMessages(tx, state.newMessages, reshaped);
      for (const id of placeMetadataOnly) changed.add(id);
      generated.reconcile(tx, changed, retired, permissions);
      for (const observer of this.#observers)
        observer.reconcile(tx, {
          changed,
          asksChanged,
          bodyOnly,
          retired,
          reshaped,
          permissions,
          placeMetadataOnly,
          identityOnly,
          transfers,
          growth,
          acceptedMessages: [...state.acceptedMessages.values()],
        });
    });
    return changes;
  }

  #schedule(tx: DatabaseTransaction, topology = true, imported = false): void {
    const changes = imported ? undefined : this.#collect(tx);
    if (changes && topology) changes.topology = true;
    if (this.#dirty.has(tx)) return;
    this.#dirty.add(tx);
    if (imported && this.jobs.hasObligation(tx, refreshKey)) return;
    this.jobs.enqueue(tx, {
      type: refresh,
      key: refreshKey,
      payload: {},
    });
  }

  #change(tx: DatabaseTransaction, input: RecordProjectionChange): void {
    switch (input.kind) {
      case 'message-body':
        this.messageBodyChanged(tx, input.id);
        break;
      case 'message': {
        const message = tx.db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, input.id))
          .get()!;
        const imported = this.records.isHistoryPage(tx);
        const simplePart = this.#maintenance.place(
          tx,
          message.sourceId,
          message.placeId,
          message.id,
          imported,
          input.change === 'new',
        );
        maintainLinks(tx, message, this.now());
        this.grouping?.sourceMessageChanged(
          tx,
          message.id,
          input.removedReferences,
          input.previousAuthor,
          simplePart && partId(simplePart.unit, simplePart.anchor),
        );
        this.#projection.invalidate(tx, [messageRef(message.id)]);
        if (!imported) {
          const changes = this.#collect(tx);
          if (changes) {
            const restored = this.records.isOriginalsFetch(tx);
            const live = !restored && !this.records.isReconciliationPage(tx);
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
            if (input.change === 'new' && !restored)
              changes.newMessages.add(message.id);
          }
        }
        break;
      }
      case 'place': {
        if (input.change === 'access-changed') break;
        const place = tx.db
          .select()
          .from(sourcePlaces)
          .where(eq(sourcePlaces.id, input.id))
          .get()!;
        if (input.groupingPlaceChanged) {
          this.groupingMaterialChanged(tx, 'source-place:' + input.id);
          this.grouping?.placeMetadataChanged(tx, place);
        }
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
      case 'account-access': {
        if (input.kind === 'account' && input.authorKindChanged) {
          this.authorsChanged(tx, [input.authorKindChanged]);
          this.groupingMaterialChanged(
            tx,
            'participant-account-access:' + input.id,
          );
        }
        if (input.kind === 'account' && !input.authorKindChanged) break;
        const account = tx.db
          .select({
            sourceId: sourceAccounts.sourceId,
            identifier: sourceAccounts.identifier,
          })
          .from(sourceAccounts)
          .where(eq(sourceAccounts.id, input.id))
          .get();
        if (account && input.kind === 'account-access') {
          this.#collect(tx)?.authors.set(authorKey(account), account);
          this.grouping?.authorsChanged(tx, [account]);
          this.groupingMaterialChanged(
            tx,
            'participant-account-access:' + input.id,
            !input.visible,
          );
        }
        this.groupingMaterialChanged(
          tx,
          'source-account:' + input.id,
          input.kind === 'account-access' && !input.visible,
        );
        break;
      }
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
        if (this.#generated) {
          this.jobs.unblock(tx, importInProgress, importQuietMs);
          this.#generated.seed(tx);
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
    this.grouping.invalidate(tx, ref, { denied });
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
  ): Row[] {
    return project(
      tx,
      viewer,
      this.#projectionObserver(tx, viewer, early),
      pageSize,
    );
  }

  /** Notify after changing a paired body in the writer transaction. This is
   * model input only: never synthesize a live reply or a topology change. */
  messageBodyChanged(tx: DatabaseTransaction, messageId: string) {
    this.grouping?.sourceMessageChanged(tx, messageId);
    const unit = tx.db
      .select({ id: conversationMembership.unitId })
      .from(conversationMembership)
      .where(eq(conversationMembership.messageId, messageId))
      .get();
    if (unit) this.grouping?.unitsDirty(tx, [unit.id]);
    this.#collect(tx)?.bodyMessages.add(messageId);
  }

  #projectionObserver(
    tx: DatabaseTransaction,
    viewer: string,
    early: boolean,
  ): ProjectionChanges | undefined {
    const generated = this.#generated;
    if (!generated) return;
    return (changed, retired, imported, reshaped, transfers, growth) => {
      const touched = new Set([
        ...changed.map(({ id }) => id),
        ...generated.forMessages(tx.db, viewer, imported),
      ]);
      const dropped = new Set(retired.map(({ id }) => id));
      if (!early) generated.reconcile(tx, touched, dropped, new Set());
      for (const observer of this.#observers)
        if (!early || observer.observeImportPrefix)
          observer.reconcile(tx, {
            changed: touched,
            asksChanged: touched,
            retired: dropped,
            reshaped,
            permissions: new Set(),
            deferRefresh: true,
            transfers,
            growth,
          });
    };
  }

  #current(tx: DatabaseTransaction, viewer: string): Row[] {
    if (!this.#maintenance.state(tx.db)?.seeded)
      throw new ConversationUnavailable();
    return this.#project(tx, viewer);
  }

  #messages(db: ReadDatabase, row: Row): StoredMessage[] {
    const indexed = new Map(
      db
        .select()
        .from(sourceMessages)
        .where(inArray(sourceMessages.id, row.members))
        .all()
        .map((message) => [message.id, message]),
    );
    return row.members.map((id) => {
      const message = indexed.get(id);
      if (!message) throw new ConversationUnavailable();
      return message;
    });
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
    this.#publishRules(tx, row, this.#messages(tx.db, row), binding.viewer);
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

  #prepare(tx: DatabaseTransaction, address: string, viewer: string) {
    const rows = this.#current(tx, viewer);
    const found = destinations(tx.db, address, viewer, rows);
    const row = found.length === 1 ? found[0] : undefined;
    if (row) this.#publishRules(tx, row, this.#messages(tx.db, row), viewer);
    return { rows, found, row };
  }

  #assemble(
    db: ReadDatabase,
    viewer: string,
    rows: Row[],
    found: Row[],
    generated = false,
    lifecycle = false,
    asks = false,
  ) {
    if (!found.length) return { kind: 'not_found' } as const;
    const explain = (row: Row) =>
      row.explanations.map((bundle) => ({
        support: bundle.flatMap((input) => {
          const captured = captureLastKnownProof(
            db,
            this.properties,
            viewer,
            input,
          );
          if (!captured) throw new PropertyAccessError();
          return input.disclose === false ? [] : [captured];
        }),
      }));
    if (found.length > 1) {
      const choices = found
        .map((row) => {
          explain(row); // Hidden support can still affect a destination's membership.
          return summary(row.id, this.#messages(db, row));
        })
        .sort(
          (a, b) =>
            a.startedAt - b.startedAt || compareKey(a.address, b.address),
        );
      return { kind: 'choices', choices } as const;
    }
    const row = found[0]!;
    const messages = this.#messages(db, row);
    const properties = this.#projection.read(db, row.id);
    const stats = summary(row.id, messages);
    if (
      properties.messageCount.state !== 'set' ||
      properties.messageCount.value !== stats.messageCount ||
      properties.startedAt.state !== 'set' ||
      properties.startedAt.value !== stats.startedAt ||
      properties.lastActivityAt.state !== 'set' ||
      properties.lastActivityAt.value !== stats.lastActivityAt
    )
      throw new ConversationUnavailable();
    const links = visibleLinks(db, row, rows, viewer, this.properties);
    const mergeExplanations = explain(row);
    return {
      kind: 'row',
      row: {
        address: row.id,
        properties: {
          ...properties,
          ...(generated
            ? generatedProjection(db, this.properties, row.id)
            : {}),
          ...(lifecycle
            ? Object.assign(
                {},
                ...this.#observers.map((observer) =>
                  observer.project(db, row.id),
                ),
              )
            : {}),
          ...(asks
            ? Object.assign(
                {},
                ...this.#observers.map((observer) =>
                  observer.projectAsks?.(db, row.id),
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
    return this.db.transaction((tx) => {
      const { rows, found } = this.#prepare(tx, address, viewer);
      return this.#assemble(tx.db, viewer, rows, found);
    });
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

  #installationSource(db: ReadDatabase) {
    if (!this.#maintenance.state(db)?.seeded)
      throw new ConversationUnavailable();
    const source = readSlackSource(db);
    return source?.status === 'connected' && !source.health.accessIssue
      ? source
      : undefined;
  }

  /** Mutable projection, retirement, and rule publication on the owner. */
  prepareInstallationRead(tx: DatabaseTransaction, address: string) {
    const source = this.#installationSource(tx.db);
    if (!source) return;
    const viewer = source.identity.slackUserId;
    try {
      const { row } = this.#prepare(tx, address, viewer);
      return { sourceId: source.id, viewer, row };
    } catch (error) {
      if (error instanceof PropertyAccessError)
        throw new ConversationUnavailable();
      throw error;
    }
  }

  /** Called on the writer stack after commit and synchronous notifications. */
  sealInstallationRead(
    db: ReadDatabase,
    address: string,
    prepared: ReturnType<Conversations['prepareInstallationRead']>,
    generated = false,
    lifecycle = false,
    asks = false,
  ) {
    const source = this.#installationSource(db);
    if (!source) return { kind: 'not_found' } as const;
    const viewer = source.identity.slackUserId;
    if (prepared?.sourceId !== source.id || prepared.viewer !== viewer)
      throw new ConversationUnavailable();
    // A hook can leave new replay work to do; only a fresh mutable turn
    // may do that work.
    const rows = settledProjection(db, viewer);
    if (!rows) throw new ConversationUnavailable();
    const found = destinations(db, address, viewer, rows);
    if (found.length === 1) {
      const row = found[0]!;
      const previous = prepared.row;
      if (
        row.id !== previous?.id ||
        row.members.length !== previous.members.length ||
        row.members.some((id, i) => id !== previous.members[i])
      )
        throw new ConversationUnavailable();
    }
    try {
      return this.#assemble(
        db,
        viewer,
        rows,
        found,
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

  /** In-transaction projection for writer clients. HTTP seals after commit. */
  readInstallation(
    tx: DatabaseTransaction,
    address: string,
    generated = false,
    lifecycle = false,
    asks = false,
  ) {
    const prepared = this.prepareInstallationRead(tx, address);
    return this.sealInstallationRead(
      tx.db,
      address,
      prepared,
      generated,
      lifecycle,
      asks,
    );
  }

  scopeOf(address: string, viewer: string): ConversationScope | undefined {
    return this.db.transaction((tx) => {
      const result = this.currentScope(tx, address, viewer, 'read');
      return result.kind === 'row' ? result.scope : undefined;
    });
  }

  hasGeneratedPropertiesObligation(tx: DatabaseTransaction, address: string) {
    return this.#generated?.hasPropertiesObligation(tx, address) ?? false;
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
      if (this.prepareActionScope(tx, viewer))
        return projectedConversationScope(tx.db, binding, address);
      if (intent === 'action') return { kind: 'catching_up' } as const;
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
    const ids = new Set(scope.messageIds);
    return this.db.transaction((tx) =>
      this.#current(tx, viewer)
        .filter((row) => row.members.some((id) => ids.has(id)))
        .map((row) => row.id),
    );
  }

  /** Internal lookup for a source-driven consumer, never an address export for a hidden row. */
  addressOf(messageId: string, viewer: string): string | undefined {
    return this.db.transaction(
      (tx) =>
        this.#current(tx, viewer).find((row) => row.members.includes(messageId))
          ?.id,
    );
  }
}
