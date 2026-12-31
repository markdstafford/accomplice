import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, lte, ne, sql } from 'drizzle-orm';
import { blocked, defer, type JobContext, type Jobs } from '@accomplice/jobs';
import {
  compareTime,
  monotonicMilliseconds,
  placeAccessEvidence,
  readSlackSource,
  sourcePlaceAccess,
  sourcePlaces,
  ensureSourceIdentity,
  knownPlaceType,
  sourceMessages,
  sourceMessageThreads,
  sourceReactionOrder,
  sourceReferences,
  slackAccessCursors,
  slackAccessEvidence,
  slackAccessScans,
  slackCatchUpRuns,
  slackEventReceipts,
  slackHistoryRuns,
  slackLiveState,
  slackPendingEvents,
  writeSourceHealth,
  type CommonRecords,
  type SourceRecord,
} from '@accomplice/sources';
import {
  rejectedEventLogKey,
  type AccessIssue,
  type SourceHealth,
} from '@accomplice/contract';
import {
  readConfiguration,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import {
  epoch,
  mapMember,
  mapMessage,
  mapPlace,
  membership,
  messageKey,
  slackTime,
} from '../map/index.js';
import { anchorMappedObservation } from '../map/identities.js';
import { reserveObservation } from '../pacing.js';
import { slackPlace } from '../read.js';
import {
  transientSlackDelayMs,
  type SlackEventRejected,
  type SlackSession,
} from '../session.js';
import { SlackRecovery } from '../catch-up/recovery.js';
import {
  liveEvent,
  localeEvent,
  type LiveEvent,
  type LiveGapDiagnostic,
} from './event.js';
import {
  schemaProblems,
  type RejectionDetail,
  type RejectionProblem,
} from './rejection.js';
import {
  checkpointInterval,
  getLive,
  lapse,
  placeOrder,
  retention,
  skew,
  writePlaceOrder,
  type LiveState,
} from './state.js';

const jobType = 'slack.live-access';
const sessionHold = (id: string) => 'slack-live-session:' + id;
const expiryType = 'slack.receipt-expiry';
const maxStaged = 2_000;
const maxBytes = 16 * 1024 * 1024;
const batch = 100;
type Pending = typeof slackPendingEvents.$inferSelect;
type LocaleCandidate = z.infer<typeof localeEvent>;
type OrdinaryEvent = Exclude<LiveEvent, LocaleCandidate>;
// Recovery can adopt pending rows from an obsolete run for drain accounting,
// but that cannot make their callbacks eligible for that run's terminal receipt.
const stagedLocale = localeEvent.extend({
  stagedGapRunId: z.uuid().nullable(),
});
type Generation = { sourceId: string; binding: string; connection: number };
export type LiveCommand =
  | {
      kind: 'open';
      sourceId: string;
      binding: string;
      point?: { wall: number; mono: number };
    }
  | ({
      kind: 'gap';
      reason: 'connection interrupted' | 'Mac woke' | 'intake interrupted';
      diagnostic?: LiveGapDiagnostic;
      boundary?: number;
    } & Generation)
  | ({ kind: 'tick'; point?: { wall: number; mono: number } } & Generation)
  | ({ kind: 'event'; event: LiveEvent } & Generation)
  | ({
      kind: 'rejected';
      eventId: string;
      eventFamily: 'changed-message' | 'other-known-event';
      detail: RejectionDetail;
    } & Generation)
  | ({ kind: 'receipts'; ids: string[] } & Generation)
  | {
      kind: 'credential';
      sourceId: string;
      binding: string;
      issue: AccessIssue;
    };
export type LiveResult =
  | { kind: 'opened'; connection: number }
  | { kind: 'receipts'; ids: string[] }
  | {
      kind:
        | 'ack'
        | 'duplicate'
        | 'ignored'
        | 'staged'
        | 'obsolete'
        | 'gap'
        | 'revoked'
        | 'ok';
    };
export const liveBindingKey = (slots: readonly [string, string]) =>
  createHash('sha256').update(JSON.stringify(slots)).digest('hex');
const pendingFor = (sourceId: string) =>
  eq(slackPendingEvents.sourceId, sourceId);
const receipt = (db: ReadDatabase, sourceId: string, eventId: string) =>
  db
    .select({ id: slackEventReceipts.eventId })
    .from(slackEventReceipts)
    .where(
      and(
        eq(slackEventReceipts.sourceId, sourceId),
        eq(slackEventReceipts.eventId, eventId),
      ),
    )
    .get();

function corroboratesLocale(
  db: ReadDatabase,
  record: SourceRecord,
  event: LocaleCandidate,
) {
  const sourceId = record.id;
  const identifier = messageKey(event.place, event.ts);
  const original = db
    .select()
    .from(sourceMessages)
    .where(
      and(
        eq(sourceMessages.sourceId, sourceId),
        eq(sourceMessages.identifier, identifier),
      ),
    )
    .get();
  if (!original) return false;
  const mapped = mapMessage(
    { sourceId, identity: record.identity },
    event.place,
    {
      ts: event.ts,
      user: event.user,
      text: event.text,
    },
  );
  if (mapped.kind !== 'message') return false;
  const { message } = mapped;
  if (
    original.placeId !== event.place ||
    original.timestamp !== event.ts ||
    original.sourceTime !== message.sourceTime ||
    original.author?.identifier !== event.user ||
    original.author.sourceId !== sourceId ||
    original.deleted ||
    original.originalMissing ||
    original.sourceVersion.kind !== 'original' ||
    original.edited !== null ||
    original.qualifyingEdit !== null ||
    original.parentId !== null ||
    !message.markup ||
    original.text !== message.markup.text ||
    original.link !== message.link ||
    original.mentions.length ||
    original.links.length ||
    message.markup.mentions.length ||
    message.markup.links.length ||
    message.markup.references.length ||
    original.attachmentNames.length ||
    original.reactions.length
  )
    return false;
  const thread = db
    .select()
    .from(sourceMessageThreads)
    .where(
      and(
        eq(sourceMessageThreads.sourceId, sourceId),
        eq(sourceMessageThreads.identifier, identifier),
      ),
    )
    .get();
  return (
    (!thread || (thread.count === 0 && thread.latest === null)) &&
    !db
      .select({ id: sourceMessages.id })
      .from(sourceMessages)
      .where(
        and(
          eq(sourceMessages.sourceId, sourceId),
          eq(sourceMessages.parentId, identifier),
        ),
      )
      .get() &&
    !db
      .select({ id: sourceReactionOrder.identifier })
      .from(sourceReactionOrder)
      .where(
        and(
          eq(sourceReactionOrder.sourceId, sourceId),
          eq(sourceReactionOrder.identifier, identifier),
          eq(sourceReactionOrder.present, true),
        ),
      )
      .get() &&
    !db
      .select({ id: sourceReferences.messageId })
      .from(sourceReferences)
      .where(eq(sourceReferences.messageId, original.id))
      .get()
  );
}

function ownedByGap(
  db: ReadDatabase,
  state: LiveState,
  row: Pending,
  event: z.infer<typeof stagedLocale>,
) {
  if (
    !row.gapRunId ||
    row.gapRunId !== state.gapRunId ||
    row.gapRunId !== event.stagedGapRunId
  )
    return false;
  const run = db
    .select()
    .from(slackCatchUpRuns)
    .where(eq(slackCatchUpRuns.id, row.gapRunId))
    .get();
  return (
    !!run &&
    run.sourceId === state.sourceId &&
    run.kind === 'gap' &&
    run.state === 'active' &&
    run.generation === state.accessGeneration &&
    run.to === state.opening &&
    event.time >= run.from &&
    event.time <= run.to
  );
}

export class SlackIntake {
  readonly recovery: SlackRecovery;
  #wall: number;
  #mono: number;
  #time: number;
  #stableSince: number | null = null;
  #clockTrusted = false;
  constructor(
    readonly session: SlackSession,
    readonly jobs: Jobs,
    readonly records: CommonRecords,
    readonly bindingFor: (
      db: ReadDatabase,
      record: SourceRecord,
    ) => string | null,
    readonly mono = monotonicMilliseconds,
    overlap?: number,
  ) {
    this.#wall = this.#time = session.now();
    this.#mono = mono();
    this.recovery = new SlackRecovery(session, jobs, records, overlap);
    jobs.defineJobType({
      type: expiryType,
      payload: z.strictObject({}),
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx) => {
        const { now, suspect } = this.#clock(false);
        ctx.commitIfCurrent(
          {
            accessIntact: () => true,
            notSuperseded: () => true,
            inputsUnchanged: () => true,
          },
          (tx) => {
            const more = !suspect && this.#clockTrusted && this.#prune(tx, now);
            this.#scheduleExpiry(tx, more ? checkpointInterval : 60_000);
          },
        );
      },
    });
    jobs.registerRecovery((tx) => this.#scheduleExpiry(tx, 60_000));
    jobs.defineJobType({
      type: jobType,
      payload: z.strictObject({ sourceId: z.uuid() }),
      keyFor: ({ sourceId }) => jobType + ':' + sourceId,
      priorityClass: 'live',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx, job) => this.#check(ctx, job.sourceId),
    });
  }
  #fresh(state: LiveState) {
    if (state.confirmed === null || state.confirmedMono === null) return false;
    const dw = this.session.now() - state.confirmed;
    const dm = this.mono() - state.confirmedMono;
    return (
      dw >= 0 &&
      dm >= 0 &&
      dw <= lapse &&
      dm <= lapse &&
      Math.abs(dw - dm) <= skew
    );
  }
  #clock(strictLapse = true) {
    const wall = this.session.now();
    const mono = this.mono();
    const dw = wall - this.#wall;
    const dm = mono - this.#mono;
    const suspect =
      dw < 0 ||
      dm < 0 ||
      Math.abs(dw - dm) > skew ||
      (strictLapse && Math.max(dw, dm) > lapse);
    if (suspect) {
      this.#clockTrusted = false;
      this.#stableSince = null;
    } else {
      this.#stableSince ??= mono;
      if (mono - this.#stableSince >= 2 * checkpointInterval)
        this.#clockTrusted = true;
    }
    this.#wall = wall;
    this.#mono = mono;
    this.#time = this.#clockTrusted ? wall : Math.max(wall, this.#time);
    return { now: this.#time, suspect };
  }
  onPermissionLost?: (tx: DatabaseTransaction, sourceId: string) => void;

  credentialIssue(
    tx: DatabaseTransaction,
    record: SourceRecord,
    issue: AccessIssue,
  ) {
    const state = getLive(tx.db, record.id);
    if (state)
      this.#gap(
        tx,
        record,
        state,
        'connection interrupted',
        this.session.now(),
        undefined,
        issue,
      );
    else {
      writeSourceHealth(
        tx,
        record.id,
        { ...record.health, accessIssue: issue },
        this.session.now(),
      );
      this.onPermissionLost?.(tx, record.id);
    }
  }
  boot(tx: DatabaseTransaction) {
    const record = readSlackSource(tx.db);
    if (!record) return;
    const prior = getLive(tx.db, record.id);
    const binding = this.bindingFor(tx.db, record);
    if (record.status !== 'connected') return;
    if (prior?.held && prior.opening === null && prior.binding === binding) {
      // Keep the unopened gap and its pending deliveries. An older scan
      // paused behind it belongs to the previous service session.
      this.recovery.discardPausedScan(tx, record.id, prior.gapRunId);
      return;
    }
    const initial = tx.db
      .select()
      .from(slackHistoryRuns)
      .where(eq(slackHistoryRuns.sourceId, record.id))
      .get();
    if (!prior && !initial && !record.health.accessIssue) return;
    const state = prior ?? this.#create(tx, record.id, binding ?? '');
    this.#gap(
      tx,
      record,
      state,
      'service restarted',
      this.session.now(),
      state.confirmed ?? initial?.to,
    );
  }
  changed(
    tx: DatabaseTransaction,
    record: SourceRecord,
    kind: 'connected' | 'disconnected' | 'check',
  ) {
    const prior = getLive(tx.db, record.id);
    const key = this.bindingFor(tx.db, record);
    const now = this.session.now();
    if (kind === 'connected' && key && !prior) {
      this.#create(tx, record.id, key);
      return;
    }
    if (!prior) return;
    if (kind === 'check' && !record.health.accessIssue) {
      this.recovery.sessionReady(tx, record.id);
      if (
        this.session.binding(tx.db) &&
        prior.opening !== null &&
        this.#fresh(prior)
      )
        this.jobs.unblock(tx, sessionHold(record.id));
      return;
    }
    const state = {
      ...prior,
      binding: key ?? '',
      stopped: kind === 'connected' ? false : prior.stopped,
    };
    if (kind === 'connected') this.#set(tx, prior, { stopped: false });
    tx.db
      .delete(slackPendingEvents)
      .where(
        and(
          pendingFor(record.id),
          ne(slackPendingEvents.binding, state.binding),
        ),
      )
      .run();
    this.#gap(tx, record, state, 'connection interrupted', now);
  }
  #create(
    tx: DatabaseTransaction,
    sourceId: string,
    binding: string,
  ): LiveState {
    return tx.db
      .insert(slackLiveState)
      .values({ sourceId, binding })
      .returning()
      .get();
  }
  #set(tx: DatabaseTransaction, row: LiveState, set: Partial<LiveState>) {
    tx.db
      .update(slackLiveState)
      .set(set)
      .where(eq(slackLiveState.sourceId, row.sourceId))
      .run();
    return { ...row, ...set };
  }
  #status(
    tx: DatabaseTransaction,
    state: LiveState,
    now: number,
    live?: SourceHealth['live'],
    resnapshot = false,
    issue?: AccessIssue,
  ) {
    const record = readSlackSource(tx.db)!;
    const base = { ...record.health };
    delete base.accessCheckPending;
    delete base.conversationCheckPending;
    const hasPlaceCheck =
      record.status === 'connected' &&
      !state.held &&
      !!tx.db
        .select({ event: slackPendingEvents.eventId })
        .from(slackPendingEvents)
        .where(
          and(
            pendingFor(state.sourceId),
            eq(slackPendingEvents.binding, state.binding),
            isNull(slackPendingEvents.gapRunId),
          ),
        )
        .get();
    writeSourceHealth(
      tx,
      state.sourceId,
      {
        ...base,
        ...(live ? { live } : {}),
        ...(issue ? { accessIssue: issue } : {}),
        ...(state.held && record.status === 'connected'
          ? { accessCheckPending: true }
          : {}),
        ...(hasPlaceCheck ? { conversationCheckPending: true } : {}),
      },
      now,
      { resnapshot },
    );
    if (issue) this.onPermissionLost?.(tx, state.sourceId);
  }
  #resetScan(tx: DatabaseTransaction, sourceId: string) {
    tx.db
      .delete(slackAccessEvidence)
      .where(eq(slackAccessEvidence.sourceId, sourceId))
      .run();
    tx.db
      .delete(slackAccessScans)
      .where(eq(slackAccessScans.sourceId, sourceId))
      .run();
    tx.db
      .delete(slackAccessCursors)
      .where(eq(slackAccessCursors.sourceId, sourceId))
      .run();
  }
  #gap(
    tx: DatabaseTransaction,
    record: SourceRecord,
    state: LiveState,
    reason: string,
    now: number,
    boundary?: number,
    issue?: AccessIssue,
    diagnostic: LiveGapDiagnostic = { reason: 'unknown' },
  ) {
    const gapStart = Math.min(
      now,
      state.gapStart ?? now,
      boundary ?? state.confirmed ?? now,
    );
    const generation = state.accessGeneration + 1;
    const gapRunId = this.recovery.prepare(
      tx,
      record,
      gapStart,
      generation,
      reason,
      !issue &&
        (reason === 'intake interrupted' ||
          (reason === 'connection interrupted' &&
            diagnostic.reason === 'transport-loss')),
    );
    tx.db
      .update(slackPendingEvents)
      .set({ gapRunId })
      .where(
        and(
          pendingFor(record.id),
          sql`${slackPendingEvents.gapRunId} IS NOT NULL`,
        ),
      )
      .run();
    const accessJob = state.accessJob;
    if (accessJob !== null)
      this.jobs.retireHandler(tx, { type: jobType }, accessJob);
    const next = this.#set(tx, state, {
      gapRunId,
      binding: state.binding,
      ...(getLive(tx.db, record.id)?.binding === state.binding
        ? {}
        : { lastAcceptedAt: null }),
      held: true,
      opening: null,
      gapStart,
      stopped: state.stopped || !!issue,
      accessGeneration: state.accessGeneration + 1,
      accessJob: null,
    });
    this.#resetScan(tx, record.id);
    if (!state.held)
      this.records.setSourceGate(tx, record.id, true, null, null);
    this.#status(
      tx,
      next,
      now,
      record.status === 'disconnected'
        ? { status: 'not-started' }
        : { status: 'behind', reason },
      !state.held,
      issue,
    );
    if (!state.held)
      this.session.afterCommit(tx, { ...diagnostic, code: 'live-gap-opened' });
  }
  onSocketOpened?: (tx: DatabaseTransaction, reconnect: boolean) => void;
  #socketOpened = false;
  #open(
    tx: DatabaseTransaction,
    record: SourceRecord,
    state: LiveState,
    now: number,
    point?: { wall: number; mono: number },
  ): LiveResult {
    if (state.opening !== null)
      return { kind: 'opened', connection: state.connectionGeneration };
    const next = this.#set(tx, state, {
      opening: Math.max(point?.wall ?? now, state.gapStart ?? 0),
      confirmed: point?.wall ?? this.session.now(),
      confirmedMono: point?.mono ?? this.#mono,
      connectionGeneration: state.connectionGeneration + 1,
    });
    if (!next.held)
      this.records.setSourceGate(
        tx,
        record.id,
        false,
        next.confirmed,
        next.confirmedMono,
      );
    this.jobs.unblock(tx, sessionHold(record.id));
    this.recovery.sessionReady(tx, record.id);
    if (!next.held && state.confirmed === null) {
      const history = tx.db
        .select()
        .from(slackHistoryRuns)
        .where(eq(slackHistoryRuns.sourceId, record.id))
        .get();
      if (history && next.opening !== null && history.to < next.opening)
        this.recovery.bridge(
          tx,
          record,
          history.to,
          next.opening,
          next.accessGeneration,
        );
    }
    this.#status(
      tx,
      next,
      now,
      next.held
        ? { status: 'behind', reason: 'catching up' }
        : { status: 'current', since: next.opening ?? now },
    );
    if (
      next.held ||
      tx.db.select().from(slackPendingEvents).where(pendingFor(record.id)).get()
    )
      this.#queueAccess(tx, next);
    this.onSocketOpened?.(tx, this.#socketOpened);
    this.session.database.afterCommit(tx, () => {
      this.#socketOpened = true;
    });
    return { kind: 'opened', connection: next.connectionGeneration };
  }
  execute(cmd: LiveCommand): LiveResult {
    const { now } = this.#clock();
    return this.session.database.transaction((tx) => {
      const record = readSlackSource(tx.db);
      if (
        !record ||
        record.id !== cmd.sourceId ||
        record.status !== 'connected' ||
        record.health.accessIssue ||
        this.bindingFor(tx.db, record) !== cmd.binding
      )
        return { kind: 'obsolete' };
      let state =
        getLive(tx.db, record.id) ?? this.#create(tx, record.id, cmd.binding);
      if (state.stopped || state.binding !== cmd.binding)
        return { kind: 'obsolete' };
      // A validated credential failure is authoritative even if the
      // heartbeat has already expired. Do not downgrade it to a gap.
      if (cmd.kind === 'credential') {
        this.#gap(
          tx,
          record,
          state,
          'connection interrupted',
          now,
          undefined,
          cmd.issue,
        );
        return { kind: 'revoked' };
      }
      // The transport observes every trusted frame independently of the
      // writer. A late checkpoint alone cannot prove a coverage break.
      if (cmd.kind === 'open')
        return this.#open(tx, record, state, now, cmd.point);
      if (
        state.connectionGeneration !== cmd.connection ||
        state.opening === null
      )
        return { kind: 'obsolete' };
      if (cmd.kind === 'gap') {
        this.#gap(
          tx,
          record,
          state,
          cmd.reason,
          now,
          cmd.boundary,
          undefined,
          cmd.diagnostic,
        );
        return { kind: 'gap' };
      }
      if (cmd.kind === 'rejected') {
        // Slack resends what was never acknowledged. The gap the first copy
        // opened already covers it, so a resend is settled, not a new gap.
        if (receipt(tx.db, record.id, cmd.eventId))
          return { kind: 'duplicate' };
        this.#insertReceipt(tx, record.id, cmd.eventId, now, now + retention);
        this.#gap(
          tx,
          record,
          state,
          'intake interrupted',
          now,
          undefined,
          undefined,
          {
            reason: 'rejected-known-event',
            rejectionSite: 'decoder',
            eventFamily: cmd.eventFamily,
          },
        );
        this.#logRejection(tx, { rejectionSite: 'decoder', ...cmd.detail });
        return { kind: 'gap' };
      }
      if (cmd.kind === 'event') {
        const parsed = liveEvent.safeParse(cmd.event);
        if (!parsed.success)
          return this.#reject(
            tx,
            record,
            state,
            now,
            'normalized-validation',
            schemaProblems(parsed.error),
          );
        return this.#accept(tx, record, state, parsed.data, now);
      }
      if (cmd.kind === 'receipts')
        return {
          kind: 'receipts',
          ids: cmd.ids
            .slice(0, batch)
            .filter((id) => !!receipt(tx.db, record.id, id)),
        };
      const point = cmd.point;
      if (
        point &&
        point.wall >= (state.confirmed ?? 0) + checkpointInterval &&
        point.mono >= (state.confirmedMono ?? 0) &&
        point.wall <= this.session.now() &&
        point.mono <= this.mono()
      ) {
        const wasFresh = this.#fresh(state);
        state = this.#set(tx, state, {
          confirmed: point.wall,
          confirmedMono: point.mono,
        });
        if (!state.held)
          this.records.setSourceGate(
            tx,
            record.id,
            false,
            state.confirmed,
            state.confirmedMono,
          );
        if (!wasFresh && this.#fresh(state)) {
          this.jobs.unblock(tx, sessionHold(record.id));
          this.recovery.sessionReady(tx, record.id);
        }
      }
      if (
        state.held ||
        tx.db
          .select({ id: slackPendingEvents.eventId })
          .from(slackPendingEvents)
          .where(pendingFor(record.id))
          .get()
      )
        this.#queueAccess(tx, state);
      this.recovery.maintain(tx, record);
      return { kind: 'ok' };
    });
  }
  #scheduleExpiry(tx: DatabaseTransaction, delay: number) {
    this.jobs.enqueueAfter(
      tx,
      { type: expiryType, key: expiryType + ':global', payload: {} },
      delay,
    );
  }
  #prune(tx: DatabaseTransaction, now: number) {
    const keys = tx.db
      .select()
      .from(slackEventReceipts)
      .where(lte(slackEventReceipts.expiresAt, now))
      .orderBy(asc(slackEventReceipts.expiresAt))
      .limit(batch)
      .all();
    for (const { sourceId, eventId } of keys)
      tx.db
        .delete(slackEventReceipts)
        .where(
          and(
            eq(slackEventReceipts.sourceId, sourceId),
            eq(slackEventReceipts.eventId, eventId),
          ),
        )
        .run();
    return keys.length === batch;
  }
  #accept(
    tx: DatabaseTransaction,
    record: SourceRecord,
    state: LiveState,
    event: LiveEvent,
    now: number,
  ): LiveResult {
    if (receipt(tx.db, record.id, event.eventId)) return { kind: 'duplicate' };
    const stageKey = and(
      pendingFor(record.id),
      eq(slackPendingEvents.eventId, event.eventId),
    );
    if (
      tx.db
        .select({ id: slackPendingEvents.eventId })
        .from(slackPendingEvents)
        .where(stageKey)
        .get()
    )
      return { kind: 'staged' };
    if (event.time < now - retention) return { kind: 'ignored' };
    if (event.time > now + 5 * 60_000)
      return this.#reject(tx, record, state, now, 'future-time');
    const place = 'place' in event ? event.place : '';
    const access = place
      ? placeAccessEvidence(
          tx.db,
          { sourceId: record.id, identifier: place },
          record.identity.slackUserId,
        )
      : undefined;
    const order = place ? placeOrder(tx.db, record.id, place) : undefined;
    const own =
      event.kind === 'membership' && event.user === record.identity.slackUserId;
    const loss =
      (own && !event.joined) ||
      (event.kind === 'place' && event.action === 'deleted');
    if (event.kind === 'revoked') {
      this.#writeReceipt(tx, record.id, event, now);
      this.#gap(tx, record, state, 'connection interrupted', now, undefined, {
        code: 'token-revoked',
        ...(event.user ? { credentialRole: 'user' } : {}),
      });
      return { kind: 'revoked' };
    }
    const denied =
      !!order?.deleted ||
      (!own && !!place && (access?.visible === false || order?.denied));
    if (own && event.joined && state.held && !order?.deleted) {
      // Invalidate the traversal at receipt time; positive access still comes from the new list.
      state = this.#set(tx, state, {
        membershipFence: state.membershipFence + 1,
      });
      this.#resetScan(tx, record.id);
    }
    if (
      !loss &&
      !denied &&
      (state.held ||
        (!!place && !own && access?.visible !== true) ||
        (event.kind === 'locale-candidate' && !this.#fresh(state)))
    ) {
      const gapRunId = state.held ? state.gapRunId : null;
      const payload =
        event.kind === 'locale-candidate'
          ? { ...event, stagedGapRunId: gapRunId }
          : event;
      const size = Buffer.byteLength(JSON.stringify(payload));
      const totals = tx.db
        .select({
          rows: sql<number>`count(*)`,
          bytes: sql<number>`coalesce(sum(${slackPendingEvents.size}), 0)`,
        })
        .from(slackPendingEvents)
        .where(pendingFor(record.id))
        .get()!;
      if (totals.rows >= maxStaged || totals.bytes + size > maxBytes) {
        this.#gap(
          tx,
          record,
          state,
          'intake interrupted',
          now,
          undefined,
          undefined,
          { reason: 'queue-overflow' },
        );
        return { kind: 'gap' };
      }
      const staged = tx.db
        .insert(slackPendingEvents)
        .values({
          sourceId: record.id,
          eventId: event.eventId,
          binding: state.binding,
          place,
          size,
          receivedAt: now,
          payload,
          gapRunId,
          sequence: reserveObservation(tx, record.id),
        })
        .run();
      if (staged.changes !== 1)
        throw new Error('Slack pending event was not written');
      this.#queueAccess(tx, state);
      this.#status(tx, state, now);
      return { kind: 'staged' };
    }
    if (event.kind === 'locale-candidate') {
      if (!denied && !corroboratesLocale(tx.db, record, event))
        return this.#reject(
          tx,
          record,
          state,
          now,
          'immediate-locale-corroboration',
        );
      this.#writeReceipt(tx, record.id, event, now);
      return { kind: 'ack' };
    }
    this.#writeReceipt(tx, record.id, event, now);
    if (!denied || loss) this.#apply(tx, record, state, event, now);
    return { kind: 'ack' };
  }
  #reject(
    tx: DatabaseTransaction,
    record: SourceRecord,
    state: LiveState,
    now: number,
    rejectionSite: Exclude<
      LiveGapDiagnostic['rejectionSite'],
      'decoder' | undefined
    >,
    problems: RejectionProblem[] = [],
  ): LiveResult {
    this.#gap(
      tx,
      record,
      state,
      'intake interrupted',
      now,
      undefined,
      undefined,
      { reason: 'rejected-known-event', rejectionSite },
    );
    this.#logRejection(tx, { rejectionSite, problems });
    return { kind: 'gap' };
  }
  #logRejection(
    tx: DatabaseTransaction,
    rejection: Omit<SlackEventRejected, 'code'>,
  ) {
    if (readConfiguration(tx.db, 'ui', rejectedEventLogKey)?.value === true)
      this.session.afterCommit(tx, {
        code: 'live-event-rejected',
        ...rejection,
      });
  }
  #writeReceipt(
    tx: DatabaseTransaction,
    sourceId: string,
    event: LiveEvent,
    now: number,
  ) {
    this.#insertReceipt(
      tx,
      sourceId,
      event.eventId,
      now,
      Math.max(now, event.time) + retention,
    );
    tx.db
      .update(slackLiveState)
      .set({
        lastAcceptedAt: sql`max(coalesce(${slackLiveState.lastAcceptedAt}, 0), ${now})`,
      })
      .where(eq(slackLiveState.sourceId, sourceId))
      .run();
  }
  #insertReceipt(
    tx: DatabaseTransaction,
    sourceId: string,
    eventId: string,
    committedAt: number,
    expiresAt: number,
  ) {
    const written = tx.db
      .insert(slackEventReceipts)
      .values({ sourceId, eventId, committedAt, expiresAt })
      .run();
    if (written.changes !== 1) throw new Error('Slack receipt was not written');
  }
  /** API discovery is positive-only and uses the same ordering as access confirmation. */
  discover(
    tx: DatabaseTransaction,
    binding: NonNullable<ReturnType<SlackSession['binding']>>,
    raw: z.infer<typeof slackPlace>,
    sequence: number,
    observed: number,
  ) {
    if (!this.session.contentCurrent(tx.db, binding)) return;
    this.#grantPositive(
      tx,
      binding.record,
      raw,
      sequence,
      this.session.now(),
      observed,
      false,
    );
  }

  #grantPositive(
    tx: DatabaseTransaction,
    record: SourceRecord,
    raw: z.infer<typeof slackPlace>,
    sequence: number,
    now: number,
    observed: number,
    recover = true,
  ) {
    const sourceId = record.id;
    const viewer = record.identity.slackUserId;
    const place = { sourceId, identifier: raw.id };
    const prior = placeOrder(tx.db, sourceId, raw.id);
    if (prior?.deleted || (prior && prior.sequence > sequence)) return;
    const context = { sourceId, identity: record.identity, sequence };
    const mapped = mapPlace(context, raw);
    if (!mapped) return;
    const old = placeAccessEvidence(tx.db, place, viewer);
    this.records.access(
      tx,
      { place, viewer, sourceVersion: mapped.sourceVersion, visible: true },
      now,
    );
    this.records.place(tx, mapped, now, viewer);
    this.records.evidence(tx, membership(context, place));
    const gained = !old?.visible;
    writePlaceOrder(tx, {
      ...prior,
      sourceId,
      place: raw.id,
      denied: false,
      checkedAt: observed,
      sequence,
      initialExcluded: prior?.initialExcluded || gained,
    });
    if (gained && recover) this.recovery.added(tx, record, raw.id, sequence);
  }
  #queueAccess(tx: DatabaseTransaction, state: LiveState) {
    if (state.opening === null || !this.#fresh(state)) return;
    if (state.accessJob !== null) {
      const status = this.jobs.status(tx.db, state.accessJob);
      if (status && !['done', 'dead'].includes(status)) return;
    }
    const accessJob = this.jobs.enqueue(tx, {
      type: jobType,
      key: jobType + ':' + state.sourceId,
      payload: { sourceId: state.sourceId },
    });
    this.#set(tx, state, { accessJob });
  }
  #apply(
    tx: DatabaseTransaction,
    record: SourceRecord,
    state: LiveState,
    event: OrdinaryEvent,
    now: number,
    live = true,
  ) {
    const sourceId = record.id;
    if (event.kind === 'refresh-thread') {
      this.recovery.thread(tx, record, event.place, event.root, event.eventId);
      return;
    }
    const sequence = reserveObservation(tx, sourceId);
    const ctx = { sourceId, sequence, identity: record.identity };
    const viewer = record.identity.slackUserId;
    const key = (identifier: string) => ({ sourceId, identifier });
    const revision = { kind: 'revision', revision: event.revision } as const;
    const activity = (
      place: string,
      type: string,
      result: Parameters<CommonRecords['activity']>[1]['result'],
      actor?: string,
    ) => {
      const input = {
        ...key(event.eventId),
        sourceVersion: { kind: 'immutable' },
        link: null,
        affectedKind: 'place',
        affected: key(place),
        actor: actor ? key(actor) : null,
        sourceTime: epoch(event.revision),
        type,
        result,
      } satisfies Parameters<CommonRecords['activity']>[1];
      anchorMappedObservation(
        this.records,
        tx,
        { kind: 'activity', activity: input },
        now,
        viewer,
      );
      this.records.activity(tx, input, now, viewer);
    };
    switch (event.kind) {
      case 'message': {
        const mapped = mapMessage(ctx, event.place, event.message);
        anchorMappedObservation(this.records, tx, mapped, now, viewer);
        if (mapped.kind === 'activity')
          this.records.activity(
            tx,
            { ...mapped.activity, identifier: event.eventId },
            now,
            viewer,
          );
        else {
          const msg = mapped.message;
          if (msg.sourceVersion.kind === 'deleted')
            msg.sourceVersion.revision = event.revision;
          delete msg.reactions;
          this.records.message(
            tx,
            msg,
            now,
            viewer,
            false,
            undefined,
            live && event.message.subtype !== 'message_changed'
              ? sequence
              : undefined,
          );
        }
        break;
      }
      case 'thread':
        ensureSourceIdentity(
          this.records,
          tx,
          'place',
          key(event.place),
          now,
          viewer,
        );
        if (
          this.records.thread(
            tx,
            key(messageKey(event.place, event.root)),
            event.revision,
            sequence,
            event.latest,
            event.count,
            epoch(event.latest ?? event.revision),
            now,
            viewer,
          )
        )
          this.recovery.thread(
            tx,
            record,
            event.place,
            event.root,
            event.eventId,
          );
        break;
      case 'reaction':
        if (event.present)
          ensureSourceIdentity(
            this.records,
            tx,
            'place',
            key(event.place),
            now,
            viewer,
          );
        this.records.reaction(
          tx,
          key(messageKey(event.place, event.target)),
          event.reaction,
          event.user,
          event.revision,
          sequence,
          event.present,
          now,
          viewer,
        );
        break;
      case 'account': {
        const { account, evidence } = mapMember(
          ctx,
          event.member,
          'account-event',
        );
        if (!account.kind)
          ensureSourceIdentity(
            this.records,
            tx,
            'account',
            key(event.member.id),
            now,
            viewer,
          );
        this.records.account(tx, { ...account, sourceVersion: revision }, now);
        if (evidence)
          this.records.evidence(tx, { ...evidence, sourceVersion: revision });
        break;
      }
      case 'membership': {
        if (event.user === viewer) {
          const prior = placeOrder(tx.db, sourceId, event.place);
          const order = prior?.membership
            ? compareTime(event.revision, prior.membership)
            : 1;
          const afterCheck =
            prior?.checkedAt == null ||
            compareTime(event.revision, slackTime(prior.checkedAt)) >=
              (event.joined ? 1 : 0);
          if (
            !prior?.deleted &&
            afterCheck &&
            (order > 0 || (order === 0 && !event.joined && !prior?.denied))
          ) {
            const was = placeAccessEvidence(
              tx.db,
              key(event.place),
              viewer,
            )?.visible;
            writePlaceOrder(tx, {
              ...prior,
              sourceId,
              place: event.place,
              membership: event.revision,
              sequence,
              denied: !event.joined,
              initialExcluded:
                prior?.initialExcluded || (event.joined && was !== true),
            });
            this.#set(tx, state, {
              membershipFence: state.membershipFence + 1,
            });
            this.#resetScan(tx, sourceId);
            this.records.access(
              tx,
              {
                place: key(event.place),
                viewer,
                visible: event.joined,
                sourceVersion: { kind: 'snapshot', sequence },
              },
              now,
            );
            if (event.joined && !was)
              this.recovery.added(tx, record, event.place, sequence);
          }
        }
        activity(
          event.place,
          event.joined ? 'member_joined_channel' : 'member_left_channel',
          { kind: 'membership', joined: event.joined, member: key(event.user) },
          event.inviter ?? event.user,
        );
        break;
      }
      case 'place': {
        const prior = placeOrder(tx.db, sourceId, event.place);
        if (prior?.deleted) break;
        const stored = tx.db
          .select()
          .from(sourcePlaces)
          .where(
            and(
              eq(sourcePlaces.sourceId, sourceId),
              eq(sourcePlaces.identifier, event.place),
            ),
          )
          .get();
        if (event.action === 'deleted') {
          writePlaceOrder(tx, {
            ...prior,
            sourceId,
            place: event.place,
            sequence,
            deleted: true,
            denied: true,
          });
          this.#set(tx, state, { membershipFence: state.membershipFence + 1 });
          this.#resetScan(tx, sourceId);
          this.records.access(
            tx,
            {
              place: key(event.place),
              viewer,
              visible: false,
              sourceVersion: { kind: 'snapshot', sequence },
            },
            now,
          );
        }
        this.records.place(
          tx,
          {
            ...key(event.place),
            sourceVersion: revision,
            observation: 'place-event',
            ...(event.action === 'deleted'
              ? { removed: true as const }
              : {
                  type:
                    knownPlaceType(stored) ??
                    (event.private ? 'private-channel' : 'channel'),
                  name: event.name,
                  ...(event.action === 'rename'
                    ? {}
                    : { archived: event.action === 'archive' }),
                }),
          },
          now,
          viewer,
        );
        activity(
          event.place,
          event.action,
          event.action === 'rename'
            ? { kind: 'rename', name: event.name! }
            : event.action === 'deleted'
              ? { kind: 'place-deleted' }
              : { kind: 'place-state', archived: event.action === 'archive' },
        );
        break;
      }
      case 'revoked':
        break;
    }
  }

  async #check(ctx: JobContext, sourceId: string) {
    const valid = (db: ReadDatabase) => {
      const state = getLive(db, sourceId);
      return state?.opening !== null && state?.accessJob === ctx.job.id
        ? state
        : undefined;
    };
    const load = ctx.read((db) => ({
      state: valid(db),
      binding: this.session.binding(db),
      scan: db
        .select()
        .from(slackAccessScans)
        .where(eq(slackAccessScans.sourceId, sourceId))
        .get(),
    }));
    const { state, binding, scan } = load;
    if (!state) {
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) => !!valid(db),
          inputsUnchanged: () => true,
        },
        () => {},
      );
      return;
    }
    if (
      !binding ||
      binding.record.id !== sourceId ||
      !this.#fresh(state) ||
      !ctx.read((db) => this.bindingFor(db, binding.record) === state.binding)
    )
      return blocked(sessionHold(sourceId));
    const record = binding.record;
    const now = this.session.now();
    const same = (db: ReadDatabase) => {
      const latest = valid(db);
      return (
        !!latest &&
        latest.binding === state.binding &&
        latest.connectionGeneration === state.connectionGeneration &&
        this.bindingFor(db, record) === state.binding &&
        latest.accessGeneration === state.accessGeneration &&
        latest.membershipFence === state.membershipFence &&
        this.#fresh(latest) &&
        this.session.current(db, binding)
      );
    };
    const commit = (write: (tx: DatabaseTransaction) => void) => {
      ctx.commitIfCurrent(
        {
          accessIntact: same,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        },
        write,
      );
    };
    // A held page can return after newer coverage checkpoints. Schedule the
    // continuation against their committed freshness, not the captured scan.
    const next = (tx: DatabaseTransaction, row = getLive(tx.db, sourceId)!) => {
      const idle = this.#set(tx, row, { accessJob: null });
      this.#queueAccess(tx, idle);
    };
    if (
      !scan ||
      scan.fence !== state.membershipFence ||
      scan.generation !== state.accessGeneration
    ) {
      return commit((tx) => {
        this.#resetScan(tx, sourceId);
        tx.db
          .insert(slackAccessScans)
          .values({
            sourceId,
            fence: state.membershipFence,
            generation: state.accessGeneration,
            admission: reserveObservation(tx, sourceId),
            startedAt: now,
          })
          .run();
        next(tx);
      });
    }
    if (scan.retryAtMs > now) return defer(scan.retryAtMs);
    const update = (tx: DatabaseTransaction, set: Partial<typeof scan>) =>
      tx.db
        .update(slackAccessScans)
        .set(set)
        .where(eq(slackAccessScans.sourceId, sourceId))
        .run();
    const viewer = record.identity.slackUserId;
    const accessKey = (identifier: string) => ({ sourceId, identifier });
    const readEvidence = (db: ReadDatabase, place: string) =>
      db
        .select()
        .from(slackAccessEvidence)
        .where(
          and(
            eq(slackAccessEvidence.sourceId, sourceId),
            eq(slackAccessEvidence.nativeId, place),
          ),
        )
        .get();
    const grant = (
      tx: DatabaseTransaction,
      member: typeof slackAccessEvidence.$inferSelect,
    ) => {
      const parsed = slackPlace.safeParse(member.data);
      if (parsed.success)
        this.#grantPositive(
          tx,
          record,
          parsed.data,
          member.sequence,
          now,
          scan.startedAt,
        );
    };
    const drain = (
      tx: DatabaseTransaction,
      rows: Pending[],
      complete: boolean,
    ) => {
      let working = getLive(tx.db, sourceId)!;
      const drained = new Set<string>();
      for (const row of rows) {
        const remove = () => {
          const removed = tx.db
            .delete(slackPendingEvents)
            .where(
              and(
                pendingFor(sourceId),
                eq(slackPendingEvents.eventId, row.eventId),
              ),
            )
            .run();
          if (removed.changes !== 1)
            throw new Error('Slack pending event was not removed');
          if (row.gapRunId) drained.add(row.gapRunId);
        };
        if (row.binding === working.binding) {
          const candidate = stagedLocale.safeParse(row.payload);
          const event = candidate.success
            ? candidate.data
            : liveEvent.parse(row.payload);
          const place = row.place && accessKey(row.place);
          const access = place
            ? placeAccessEvidence(tx.db, place, viewer)
            : undefined;
          if (!complete && access?.visible !== true) continue;
          if (!receipt(tx.db, sourceId, event.eventId)) {
            if (event.kind === 'locale-candidate') {
              const order = placeOrder(tx.db, sourceId, event.place);
              const denied =
                order?.deleted || order?.denied || access?.visible !== true;
              if (
                !denied &&
                !corroboratesLocale(tx.db, record, event) &&
                !(
                  candidate.success &&
                  ownedByGap(tx.db, working, row, candidate.data)
                )
              ) {
                remove();
                // commitIfCurrent still owns this attempt until the end of
                // the transaction. Clear its pointer without retiring it.
                this.#reject(
                  tx,
                  record,
                  { ...working, accessJob: null },
                  now,
                  'staged-locale-corroboration',
                );
                return;
              }
              this.#writeReceipt(tx, sourceId, event, now);
              remove();
              continue;
            }
            this.#writeReceipt(tx, sourceId, event, now);
            if (!place || access?.visible) {
              const alreadyChecked =
                event.kind === 'membership' &&
                event.user === viewer &&
                event.joined &&
                row.gapRunId !== null;
              if (alreadyChecked && place) {
                const prior = placeOrder(tx.db, sourceId, row.place);
                if (
                  !prior?.membership ||
                  compareTime(event.revision, prior.membership) > 0
                )
                  writePlaceOrder(tx, {
                    ...prior,
                    sourceId,
                    place: row.place,
                    membership: event.revision,
                    sequence: reserveObservation(tx, sourceId),
                  });
              }
              this.#apply(
                tx,
                record,
                working,
                event,
                now,
                row.gapRunId === null,
              );
            }
          }
          working = getLive(tx.db, sourceId)!;
        }
        remove();
        if (working.membershipFence !== state.membershipFence) break;
      }
      for (const id of drained) this.recovery.drained(tx, sourceId, id);
      this.#status(tx, working, now);
      return working;
    };
    if (scan.phase === 'drain') {
      return commit((tx) => {
        const eligible =
          state.gapRunId && scan.processed === '~gap'
            ? eq(slackPendingEvents.gapRunId, state.gapRunId)
            : and(
                isNull(slackPendingEvents.gapRunId),
                lte(slackPendingEvents.sequence, scan.admission),
              );
        const rows = tx.db
          .select()
          .from(slackPendingEvents)
          .where(and(pendingFor(sourceId), eligible))
          .orderBy(slackPendingEvents.sequence)
          .limit(batch)
          .all();
        if (rows.length) {
          const working = drain(tx, rows, true);
          if (working) next(tx, working);
        } else {
          this.#resetScan(tx, sourceId);
          this.#set(tx, state, { accessJob: null });
          this.#status(tx, state, now);
        }
      });
    }
    if (scan.phase === 'reconcile') {
      return commit((tx) => {
        const ids = tx.db.all<{ id: string }>(sql`
          SELECT id FROM (
            SELECT ${sourcePlaceAccess.place} AS id FROM ${sourcePlaceAccess} WHERE ${sourcePlaceAccess.sourceId} = ${sourceId} AND ${sourcePlaceAccess.viewer} = ${viewer}
            UNION SELECT ${slackAccessEvidence.nativeId} AS id FROM ${slackAccessEvidence} WHERE ${slackAccessEvidence.sourceId} = ${sourceId}
          ) WHERE id > ${scan.processed} ORDER BY id LIMIT ${batch}`);
        for (const { id } of ids) {
          const member = readEvidence(tx.db, id);
          if (member) grant(tx, member);
          else {
            const prior = placeOrder(tx.db, sourceId, id);
            const sequence = reserveObservation(tx, sourceId);
            writePlaceOrder(tx, {
              ...prior,
              sourceId,
              place: id,
              sequence,
              checkedAt: scan.startedAt,
              denied: true,
            });
            this.records.access(
              tx,
              {
                place: accessKey(id),
                viewer,
                visible: false,
                sourceVersion: { kind: 'snapshot', sequence },
              },
              now,
            );
          }
        }
        if (ids.length === batch) {
          update(tx, { processed: ids.at(-1)!.id });
          next(tx);
          return;
        }
        if (state.opening === null) return;
        const opened = this.#set(tx, state, { held: false });
        this.records.setSourceGate(
          tx,
          sourceId,
          false,
          state.confirmed,
          state.confirmedMono,
        );
        this.#status(
          tx,
          opened,
          now,
          { status: 'behind', reason: 'catching up' },
          true,
        );
        if (!state.gapRunId) throw new Error('Slack gap has no durable run');
        this.recovery.gap(tx, state.gapRunId, state.opening);
        update(tx, { phase: 'drain', processed: '~gap' });
        next(tx, opened);
      });
    }
    const scoped = !state.held;
    if (
      scoped &&
      !ctx.read((db) =>
        db
          .select({ id: slackPendingEvents.eventId })
          .from(slackPendingEvents)
          .where(pendingFor(sourceId))
          .get(),
      )
    )
      return commit((tx) => {
        this.#resetScan(tx, sourceId);
        this.#set(tx, state, { accessJob: null });
        this.#status(tx, state, now);
      });
    const result = await this.session.read(
      ctx.call,
      binding,
      { method: 'users.conversations', user: viewer, cursor: scan.cursor },
      same,
    );
    if (result.kind === 'wait')
      return defer(Math.max(result.until, this.session.now() + 100));
    if (result.kind === 'blocked') {
      const latest = ctx.read(valid);
      if (
        latest &&
        (!this.#fresh(latest) || !ctx.read((db) => this.session.binding(db)))
      )
        return blocked(sessionHold(sourceId));
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) => !!valid(db),
          inputsUnchanged: () => true,
        },
        (tx) => {
          const current = valid(tx.db);
          if (current) next(tx, current);
        },
      );
      return;
    }
    const { outcome, sequence } = result;
    if (
      outcome.kind !== 'page' ||
      outcome.page.method !== 'users.conversations' ||
      outcome.page.limited
    ) {
      if (
        outcome.kind === 'invalid-cursor' ||
        outcome.kind === 'restricted' ||
        (outcome.kind === 'page' &&
          outcome.page.method === 'users.conversations')
      )
        return commit((tx) => {
          this.#resetScan(tx, sourceId);
          this.#set(tx, state, { accessJob: null });
        });
      const retryAt =
        this.session.now() + transientSlackDelayMs(scan.retryCount);
      this.session.database.transaction((tx) => {
        if (this.jobs.ownsAttempt(tx, ctx.job) && same(tx.db))
          update(tx, { retryCount: scan.retryCount + 1, retryAtMs: retryAt });
      });
      return defer(retryAt);
    }
    const page = outcome.page;
    return commit((tx) => {
      if (scan.retryCount) update(tx, { retryCount: 0, retryAtMs: 0 });
      if (page.cursor) {
        const digest = createHash('sha256').update(page.cursor).digest('hex');
        if (
          tx.db
            .insert(slackAccessCursors)
            .values({ sourceId, digest })
            .onConflictDoNothing()
            .run().changes !== 1
        ) {
          this.#resetScan(tx, sourceId);
          this.#set(tx, state, { accessJob: null });
          return;
        }
      }
      for (const raw of page.rows) {
        if (!mapPlace({ sourceId, identity: record.identity, sequence }, raw))
          continue;
        const member = { sourceId, nativeId: raw.id, data: raw, sequence };
        tx.db
          .insert(slackAccessEvidence)
          .values(member)
          .onConflictDoUpdate({
            target: [
              slackAccessEvidence.sourceId,
              slackAccessEvidence.nativeId,
            ],
            set: member,
          })
          .run();
        if (
          scoped &&
          tx.db
            .select({ id: slackPendingEvents.eventId })
            .from(slackPendingEvents)
            .where(
              and(pendingFor(sourceId), eq(slackPendingEvents.place, raw.id)),
            )
            .get()
        )
          grant(tx, member);
      }
      if (scoped) {
        const ready = tx.db
          .select()
          .from(slackPendingEvents)
          .innerJoin(
            sourcePlaceAccess,
            and(
              eq(sourcePlaceAccess.sourceId, slackPendingEvents.sourceId),
              eq(sourcePlaceAccess.place, slackPendingEvents.place),
              eq(sourcePlaceAccess.viewer, viewer),
              eq(sourcePlaceAccess.visible, true),
            ),
          )
          .where(pendingFor(sourceId))
          .orderBy(slackPendingEvents.sequence)
          .limit(batch)
          .all()
          .map((x) => x.slack_live_pending_event);
        const working = drain(tx, ready, false);
        if (!working) return;
        if (working.membershipFence !== state.membershipFence) {
          next(tx, working);
          return;
        }
      }
      update(
        tx,
        page.cursor
          ? { cursor: page.cursor }
          : { phase: scoped ? 'drain' : 'reconcile' },
      );
      next(tx);
    });
  }
}
