import { referenceAddress } from '@accomplice/markdown';
import { digest } from '../policy/unstructured/recipe.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { asksRecipe } from '@accomplice/ai';
import type { ConversationAsks, Ask } from '@accomplice/contract';
import {
  captureConversationPermission,
  captureNormalizedBodies,
  currentConversationBinding,
  currentConversationHistoryImport,
  currentConversationRow,
  currentConversationPage,
  currentConversationAddress,
  currentConversationMessage,
  currentConversationMessages,
  rowItemId,
  rowMaterial,
  type ConversationBinding,
  type ConversationProjectionObserver,
} from '@accomplice/conversations';
import {
  blocked,
  continueWith,
  type Jobs,
  type JobContext,
  type DomainGuards,
  type Disposition,
} from '@accomplice/jobs';
import {
  PropertyAccessError,
  type ModelDetails,
  type ModelRecipeRoute,
  type PropertyValue,
  type Properties,
} from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { asksTiming } from '../tuning.js';
import {
  admitMessages,
  capture,
  gather,
  generationFingerprint,
  attentionPermits,
  captureModelMessages,
  modelBodiesCurrent,
  readableMemberIds,
  isOwn,
  unique,
  type AskProfile,
  type InputsPort,
} from './inputs.js';
import {
  asksPrompt,
  generationSchema,
  checkSchema,
  admitResult,
} from './recipe.js';
import { publishLedger } from './reconcile.js';
import {
  attentionAskRowState as states,
  attentionAsks as asks,
  attentionAskSupport as supports,
} from './schema.js';
import {
  asWire,
  askKey,
  eraseUnsupportedHistory,
  evidenceOf,
  handlingEvidence,
  introducedIn,
  ref,
  rowAsks,
  rowState,
  stateKey,
  transition,
  type RowState,
} from './storage.js';

import {
  askCheckingSlot,
  askSlot,
  askSnapshot as snapshotSchema,
} from './view-read.js';

const slot = askSlot.name;
const flag = askCheckingSlot.name;
const pending: ConversationAsks = {
  state: 'pending',
  stale: false,
  checking: false,
};
const generate = 'attention.asks.generate';
const check = 'attention.asks.check';
const seed = 'attention.asks.seed';
const seedKey = seed + ':installation';
const addressSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const rowPayload = z.strictObject({ address: addressSchema });
const generatePayload = rowPayload.extend({
  // A parked generation still needs a fresh trigger sequence if an explicit
  // reply check publishes a newer ledger before the prerequisite is ready.
  basis: z
    .tuple([
      z.int().nonnegative(),
      z.int().nonnegative(),
      z.int().nonnegative(),
    ])
    .optional(),
});
const checkPayload = rowPayload.extend({ generation: z.int().positive() });
const idle: DomainGuards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};
const retry = { kind: 'safe', maxAttempts: 4, baseDelayMs: 1_000 } as const;
const heldSource = (sourceId: string) => 'attention-source-held:' + sourceId;
const dispatchFor = (binding: ConversationBinding) => (db: ReadDatabase) =>
  binding.dispatchAllowed(db) ? undefined : heldSource(binding.sourceId);
const heldCheck = (address: string) => 'attention-check-active:' + address;
const heldProjection = 'attention-asks-projection';
const heldImport = 'attention-history-import';
const profileClock = (viewer: string) => 'attention-profile:' + viewer;
const work = (type: typeof generate | typeof check, address: string) => ({
  type,
  key: type + ':' + address,
  payload: { address },
});
const cleared = {
  pendingGeneration: null,
  triggerId: null,
  triggerVersion: null,
  triggerPlaceRef: null,
  triggerJobId: null,
};
type Changes = Parameters<ConversationProjectionObserver['reconcile']>[1];

type Guards = DomainGuards & {
  dispatchBlock(db: ReadDatabase): string | undefined;
};
export interface AttentionOptions extends InputsPort {
  now?: () => number;
  modelConfigured?(tx: DatabaseTransaction): boolean;
  selectRoute?(
    db: ReadDatabase,
    mode: 'generate' | 'check',
  ): ModelRecipeRoute | undefined;
  exhaustReplyRetry?(
    tx: DatabaseTransaction,
    key: string,
    job: { id: number; lastTriggerSeq: number },
  ): boolean;
  stoppedReplyRetry?(db: ReadDatabase, key: string, jobId: number): boolean;
  retireReplyRetry?(tx: DatabaseTransaction, key: string, jobId: number): void;
  interruptedReply?(
    db: ReadDatabase,
    key: string,
    jobId: number,
    trigger?: number,
  ): boolean;
  prepareProjection(tx: DatabaseTransaction, viewer: string): boolean;
  generate<T>(
    job: JobContext,
    prompt: string,
    schema: z.ZodType<T>,
    guards: Guards,
    payload: { address: string; generation?: number },
    validate: (result: T) => boolean,
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | { kind: 'result'; value: T; provenance: ModelDetails }
  >;
  onOutcome?: (outcome: string, durationMs?: number) => void;
}

export class Attention {
  readonly #model;
  readonly #checking;
  readonly #now;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly properties: Properties,
    private readonly jobs: Jobs,
    private readonly options: AttentionOptions,
  ) {
    this.#now = options.now ?? Date.now;
    properties.defineProperty(askSlot);
    properties.defineProperty(askCheckingSlot);
    this.#model = properties.registerAsksProjection((material) =>
      material.startsWith(profileClock('')),
    );
    this.#checking = properties.registerRuleProjection('conversation', flag);
    database.changeLog.registerKind('attention.ask.changed', { askId: 'id' });
    jobs.defineJobType({
      type: generate,
      payload: generatePayload,
      keyFor: ({ address }) => work(generate, address).key,
      debounceMs: asksTiming.pauseMs,
      maxWaitMs: asksTiming.maxWaitMs,
      priorityClass: 'background',
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { address }) => this.#run(job, address),
    });
    jobs.defineJobType({
      type: check,
      payload: checkPayload,
      keyFor: ({ address }) => work(check, address).key,
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'live',
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { address, generation }) =>
        this.#run(job, address, generation),
      onDead: (tx, { address, generation }, job) => {
        const owner = this.#ownerForJob(tx.db, address, job.id);
        if (owner?.pendingGeneration === generation) {
          if (
            this.jobs.wasLeaseExhausted(tx.db, job.id, job.lastTriggerSeq) &&
            this.options.interruptedReply?.(
              tx.db,
              work(check, address).key,
              job.id,
              job.lastTriggerSeq,
            )
          ) {
            this.#releaseChecking(tx, owner);
            return;
          }
          if (
            this.options.exhaustReplyRetry?.(tx, work(check, address).key, job)
          )
            this.#releaseChecking(tx, owner);
          else this.#clear(tx, owner, false);
          this.#refresh(tx, owner.address, true);
          this.database.afterCommit(tx, () =>
            this.options.onOutcome?.('check-exhausted'),
          );
        }
      },
    });
    jobs.defineJobType({
      type: seed,
      payload: z.strictObject({ after: z.string() }),
      keyFor: () => seedKey,
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'background',
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { after }) => {
        if (job.read(currentConversationHistoryImport))
          return blocked(heldImport);
        // Give projection and its observer a separate commit before enumerating.
        const ready = database.transaction((tx) => {
          const binding = currentConversationBinding(tx.db);
          return !!binding && options.prepareProjection(tx, binding.viewer);
        });
        if (!ready && job.read(currentConversationBinding))
          return blocked(heldProjection);
        job.commitIfCurrent(idle, (tx) => {
          const binding = currentConversationBinding(tx.db);
          if (!binding || !ready) return;
          this.#ensureProfile(tx, binding.viewer);
          const rows = currentConversationPage(
            tx.db,
            binding,
            after,
            asksTiming.seedBatch,
          );
          for (const { address } of rows) {
            const owner = this.#ensureRow(tx, binding.viewer, address);
            this.#recoverCheck(tx, owner);
            const value = properties.readValue(tx, ref(address), slot);
            const same =
              value.state !== 'pending' &&
              value.stale &&
              this.#routeMatches(tx.db, value) &&
              owner.generationFingerprint &&
              this.#captureInput(tx, binding, address).fingerprint ===
                owner.generationFingerprint;
            if (same) this.#model.setStale(tx, owner.rowItemId, false);
            else if (value.state === 'pending' || value.stale)
              this.#refresh(tx, address);
          }
          if (rows.length === asksTiming.seedBatch)
            return continueWith({ after: rows.at(-1)!.address });
        });
      },
    });
    jobs.registerRecovery((tx) => this.seed(tx));
  }

  /** Is the model that made these asks still the one its own step would use? */
  #routeMatches(db: ReadDatabase, value: PropertyValue) {
    if (!this.options.selectRoute) return true;
    const details = value.provenance?.details;
    if (!details || !('profileId' in details)) return false;
    const mode = ('mode' in details && details.mode) || 'generate';
    return !!this.options.selectRoute(db, mode)?.made(details);
  }

  #ensureRow(
    tx: DatabaseTransaction,
    viewer: string,
    address: string,
  ): RowState {
    return (
      rowState(tx.db, viewer, address) ??
      tx.db
        .insert(states)
        .values({ viewerId: viewer, rowItemId: rowItemId(address), address })
        .returning()
        .get()
    );
  }

  #ensureProfile(tx: DatabaseTransaction, viewer: string) {
    const key = profileClock(viewer);
    if (this.properties.materialVersion(tx.db, key) === null) {
      this.properties.materialAccessGained(tx, [key]);
      this.properties.materialChanged(tx, key, 1);
    }
  }

  profileRowChanged(tx: DatabaseTransaction, address: string) {
    this.#refresh(tx, address, true);
  }

  requesterRows(
    db: ReadDatabase,
    viewer: string,
    requester: string,
    page: { after: string; limit: number },
  ) {
    return db
      .select({ id: asks.rowItemId })
      .from(asks)
      .where(
        and(
          eq(asks.viewerId, viewer),
          eq(asks.asker, requester),
          sql`${asks.rowItemId} > ${rowItemId(page.after)}`,
        ),
      )
      .groupBy(asks.rowItemId)
      .orderBy(asks.rowItemId)
      .limit(page.limit)
      .all()
      .map(({ id }) => id.slice(2));
  }

  profileChanged(tx: DatabaseTransaction, viewer: string) {
    this.#ensureProfile(tx, viewer);
    const key = profileClock(viewer);
    this.properties.materialChanged(
      tx,
      key,
      this.properties.materialVersion(tx.db, key)! + 1,
    );
    this.jobs.retireUnclaimed(tx, seedKey);
    this.seed(tx);
  }

  seed(tx: DatabaseTransaction, restart = false) {
    if (this.options.modelConfigured?.(tx) === false) return;
    if (restart || !this.jobs.hasObligation(tx, seedKey))
      this.jobs.enqueue(tx, {
        type: seed,
        key: seedKey,
        payload: { after: '' },
      });
  }

  projectionReady(tx: DatabaseTransaction) {
    this.jobs.unblock(tx, heldProjection);
    this.seed(tx);
  }

  historyFinished(tx: DatabaseTransaction) {
    this.jobs.unblock(tx, heldImport);
    this.seed(tx);
  }

  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, heldSource(sourceId));
  }

  #ownerForJob(db: ReadDatabase, address: string, id: number) {
    return db
      .select()
      .from(states)
      .where(
        and(
          eq(states.rowItemId, rowItemId(address)),
          eq(states.triggerJobId, id),
        ),
      )
      .get();
  }

  rebindInterruptedGeneration(
    tx: DatabaseTransaction,
    address: string,
    key: string,
  ) {
    const binding = currentConversationBinding(tx.db);
    if (
      !binding ||
      !currentConversationRow(tx.db, binding, address) ||
      !rowState(tx.db, binding.viewer, address) ||
      work(generate, address).key !== key
    )
      return;
    return this.#refresh(tx, address);
  }

  #refresh(tx: DatabaseTransaction, address: string, force = false) {
    if (this.options.modelConfigured?.(tx) === false) return;
    const request = work(generate, address);
    if (!force && this.jobs.hasObligation(tx, request.key)) return;
    const binding = currentConversationBinding(tx.db);
    const owner = binding && rowState(tx.db, binding.viewer, address);
    if (force && owner) this.jobs.wakeChangedModelInput(tx, request.key);
    return this.jobs.enqueue(
      tx,
      !owner || !binding
        ? request
        : {
            ...request,
            payload: {
              address,
              basis: [
                owner.inputRevision,
                owner.acceptedSequence,
                this.properties.materialVersion(
                  tx.db,
                  profileClock(binding.viewer),
                ) ?? 0,
              ],
            },
          },
    );
  }

  #captureInput(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    address: string,
    checkInput?: Parameters<typeof gather>[6],
  ) {
    const row = currentConversationRow(tx.db, binding, address)!;
    const basis = captureConversationPermission(
      tx,
      this.properties,
      binding,
      row,
    );
    return gather(
      tx.db,
      this.properties,
      this.options,
      binding,
      address,
      basis,
      checkInput,
      attentionPermits(tx, this.properties, this.options, binding),
    );
  }

  #setChecking(tx: DatabaseTransaction, address: string, value: boolean) {
    const item = ref(address);
    const basis = capture(tx.db, [rowMaterial(item.itemId)]);
    this.#checking(
      tx,
      item,
      basis
        ? {
            base: {
              value: { state: 'set', value },
              ruleId: 'attention-asks-check',
              ruleVersion: 1,
              support: basis,
            },
          }
        : { pending: true },
    );
  }

  #clear(tx: DatabaseTransaction, owner: RowState, retire: boolean) {
    if (owner.pendingGeneration === null) return;
    if (owner.triggerJobId !== null) {
      const { key } = work(check, owner.address);
      if (retire) this.jobs.retireHandler(tx, key, owner.triggerJobId);
      this.options.retireReplyRetry?.(tx, key, owner.triggerJobId);
    }
    tx.db
      .update(states)
      .set(cleared)
      .where(stateKey(owner.viewerId, owner.address))
      .run();
    this.#releaseChecking(tx, owner);
  }

  #releaseChecking(tx: DatabaseTransaction, owner: RowState) {
    if (this.#isChecking(tx.db, owner.address))
      this.#setChecking(tx, owner.address, false);
    this.jobs.unblock(tx, heldCheck(owner.address));
  }

  #isChecking(db: ReadDatabase, address: string) {
    const marker = this.properties.readValue(db, ref(address), flag);
    return marker.state === 'set' && marker.value === true;
  }

  releaseInterruptedReply(tx: DatabaseTransaction, key: string, jobId: number) {
    if (!key.startsWith(check + ':')) return;
    const owner = this.#ownerForJob(tx.db, key.slice(check.length + 1), jobId);
    if (
      owner?.triggerJobId === jobId &&
      currentConversationBinding(tx.db)?.dispatchAllowed(tx.db)
    )
      this.#releaseChecking(tx, owner);
  }

  transferReplyCarrier(
    tx: DatabaseTransaction,
    key: string,
    oldJobId: number,
    newJobId: number,
  ) {
    if (!key.startsWith(check + ':')) return;
    const owner = this.#ownerForJob(
      tx.db,
      key.slice(check.length + 1),
      oldJobId,
    );
    if (!owner) return;
    tx.db
      .update(states)
      .set({ triggerJobId: newJobId })
      .where(stateKey(owner.viewerId, owner.address))
      .run();
  }

  rebindInterruptedReply(tx: DatabaseTransaction, key: string, jobId: number) {
    if (!key.startsWith(check + ':')) return;
    const address = key.slice(check.length + 1);
    const owner = this.#ownerForJob(tx.db, address, jobId);
    const binding = currentConversationBinding(tx.db);
    if (
      !owner ||
      !binding ||
      owner.viewerId !== binding.viewer ||
      owner.triggerJobId !== jobId ||
      owner.pendingGeneration === null ||
      !owner.triggerId ||
      this.jobs.hasObligation(tx, key)
    )
      return;
    const reply = currentConversationMessage(tx.db, binding, owner.triggerId);
    if (
      !reply ||
      reply.address !== address ||
      reply.deleted ||
      reply.missing ||
      reply.version !== owner.triggerVersion
    )
      return;
    const id = this.#enqueueCheck(tx, owner, owner.pendingGeneration);
    tx.db
      .update(states)
      .set({ triggerJobId: id })
      .where(stateKey(owner.viewerId, address))
      .run();
    return id;
  }

  #enqueueCheck(tx: DatabaseTransaction, owner: RowState, generation: number) {
    const request = work(check, owner.address);
    return this.jobs.enqueue(tx, {
      ...request,
      payload: { address: owner.address, generation },
      priority: this.jobs.tuning.maxBasePriority,
    });
  }

  #startCheck(
    tx: DatabaseTransaction,
    owner: RowState,
    trigger: { id: string; version: number; placeRef: string },
    advance: boolean,
  ) {
    if (owner.triggerJobId !== null) {
      this.options.retireReplyRetry?.(
        tx,
        work(check, owner.address).key,
        owner.triggerJobId,
      );
      this.jobs.retireHandler(
        tx,
        work(check, owner.address).key,
        owner.triggerJobId,
      );
    }
    const generation = owner.replyGeneration + (advance ? 1 : 0);
    const obligation = this.#enqueueCheck(tx, owner, generation);
    tx.db
      .update(states)
      .set({
        replyGeneration: generation,
        pendingGeneration: generation,
        triggerId: trigger.id,
        triggerVersion: trigger.version,
        triggerPlaceRef: trigger.placeRef,
        triggerJobId: obligation,
      })
      .where(stateKey(owner.viewerId, owner.address))
      .run();
    if (advance || owner.pendingGeneration === null)
      this.#setChecking(tx, owner.address, true);
  }

  #recoverCheck(tx: DatabaseTransaction, owner: RowState) {
    if (
      owner.pendingGeneration === null ||
      !owner.triggerId ||
      owner.triggerVersion === null
    )
      return;
    const binding = currentConversationBinding(tx.db);
    const trigger =
      binding?.viewer === owner.viewerId &&
      currentConversationMessage(tx.db, binding, owner.triggerId);
    if (
      !trigger ||
      trigger.deleted ||
      trigger.missing ||
      trigger.address !== owner.address ||
      trigger.version !== owner.triggerVersion ||
      this.properties.readValue(tx, ref(owner.address), slot).state !== 'set'
    ) {
      this.#clear(tx, owner, true);
      this.#refresh(tx, owner.address);
      return;
    }
    const status =
      owner.triggerJobId === null
        ? undefined
        : this.jobs.status(tx.db, owner.triggerJobId);
    if (
      status !== 'pending' &&
      status !== 'running' &&
      status !== 'blocked' &&
      !(
        owner.triggerJobId !== null &&
        this.options.interruptedReply?.(
          tx.db,
          work(check, owner.address).key,
          owner.triggerJobId,
        )
      ) &&
      !(
        owner.triggerJobId !== null &&
        this.options.stoppedReplyRetry?.(
          tx.db,
          work(check, owner.address).key,
          owner.triggerJobId,
        )
      )
    )
      this.#startCheck(tx, owner, trigger, false);
  }

  reconcile(
    tx: DatabaseTransaction,
    {
      asksChanged,
      bodyOnly,
      retired,
      reshaped,
      transfers,
      acceptedMessages,
      permissions,
      deferRefresh,
    }: Changes,
  ) {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return; // Stored permission loss is handled by materialLost.
    this.#ensureProfile(tx, binding.viewer);
    const touched = new Set(asksChanged);
    for (const transfer of transfers ?? []) {
      for (const ask of introducedIn(
        tx.db,
        binding.viewer,
        transfer.from,
        transfer.messageId,
      )) {
        const moved = {
          ...ask,
          rowItemId: rowItemId(transfer.to),
          conversationId: transfer.to,
          mergeOrigin: ask.mergeOrigin || !!transfer.mergeOrigin,
        };
        tx.db
          .update(asks)
          .set(moved)
          .where(askKey(binding.viewer, ask.askId))
          .run();
        transition(
          tx,
          moved,
          'moved',
          this.#now(),
          transfer.mergeOrigin ? { operationRef: transfer.mergeOrigin } : {},
        );
        tx.recordChange({
          kind: 'attention.ask.changed',
          subjectKind: 'conversation',
          subjectId: moved.rowItemId,
          data: { askId: ask.askId },
        });
      }
    }
    for (const address of new Set([...reshaped, ...retired])) {
      const owner = rowState(tx.db, binding.viewer, address);
      if (owner) {
        this.#clear(tx, owner, true);
        tx.db
          .update(states)
          .set({
            topology: owner.topology + 1,
            inputRevision: owner.inputRevision + 1,
            handledIds: [],
          })
          .where(stateKey(binding.viewer, address))
          .run();
      }
      this.#model.reset(tx, rowItemId(address));
      if (retired.has(address)) {
        this.jobs.retireUnclaimed(tx, work(generate, address).key);
        tx.db
          .delete(asks)
          .where(
            and(
              eq(asks.viewerId, binding.viewer),
              eq(asks.rowItemId, rowItemId(address)),
            ),
          )
          .run();
        continue;
      }
      touched.add(address);
    }
    // Keep wording and status proof on a move only when its source messages
    // remain within the exact destination and its access proof still holds.
    for (const address of reshaped) {
      const ids = new Set(
        currentConversationMessages(tx.db, binding, address).map(
          ({ id }) => id,
        ),
      );
      for (const ask of rowAsks(tx.db, binding.viewer, address)) {
        if (!ids.has(ask.introductionId)) {
          tx.db.delete(asks).where(askKey(binding.viewer, ask.askId)).run();
        } else {
          const edges = tx.db
            .select()
            .from(supports)
            .where(
              and(
                eq(supports.viewerId, ask.viewerId),
                eq(supports.askId, ask.askId),
              ),
            )
            .all();
          const cut = [
            ...new Set(
              edges
                .filter(
                  (edge) =>
                    edge.materialRef.startsWith('source-message:') &&
                    !ids.has(edge.materialRef.slice('source-message:'.length)),
                )
                .map(({ ownerOrdinal }) => ownerOrdinal),
            ),
          ];
          const description = edges
            .filter(({ ownerOrdinal }) => ownerOrdinal === 0)
            .map(evidenceOf);
          if (
            cut.includes(0) ||
            !description.length ||
            !this.properties.materialSnapshotAccessible(tx.db, description, {
              lastKnown: true,
            })
          ) {
            if (!cut.includes(0)) cut.push(0);
            tx.db
              .update(asks)
              .set({ text: '' })
              .where(askKey(binding.viewer, ask.askId))
              .run();
          }
          eraseUnsupportedHistory(tx, ask, cut);
          if (ask.handlingOrdinal !== null && cut.includes(ask.handlingOrdinal))
            tx.db
              .update(asks)
              .set({ handlingOrdinal: null })
              .where(askKey(binding.viewer, ask.askId))
              .run();
        }
      }
    }
    if (permissions.has(binding.sourceId)) this.seed(tx);
    if (deferRefresh && touched.size) {
      // Replay can surface a whole imported suffix at once. Start the cursor
      // over rather than fan out per-row work in the projection transaction.
      this.seed(tx, true);
    }

    const triggers = new Map<
      string,
      NonNullable<ReturnType<typeof currentConversationMessage>>
    >();
    const peers = new Map<
      string,
      NonNullable<ReturnType<typeof currentConversationMessage>>
    >();
    const later = (
      first: NonNullable<ReturnType<typeof currentConversationMessage>>,
      second: NonNullable<ReturnType<typeof currentConversationMessage>>,
    ) =>
      (first.at ?? 0) > (second.at ?? 0) ||
      (first.at === second.at && first.id > second.id);
    const refreshTrigger = new Set<string>();
    let profile: AskProfile | undefined;
    const currentProfile = () =>
      (profile ??= this.options.profile(tx.db, binding));
    for (const accepted of acceptedMessages ?? []) {
      if (accepted.change === 'deleted') continue;
      const address = currentConversationAddress(tx.db, binding, accepted.id);
      if (!address || reshaped.has(address) || retired.has(address)) continue;
      if (!accepted.live || !accepted.replyContentChanged) {
        const owner = rowState(tx.db, binding.viewer, address);
        if (owner?.triggerId === accepted.id) refreshTrigger.add(address);
        continue;
      }
      const owner = rowState(tx.db, binding.viewer, address);
      if (
        !owner?.acceptedRevision ||
        this.properties.readValue(tx, ref(address), slot).state !== 'set'
      )
        continue;
      const reply = currentConversationMessage(tx.db, binding, accepted.id);
      if (
        !reply ||
        reply.missing ||
        reply.deleted ||
        (reply.version === owner.triggerVersion && reply.id === owner.triggerId)
      )
        continue;
      if (isOwn(reply.author, currentProfile())) {
        const previous = triggers.get(address);
        if (!previous || later(reply, previous)) triggers.set(address, reply);
      } else if (
        reply.author &&
        accepted.change === 'new' &&
        binding.dispatchAllowed(tx.db)
      ) {
        const previous = peers.get(address);
        if (!previous || later(reply, previous)) peers.set(address, reply);
      }
    }
    for (const address of new Set([
      ...touched,
      ...refreshTrigger,
      ...peers.keys(),
    ])) {
      if (retired.has(address)) continue;
      const missingBodyOnly =
        bodyOnly?.has(address) &&
        (() => {
          const ids = readableMemberIds(
            currentConversationMessages(tx.db, binding, address),
          );
          return captureNormalizedBodies(tx.db, ids).size < ids.length;
        })();
      if (touched.has(address) && !missingBodyOnly)
        this.#model.setStale(tx, rowItemId(address), true);
      if (deferRefresh && !reshaped.has(address)) continue;
      const owner = this.#ensureRow(tx, binding.viewer, address);
      if (missingBodyOnly) this.#clear(tx, owner, true);
      // Body-only notifications already have an independent exact fence.
      // Do not supersede an in-flight attempt merely for a duplicate notice.
      if (touched.has(address) && !bodyOnly?.has(address))
        tx.db
          .update(states)
          .set({ inputRevision: owner.inputRevision + 1 })
          .where(stateKey(binding.viewer, address))
          .run();
      const trigger = triggers.get(address);
      const peer = peers.get(address);
      const currentReply =
        owner.triggerId &&
        currentConversationMessage(tx.db, binding, owner.triggerId);
      if (
        peer &&
        (!trigger || later(peer, trigger)) &&
        currentReply &&
        later(peer, currentReply)
      ) {
        this.#clear(tx, owner, true);
        this.#refresh(tx, address, true);
        continue;
      }
      if (trigger) this.#startCheck(tx, owner, trigger, true);
      else if (!missingBodyOnly && owner.triggerId) {
        const current = currentConversationMessage(
          tx.db,
          binding,
          owner.triggerId,
        );
        if (
          !current ||
          current.deleted ||
          current.missing ||
          current.address !== address
        )
          this.#clear(tx, owner, true);
        else if (current.version !== owner.triggerVersion) {
          if (!isOwn(current.author, currentProfile())) {
            this.#clear(tx, owner, true);
          } else if (refreshTrigger.has(address) && !touched.has(address)) {
            // Metadata advanced the record version, not the reply. Keep its
            // obligation; admission and publication recheck the actual input.
            tx.db
              .update(states)
              .set({ triggerVersion: current.version })
              .where(stateKey(binding.viewer, address))
              .run();
          } else {
            this.#startCheck(tx, owner, current, false);
          }
        }
      }
      if (touched.has(address)) {
        const key = work(generate, address).key;
        if (
          !bodyOnly?.has(address) ||
          !this.jobs.hasObligation(tx, key) ||
          this.jobs.hasObligation(tx, key, false)
        )
          this.#refresh(tx, address, true);
      }
    }
  }

  /** Run in the transaction that withdrew Properties support, not on SSE delivery. */
  materialLost(
    tx: DatabaseTransaction,
    refs: readonly string[],
    deletion: boolean,
  ) {
    const withdrawn = new Set(refs);
    const affected = new Map<string, RowState>();
    const lostTriggers = new Set<string>();
    const propertiesPrefix = 'property:conversation:';
    for (const key of refs) {
      if (key.startsWith(propertiesPrefix) && key.endsWith(':' + slot)) {
        const itemId = key.slice(propertiesPrefix.length, -(slot.length + 1));
        for (const owner of tx.db
          .select()
          .from(states)
          .where(eq(states.rowItemId, itemId))
          .all())
          affected.set(owner.rowItemId, owner);
      }
      if (key.startsWith('source-message:')) {
        for (const owner of tx.db
          .select()
          .from(states)
          .where(eq(states.triggerId, key.slice('source-message:'.length)))
          .all()) {
          affected.set(owner.rowItemId, owner);
          lostTriggers.add(owner.rowItemId);
        }
      }
    }
    // Trigger permission may disappear without appearing in the prior snapshot.
    // The source/place edge is tracked by the check owner even when not published.
    for (const key of refs) {
      if (!key.startsWith('source-place-access:')) continue;
      for (const owner of tx.db
        .select()
        .from(states)
        .where(eq(states.triggerPlaceRef, key))
        .all()) {
        affected.set(owner.rowItemId, owner);
        lostTriggers.add(owner.rowItemId);
      }
    }
    for (let offset = 0; offset < refs.length; offset += 300) {
      const batch = refs.slice(offset, offset + 300);
      const found = tx.db
        .selectDistinct({ viewer: supports.viewerId, id: supports.askId })
        .from(supports)
        .where(inArray(supports.materialRef, batch))
        .all();
      for (const { viewer, id } of found) {
        const ask = tx.db.select().from(asks).where(askKey(viewer, id)).get();
        if (!ask) continue;
        const edges = tx.db
          .select()
          .from(supports)
          .where(and(eq(supports.viewerId, viewer), eq(supports.askId, id)))
          .all();
        const cut = edges.filter((edge) => withdrawn.has(edge.materialRef));
        const introLost = cut.some(
          (edge) =>
            edge.ownerOrdinal === 1 &&
            !(deletion && edge.role === 'introducing'),
        );
        if (introLost) tx.db.delete(asks).where(askKey(viewer, id)).run();
        else {
          // An explicit tombstone can still prove lineage. Drop the deleted
          // body edge, not the surviving place/source authority of the intro.
          const removedIntro = cut.find(
            (edge) => edge.ownerOrdinal === 1 && edge.role === 'introducing',
          );
          if (removedIntro)
            tx.db
              .delete(supports)
              .where(
                and(
                  eq(supports.viewerId, viewer),
                  eq(supports.askId, id),
                  eq(supports.ownerOrdinal, 1),
                  eq(supports.materialRef, removedIntro.materialRef),
                ),
              )
              .run();
          const ordinals = [
            ...new Set(
              cut
                .filter((edge) => edge !== removedIntro)
                .map(({ ownerOrdinal }) => ownerOrdinal),
            ),
          ];
          eraseUnsupportedHistory(tx, ask, ordinals);
          if (
            ordinals.includes(0) ||
            (ask.handlingOrdinal !== null &&
              ordinals.includes(ask.handlingOrdinal))
          ) {
            tx.db
              .update(asks)
              .set({
                ...(ordinals.includes(0) ? { text: '' } : {}),
                ...(ask.handlingOrdinal !== null &&
                ordinals.includes(ask.handlingOrdinal)
                  ? { handlingOrdinal: null }
                  : {}),
              })
              .where(askKey(viewer, id))
              .run();
          }
        }
        tx.recordChange({
          kind: 'attention.ask.changed',
          subjectKind: 'conversation',
          subjectId: ask.rowItemId,
          data: { askId: id },
        });
        const owner = rowState(tx.db, viewer, ask.conversationId);
        if (owner) affected.set(owner.rowItemId, owner);
      }
    }
    const binding = currentConversationBinding(tx.db);
    for (const owner of affected.values()) {
      const slotWithdrawn =
        this.properties.readValue(tx, ref(owner.address), slot).state ===
        'pending';
      const triggerLost = lostTriggers.has(owner.rowItemId);
      if (slotWithdrawn || triggerLost) {
        if (!slotWithdrawn && owner.pendingGeneration !== null)
          this.#model.setStale(tx, owner.rowItemId, true);
        this.#clear(tx, owner, true);
        this.database.afterCommit(tx, () =>
          this.options.onOutcome?.('withdrawn'),
        );
      }
      tx.db
        .update(states)
        .set({
          inputRevision: sql`${states.inputRevision} + 1`,
          ...(slotWithdrawn ? { handledIds: [] } : {}),
        })
        .where(stateKey(owner.viewerId, owner.address))
        .run();
      if (
        binding?.viewer === owner.viewerId &&
        currentConversationRow(tx.db, binding, owner.address)
      )
        this.#refresh(tx, owner.address);
      else this.jobs.retireUnclaimed(tx, work(generate, owner.address).key);
    }
  }

  project(db: ReadDatabase, address: string): { asks: ConversationAsks } {
    const binding = currentConversationBinding(db);
    const item = ref(address);
    const value = this.properties.readValue(db, item, slot);
    if (
      !binding ||
      value.state === 'pending' ||
      !currentConversationRow(db, binding, address)
    )
      return { asks: pending };
    const owner = rowState(db, binding.viewer, address);
    if (!owner?.acceptedRevision) return { asks: pending };
    const records = new Map(
      rowAsks(db, binding.viewer, address)
        .filter(
          (ask) => ask.rowRevision === owner.acceptedRevision && !!ask.text,
        )
        .map((ask) => [ask.askId, ask]),
    );
    const handled: Extract<Ask, { status: 'handled' }>[] = [];
    if (owner.handledIds.length) {
      const model = captureModelMessages(
        db,
        admitMessages(db, this.options, binding, address),
        undefined,
        { tombstones: false },
      );
      for (const id of owner.handledIds) {
        const ask = records.get(id);
        const evidence =
          ask?.status === 'handled' &&
          handlingEvidence(db, this.properties, ask, model);
        if (ask && evidence) {
          const item = asWire(ask, evidence.reason);
          if (item.status === 'handled') handled.push(item);
        }
      }
    }
    if (value.state === 'empty')
      return {
        asks: { state: 'empty', stale: value.stale, checking: false, handled },
      };
    const { ids, headlineAskId } = snapshotSchema.parse(value.value);
    const items = ids.flatMap((id) => {
      const ask = records.get(id);
      if (ask?.status !== 'outstanding') return [];
      const wire = asWire(ask);
      return wire.status === 'outstanding' ? [wire] : [];
    });
    if (items.length !== ids.length) return { asks: pending };
    const marker = this.properties.readValue(db, item, flag);
    return {
      asks: {
        state: 'set',
        stale: value.stale,
        value: items,
        headlineAskId,
        handled,
        checking:
          owner.pendingGeneration !== null &&
          marker.state === 'set' &&
          marker.value === true,
      },
    };
  }

  /** Fence the admitted rule input, not incidental property clock changes
   * (stale flags and no-op generation writes do not change the ask basis). */
  judgmentBasis(
    db: ReadDatabase,
    binding: ConversationBinding,
    address: string,
  ) {
    const value = this.properties.readValue(db, ref(address), slot);
    if (value.state !== 'set') return digest(value.state);
    const ids = snapshotSchema.parse(value.value).ids;
    const records = new Map(
      rowAsks(db, binding.viewer, address).map((ask) => [ask.askId, ask]),
    );
    return digest(
      ids.map((id) => {
        const ask = records.get(id);
        return (
          ask && [
            id,
            ask.kind,
            ask.asker,
            ask.since,
            ask.introductionKind,
            ask.introductionId,
            ask.status,
            ask.text,
            ask.descriptionFormat,
            ask.descriptionRevision,
          ]
        );
      }),
    );
  }

  /** Rank, introductions and proof from the same admitted projection snapshot. */
  judgmentInput(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    address: string,
  ) {
    const { asks: admitted } = this.project(tx.db, address);
    const { provenance } = this.properties.readValue(tx, ref(address), slot);
    const entries =
      admitted.state === 'set'
        ? new Set(admitted.value.map(({ id }) => id))
        : new Set<string>();
    const descriptions = rowAsks(tx.db, binding.viewer, address).filter(
      ({ askId }) => entries.has(askId),
    );
    const introductions = new Map(
      descriptions.map(
        (ask) =>
          [
            ask.askId,
            {
              kind: ask.introductionKind,
              id: ask.introductionId,
              firstArrival: ask.firstArrival,
              restored: ask.restored,
            },
          ] as const,
      ),
    );
    return {
      admitted,
      introductions,
      descriptions,
      basis: this.judgmentBasis(tx.db, binding, address),
      material:
        provenance?.support
          .map(({ materialRef }) => materialRef)
          .filter((ref) => !ref.startsWith('property:')) ?? [],
      revision: provenance?.valueVersion ?? 0,
    };
  }

  /** Private timing metadata for the authorized detail publication log. */
  checkingStoredAt(db: ReadDatabase, address: string): number | undefined {
    const marker = this.properties.readValue(db, ref(address), flag);
    return marker.state === 'set' &&
      marker.value === true &&
      marker.provenance?.origin === 'rule'
      ? (marker.provenance.computedAt ?? undefined)
      : undefined;
  }

  async #run(job: JobContext, address: string, generation?: number) {
    const mode = generation === undefined ? 'generate' : 'check';
    const attempt = this.database.transaction((tx) => {
      const binding = currentConversationBinding(tx.db);
      const row = binding && currentConversationRow(tx.db, binding, address);
      if (!binding || !row || !this.jobs.ownsAttempt(tx, job.job)) return;
      const owner = rowState(tx.db, binding.viewer, address);
      if (!owner) return;
      if (mode === 'generate' && this.#isChecking(tx.db, address))
        return { hold: heldCheck(address) };
      if (
        mode === 'check' &&
        (owner.pendingGeneration !== generation ||
          owner.triggerJobId !== job.job.id)
      )
        return;
      const rowBasis = captureConversationPermission(
        tx,
        this.properties,
        binding,
        row,
      );
      const dispatchBlock = dispatchFor(binding);
      const item = ref(address);
      const prior = this.properties.readValue(tx, item, slot);
      if (mode === 'check' && (prior.state !== 'set' || !owner.triggerId)) {
        this.#clear(tx, owner, true);
        this.#refresh(tx, address);
        return;
      }
      const trigger =
        owner.triggerId &&
        currentConversationMessage(tx.db, binding, owner.triggerId);
      if (
        mode === 'check' &&
        (!trigger ||
          trigger.address !== address ||
          trigger.deleted ||
          trigger.missing ||
          trigger.version !== owner.triggerVersion)
      ) {
        this.#clear(tx, owner, true);
        this.#refresh(tx, address);
        return;
      }
      const checkInput =
        mode === 'check' && prior.state === 'set' && owner.triggerId
          ? {
              trigger: owner.triggerId,
              outstanding: new Set(snapshotSchema.parse(prior.value).ids),
            }
          : undefined;
      const input = gather(
        tx.db,
        this.properties,
        this.options,
        binding,
        address,
        rowBasis,
        checkInput,
        attentionPermits(tx, this.properties, this.options, binding),
      );
      if (input.model.coverage.missingNormalized) {
        if (checkInput) this.#clear(tx, owner, false);
        return;
      }
      if (mode === 'generate' && currentConversationHistoryImport(tx.db))
        return { hold: heldImport };
      const route = this.options.selectRoute?.(tx.db, mode);
      if (
        mode === 'generate' &&
        prior.state !== 'pending' &&
        this.#routeMatches(tx.db, prior) &&
        owner.generationFingerprint === input.fingerprint
      ) {
        this.#model.setStale(tx, item.itemId, false);
        return;
      }
      if (
        checkInput &&
        (!input.model.covered.has(checkInput.trigger) ||
          input.input.prior.filter(
            (ask) =>
              ask.status === 'outstanding' &&
              input.admittedDescriptions.has(ask.id),
          ).length !== checkInput.outstanding.size)
      ) {
        this.#clear(tx, owner, true);
        this.#refresh(tx, address);
        return;
      }
      if (
        mode === 'generate' &&
        prior.state !== 'pending' &&
        !prior.stale &&
        this.#routeMatches(tx.db, prior) &&
        owner.acceptedRevision > 0 &&
        owner.generationFingerprint &&
        prior.provenance?.origin === 'model' &&
        'routingKey' in prior.provenance.details &&
        !prior.provenance.details.coverage &&
        this.properties.materialSnapshotAccessible(
          tx.db,
          prior.provenance.support,
          { lastKnown: true },
        )
      )
        return;
      const profile = this.properties.captureLastKnownMaterial(
        tx,
        profileClock(binding.viewer),
      );
      // Time can close the Slack gate during capture without changing the
      // permission proof admitted in this same writer snapshot.
      const parked = dispatchBlock(tx.db);
      if (parked) return { hold: parked };
      return {
        binding,
        owner,
        route,
        input,
        checkInput,
        evidence: unique([...input.support, profile]),
      };
    });
    if (!attempt) {
      job.commitIfCurrent(idle, () => {});
      return;
    }
    if ('hold' in attempt) return this.#park(attempt.hold);
    const { binding, owner, route, input, checkInput, evidence } = attempt;
    const item = ref(address);
    const seq = job.job.lastTriggerSeq;
    const capturedFingerprint = generationFingerprint(
      input.input,
      input.model.allocation.addresses(),
      mode,
    );
    const copyIsCurrent = (db: ReadDatabase) =>
      this.properties.materialSnapshotCurrent(db, evidence);
    const bodiesUnchanged = (db: ReadDatabase) =>
      modelBodiesCurrent(db, binding, address, input.model);
    const inputsUnchanged = (db: ReadDatabase) => {
      if (!bodiesUnchanged(db)) return false;
      if (
        copyIsCurrent(db) &&
        this.options.profile(db, binding).manager === input.profileManager
      )
        return true;
      // Check the current row proof separately. Broad message and account
      // versions can change without changing anything read by this recipe.
      if (!this.properties.materialSnapshotCurrent(db, input.rowBasis.slice(1)))
        return false;
      try {
        const latest = gather(
          db,
          this.properties,
          this.options,
          binding,
          address,
          input.rowBasis,
          checkInput,
          (target) => input.model.referenceProof.get(referenceAddress(target)!),
        );
        return (
          generationFingerprint(
            latest.input,
            latest.model.allocation.addresses(),
            mode,
          ) === capturedFingerprint
        );
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        return false;
      }
    };
    const guards: Guards = {
      inputFingerprint: capturedFingerprint,
      dispatchBlock: dispatchFor(binding),
      accessIntact: (db) => {
        const live = currentConversationBinding(db);
        return (
          live?.sourceId === binding.sourceId &&
          live.viewer === binding.viewer &&
          !!currentConversationRow(db, live, address) &&
          this.properties.materialSnapshotAccessible(db, evidence, {
            lastKnown: true,
          })
        );
      },
      notSuperseded: (db) => {
        const current = rowState(db, binding.viewer, address);
        const selected = this.options.selectRoute?.(db, mode);
        if (
          selected?.profileId !== route?.profileId ||
          selected?.profileRevision !== route?.profileRevision ||
          !current ||
          current.topology !== owner.topology ||
          current.inputRevision !== owner.inputRevision ||
          current.acceptedRevision !== owner.acceptedRevision ||
          current.acceptedSequence >= seq ||
          !this.#model.notSuperseded(db, item.itemId, seq) ||
          !inputsUnchanged(db)
        )
          return false;
        if (mode === 'generate') return !this.#isChecking(db, address);
        const trigger =
          current.triggerId &&
          currentConversationMessage(db, binding, current.triggerId);
        return (
          current.pendingGeneration === generation &&
          current.triggerJobId === job.job.id &&
          !!trigger &&
          trigger.address === address &&
          !trigger.deleted &&
          !trigger.missing &&
          trigger.version === current.triggerVersion
        );
      },
      // No stale-on-arrival ledger transitions. Every stale attempt is rejected
      // and the existing obligation (or a current successor) owns the retry.
      inputsUnchanged,
    };
    const admit = (result: unknown) =>
      admitResult(
        mode,
        input.input,
        result,
        input.model.allocation.aliases,
        input.canonicalPrior,
      );
    const prompt = asksPrompt(mode, input.input);
    const payload =
      generation === undefined ? { address } : { address, generation };
    const result =
      mode === 'generate'
        ? await this.options.generate(
            job,
            prompt,
            generationSchema,
            guards,
            payload,
            (result) => !!admit(result),
          )
        : await this.options.generate(
            job,
            prompt,
            checkSchema,
            guards,
            payload,
            (result) => !!admit(result),
          );
    if (result.kind === 'blocked' || result.kind === 'deferred') {
      if (
        mode === 'check' &&
        !(
          result.kind === 'blocked' &&
          result.reason.startsWith('attention-source-held:')
        )
      )
        this.database.transaction((tx) => {
          if (!this.jobs.ownsAttempt(tx, job.job)) return;
          const current = this.#ownerForJob(tx.db, address, job.job.id);
          if (
            current &&
            current.pendingGeneration === generation &&
            binding.dispatchAllowed(tx.db)
          )
            this.#releaseChecking(tx, current);
        });
      return result.kind === 'blocked' ? this.#park(result.reason) : result;
    }
    if (result.kind === 'result') {
      const output = admit(result.value);
      if (!output) throw new Error('Ask result rejected');
      const publication = job.commitIfCurrent(guards, (tx) => {
        const revision = owner.acceptedRevision + 1;
        const sameVersions = copyIsCurrent(tx.db);
        const latest = sameVersions
          ? input
          : this.#captureInput(tx, binding, address, checkInput);
        const support = sameVersions
          ? evidence
          : unique([
              ...capture(
                tx.db,
                evidence.map(({ materialRef }) => materialRef),
              )!,
              ...latest.support,
            ]);
        const { outstanding, handled } = publishLedger(
          tx,
          this.properties,
          latest,
          output,
          {
            viewer: binding.viewer,
            rowItemId: item.itemId,
            address,
            revision,
            at: this.#now(),
          },
        );
        this.#model.publish(
          tx,
          item.itemId,
          {
            [slot]: outstanding.length
              ? {
                  state: 'set',
                  value: { ids: outstanding, headlineAskId: outstanding[0]! },
                }
              : { state: 'empty' },
          },
          {
            task: asksRecipe.task,
            routingKey: asksRecipe.routingKey,
            mode,
            provider: result.provenance.provider,
            model: result.provenance.model,
            profileId: result.provenance.profileId,
            profileRevision: result.provenance.profileRevision,
            identity: result.provenance.identity,
            promptVersion: asksRecipe.promptVersion[mode],
            inputFingerprint: capturedFingerprint,
            messagesRead: input.model.messagesRead,
            coverage: input.model.coverage,
          },
          support,
          seq,
          false,
          [],
          sameVersions ? undefined : evidence,
        );
        tx.db
          .update(states)
          .set({
            acceptedRevision: revision,
            acceptedSequence: seq,
            handledIds: handled,
            ...(mode === 'generate' && {
              // Fingerprint the newly accepted prior ledger, so the result
              // does not invalidate itself by allocating or handling IDs.
              generationFingerprint: this.#captureInput(tx, binding, address)
                .fingerprint,
            }),
          })
          .where(stateKey(binding.viewer, address))
          .run();
        if (mode === 'check') {
          this.#clear(tx, owner, false);
          // An earlier normal key may have a trigger sequence older than the
          // check; allocate a new successor for additions and restorations.
          this.#refresh(tx, address, true);
        } else if (
          owner.triggerId &&
          input.model.messagesRead.some(
            (entry) =>
              entry.id === owner.triggerId &&
              entry.version === owner.triggerVersion &&
              !entry.tombstone,
          )
        ) {
          this.#clear(tx, owner, true);
        }
      });
      this.options.onOutcome?.(publication);
      if (publication === 'committed-current' || publication === 'blocked')
        return;
    }
    this.database.transaction((tx) => {
      const live = currentConversationBinding(tx.db);
      if (
        live?.sourceId !== binding.sourceId ||
        live.viewer !== binding.viewer ||
        !currentConversationRow(tx.db, live, address)
      )
        return;
      const current = rowState(tx.db, live.viewer, address);
      if (mode === 'check') {
        if (
          current &&
          current.pendingGeneration === generation &&
          current.triggerJobId === job.job.id
        ) {
          const latest = captureModelMessages(
            tx.db,
            admitMessages(tx.db, this.options, live, address),
            undefined,
            { tombstones: false },
          );
          if (latest.coverage.missingNormalized)
            this.#clear(tx, current, false);
          else this.#recoverCheck(tx, current);
        }
      } else if (current && current.acceptedSequence < seq)
        this.#refresh(tx, address);
    });
  }

  #park(reason: string) {
    if (reason.startsWith('attention-source-held:'))
      this.options.onOutcome?.('source-parked');
    if (reason.startsWith('needs-setup:'))
      this.options.onOutcome?.('setup-blocked');
    return blocked(reason);
  }
}
