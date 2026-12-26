import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt, gte, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { blocked, defer, type JobContext, type Jobs } from '@accomplice/jobs';
import {
  canReadPlace,
  canReadCommittedPlace,
  compareTime,
  placeAccessEvidence,
  readHealth,
  slackAccessOpen,
  writeSourceHealth,
  slackCatchUpRuns as runs,
  slackCatchUpSteps as steps,
  slackHistoryRuns,
  slackHistoryPlaces,
  slackHistoryLimits,
  slackPendingEvents,
  slackLiveState,
  slackScanEvidence as evidence,
  sourceMessages,
  sourceMessageThreads,
  sourcePlaceAccess,
  type CommonRecords,
  type SourceRecord,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { epoch, mapMessage, messageKey, slackTime } from '../map/index.js';
import { anchorMappedObservation } from '../map/identities.js';
import { reserveObservation } from '../pacing.js';
import {
  positiveSlackRead,
  type ContentPage,
  type ContentReadRequest,
} from '../read.js';
import {
  transientSlackDelayMs,
  type SlackBinding,
  type SlackSession,
} from '../session.js';
import { getLive, historyAccess, limits, recordLimit } from '../live/state.js';

const day = 86_400_000;
const batch = 100;
const type = 'slack.catch-up';
const sessionHold = (id: string) => 'slack-catch-up-session:' + id;
const drainHold = (id: string) => 'slack-gap-drain:' + id;
type Run = typeof runs.$inferSelect;
type Step = typeof steps.$inferSelect;
const runFor = (db: ReadDatabase, id: string) =>
  db.select().from(runs).where(eq(runs.id, id)).get();
const pending = (runId: string) =>
  and(eq(steps.runId, runId), eq(steps.state, 'pending'));
const get = (db: ReadDatabase, run: string) =>
  db
    .select()
    .from(steps)
    .where(pending(run))
    .orderBy(
      sql`${steps.jobId} IS NULL`,
      sql`CASE ${steps.kind} WHEN 'seed' THEN
        CASE WHEN ${steps.cursor} LIKE '~threads%' THEN 2 ELSE 0 END
        WHEN 'history' THEN 1 WHEN 'replies' THEN 3 WHEN 'search' THEN 4 ELSE 5 END`,
      steps.id,
    )
    .get();

export class SlackRecovery {
  onGapProgress?: (tx: DatabaseTransaction) => void;
  constructor(
    readonly session: SlackSession,
    readonly jobs: Jobs,
    readonly records: CommonRecords,
    readonly overlap = 120_000,
    readonly lookback = 7 * day,
  ) {
    jobs.defineJobType({
      type,
      payload: z.strictObject({
        run: z.uuid(),
        step: z.uuid(),
        generation: z.int().nonnegative(),
      }),
      priorityClass: 'user-visible',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx, job) => this.#page(ctx, job),
    });
    records.onProjectionChange((tx, change) => {
      if (change.kind === 'source-gate' && !change.held)
        this.sessionReady(tx, change.sourceId);
    });
  }

  sessionReady(tx: DatabaseTransaction, sourceId: string) {
    if (
      getLive(tx.db, sourceId)?.opening != null &&
      this.session.binding(tx.db)?.record.id === sourceId &&
      slackAccessOpen(tx.db, sourceId, this.session.now())
    ) {
      this.jobs.unblock(tx, sessionHold(sourceId));
      // A lapse records no hold, so reopening after one changes no source gate.
      // Import pages must be woken here too.
      this.jobs.unblock(tx, historyAccess(sourceId));
    }
  }

  #needsDrain(db: ReadDatabase, sourceId: string, runId: string) {
    return !!db
      .select({ id: slackPendingEvents.eventId })
      .from(slackPendingEvents)
      .where(
        and(
          eq(slackPendingEvents.sourceId, sourceId),
          eq(slackPendingEvents.gapRunId, runId),
        ),
      )
      .get();
  }

  drained(tx: DatabaseTransaction, sourceId: string, runId: string) {
    if (!this.#needsDrain(tx.db, sourceId, runId))
      this.jobs.unblock(tx, drainHold(runId));
  }
  #new(
    tx: DatabaseTransaction,
    record: SourceRecord,
    kind: Run['kind'],
    reason: string,
    from: number,
    to: number,
    overlap: number,
    generation: number,
    state: Run['state'] = 'active',
  ) {
    const id = randomUUID();
    tx.db
      .insert(runs)
      .values({
        id,
        sourceId: record.id,
        kind,
        reason,
        from,
        to,
        overlap,
        lookback: this.lookback,
        scanFrom: Math.max(0, from - overlap),
        scanTo: to + overlap,
        generation,
        state,
      })
      .run();
    return id;
  }
  discardPausedScan(
    tx: DatabaseTransaction,
    sourceId: string,
    current: string | null,
  ) {
    if (current) this.#obsolete(tx, sourceId, current);
  }

  #obsolete(tx: DatabaseTransaction, sourceId: string, keep?: string) {
    const obsolete = tx.db
      .update(runs)
      .set({ state: 'obsolete' })
      .where(
        and(
          eq(runs.sourceId, sourceId),
          keep ? ne(runs.id, keep) : undefined,
          or(eq(runs.state, 'active'), eq(runs.state, 'waiting')),
          or(eq(runs.kind, 'gap'), eq(runs.kind, 'setup-bridge')),
        ),
      )
      .returning({ id: runs.id })
      .all();
    for (const { id } of obsolete) {
      this.jobs.retireWake(tx, drainHold(id));
      const step = get(tx.db, id);
      if (step?.jobId != null)
        this.jobs.retireHandler(
          tx,
          `${type}:${step.id}:${step.generation}`,
          step.jobId,
        );
    }
  }
  prepare(
    tx: DatabaseTransaction,
    record: SourceRecord,
    from: number,
    generation: number,
    reason: string,
    sameSession: boolean,
  ) {
    // Keep one bounded scan. The newest gap owns staging and the next
    // interval, but has no steps until the frozen scan finishes.
    const prefix = sameSession ? this.#startedGap(tx.db, record.id) : undefined;
    const keep =
      prefix && prefix.from === from && prefix.to <= this.session.now()
        ? prefix
        : undefined;
    this.#obsolete(tx, record.id, keep?.id);
    if (keep) {
      const step = get(tx.db, keep.id)!;
      this.jobs.retireWake(tx, drainHold(keep.id));
      if (step.jobId !== null) {
        this.jobs.retireHandler(
          tx,
          `${type}:${step.id}:${step.generation}`,
          step.jobId,
        );
        this.#set(tx, step, { jobId: null, generation: step.generation + 1 });
      }
      tx.db
        .update(runs)
        .set({ state: 'waiting', generation })
        .where(eq(runs.id, keep.id))
        .run();
    }
    return this.#new(
      tx,
      record,
      'gap',
      reason,
      from,
      from,
      this.overlap,
      generation,
      'waiting',
    );
  }
  #startedGap(db: ReadDatabase, sourceId: string) {
    return db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.sourceId, sourceId),
          eq(runs.kind, 'gap'),
          or(eq(runs.state, 'waiting'), eq(runs.state, 'active')),
          sql`exists (select 1 from ${steps} where ${steps.runId} = ${runs.id} and ${steps.state} = 'pending')`,
        ),
      )
      .get();
  }

  gap(tx: DatabaseTransaction, run: string, opening: number) {
    const prior = runFor(tx.db, run);
    if (prior?.state !== 'waiting') throw new Error('Obsolete Slack gap');
    const prefix = this.#startedGap(tx.db, prior.sourceId);
    // A backwards clock cannot produce a valid seam. Re-read the whole gap.
    const resume = prefix && prefix.to <= opening;
    if (prefix && !resume)
      tx.db
        .update(runs)
        .set({ state: 'obsolete' })
        .where(eq(runs.id, prefix.id))
        .run();
    const from = resume ? prefix.to : prior.from;
    tx.db
      .update(runs)
      .set({
        from,
        scanFrom: Math.max(0, from - prior.overlap),
        to: opening,
        scanTo: opening + prior.overlap,
        state: 'active',
      })
      .where(eq(runs.id, run))
      .run();
    if (resume) {
      tx.db
        .update(runs)
        .set({ state: 'active' })
        .where(eq(runs.id, prefix.id))
        .run();
      this.#pump(tx, prefix.id);
    } else this.#startGap(tx, run);
  }

  #startGap(tx: DatabaseTransaction, run: string) {
    this.#step(tx, run, 'seed');
    this.#step(tx, run, 'finish');
    this.#pump(tx, run);
  }
  bridge(
    tx: DatabaseTransaction,
    record: SourceRecord,
    from: number,
    opening: number,
    generation: number,
  ) {
    const run = this.#new(
      tx,
      record,
      'setup-bridge',
      'initial opening',
      from,
      opening,
      this.overlap,
      generation,
    );
    this.#step(tx, run, 'seed');
    this.#step(tx, run, 'finish');
    this.#pump(tx, run);
  }
  added(
    tx: DatabaseTransaction,
    record: SourceRecord,
    place: string,
    generation: number,
  ) {
    const reason = `${place}:${generation}`;
    if (
      tx.db
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.sourceId, record.id),
            eq(runs.kind, 'added-place'),
            eq(runs.reason, reason),
          ),
        )
        .get()
    )
      return;
    const to = this.session.now();
    const run = this.#new(
      tx,
      record,
      'added-place',
      reason,
      Math.max(0, to - 30 * day),
      to,
      0,
      generation,
    );
    this.#step(tx, run, 'history', place);
    this.#step(tx, run, 'finish');
    this.#pump(tx, run);
  }
  thread(
    tx: DatabaseTransaction,
    record: SourceRecord,
    place: string,
    root: string,
    eventId: string,
  ) {
    const to = this.session.now();
    const run = this.#new(
      tx,
      record,
      'live-thread',
      eventId,
      Math.min(to, epoch(root)),
      to,
      0,
      0,
    );
    this.#step(tx, run, 'replies', place, root);
    this.#step(tx, run, 'finish');
    this.#pump(tx, run);
  }
  maintain(tx: DatabaseTransaction, record: SourceRecord) {
    // This sweep also settles exhausted exact jobs, without pretending the provider returned an empty page.
    const active = tx.db
      .select()
      .from(runs)
      .where(and(eq(runs.sourceId, record.id), eq(runs.state, 'active')))
      .limit(batch)
      .all();
    for (const run of active) {
      const step = get(tx.db, run.id);
      if (step?.jobId !== null && step?.jobId !== undefined) {
        const status = this.jobs.status(tx.db, step.jobId);
        if (status === 'done') this.#schedule(tx, step, true);
        else if (status === 'dead' || status === undefined)
          this.#schedule(tx, step, true);
      }
      this.#pump(tx, run.id);
    }
    this.initial(tx, record);
  }
  initial(tx: DatabaseTransaction, record: SourceRecord) {
    const initial = tx.db
      .select()
      .from(slackHistoryRuns)
      .where(eq(slackHistoryRuns.sourceId, record.id))
      .get();
    if (initial?.phase !== 'done') return;
    const existed = tx.db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.sourceId, record.id),
          eq(runs.kind, 'initial-thread-discovery'),
        ),
      )
      .get();
    if (existed) return;
    const run = this.#new(
      tx,
      record,
      'initial-thread-discovery',
      'initial setup',
      initial.from,
      initial.to,
      0,
      0,
    );
    this.#step(tx, run, 'seed');
    this.#step(tx, run, 'finish');
    this.#pump(tx, run);
    if (record.health.history.status !== 'limited')
      writeSourceHealth(
        tx,
        record.id,
        {
          ...record.health,
          history: {
            status: 'loading',
            unit: 'thread discovery',
            completed: 0,
            oldestCoveredAt: initial.from,
          },
        },
        this.session.now(),
      );
  }
  #set(tx: DatabaseTransaction, step: Step, next: Partial<Step>) {
    tx.db.update(steps).set(next).where(eq(steps.id, step.id)).run();
  }
  #step(
    tx: DatabaseTransaction,
    runId: string,
    kind: Step['kind'],
    place = '',
    root = '',
  ) {
    tx.db
      .insert(steps)
      .values({ id: randomUUID(), runId, kind, place, root })
      .onConflictDoNothing()
      .run();
  }
  #schedule(tx: DatabaseTransaction, step: Step, next = false) {
    const generation = step.generation + (next ? 1 : 0);
    const jobId = this.jobs.enqueue(tx, {
      type,
      key: `${type}:${step.id}:${generation}`,
      payload: { run: step.runId, step: step.id, generation },
    });
    this.#set(tx, step, { generation, jobId });
  }
  #pump(tx: DatabaseTransaction, run: string) {
    const step = get(tx.db, run);
    if (step?.jobId === null) this.#schedule(tx, step);
  }
  #settle(tx: DatabaseTransaction, run: Run, step: Step, limited: boolean) {
    this.#set(tx, step, { state: limited ? 'limited' : 'complete' });
    tx.db.delete(evidence).where(eq(evidence.stepId, step.id)).run();
    if (limited)
      tx.db
        .update(runs)
        .set({ limited: true })
        .where(eq(runs.id, run.id))
        .run();
  }
  #valid(db: ReadDatabase, run: Run, binding: SlackBinding) {
    const state = getLive(db, run.sourceId);
    return (
      runFor(db, run.id)?.state === 'active' &&
      binding.record.id === run.sourceId &&
      this.session.contentCurrent(db, binding) &&
      !!state?.opening &&
      (run.kind !== 'gap' || state.accessGeneration === run.generation)
    );
  }
  async #page(
    ctx: JobContext,
    job: { run: string; step: string; generation: number },
  ) {
    const current = (db: ReadDatabase) =>
      db
        .select()
        .from(steps)
        .where(
          and(
            pending(job.run),
            eq(steps.id, job.step),
            eq(steps.generation, job.generation),
            eq(steps.jobId, ctx.job.id),
          ),
        )
        .get();
    const loaded = ctx.read((db) => ({
      step: current(db),
      run: runFor(db, job.run),
      binding: this.session.binding(db),
    }));
    const { step, run, binding } = loaded;
    if (!run || !step || run.state !== 'active') {
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) =>
            !!current(db) && runFor(db, job.run)?.state === 'active',
          inputsUnchanged: () => true,
        },
        () => {},
      );
      return;
    }
    const now = this.session.now();
    if (!binding || !ctx.read((db) => this.#valid(db, run, binding)))
      return blocked(sessionHold(run.sourceId));
    if ((run.kind === 'gap' || run.kind === 'setup-bridge') && now < run.scanTo)
      return defer(run.scanTo);
    if (step.retryAtMs > now) return defer(step.retryAtMs);
    const commit = (work: (tx: DatabaseTransaction) => void) => {
      ctx.commitIfCurrent(
        {
          accessIntact: (db) => this.#valid(db, run, binding),
          notSuperseded: (db) => !!current(db),
          inputsUnchanged: () => true,
        },
        work,
      );
    };
    const viewer = binding.record.identity.slackUserId;
    const place = { sourceId: run.sourceId, identifier: step.place };
    const epoch = step.place
      ? ctx.read((db) => placeAccessEvidence(db, place, viewer)?.epoch)
      : undefined;
    const visible = (db: ReadDatabase) =>
      !step.place ||
      (canReadCommittedPlace(db, place, viewer) &&
        placeAccessEvidence(db, place, viewer)?.epoch === epoch &&
        (step.accessEpoch === null || step.accessEpoch === epoch));
    const settle = (tx: DatabaseTransaction, limited: boolean) => {
      this.#settle(tx, run, step, limited);
      this.#pump(tx, run.id);
    };
    if (!ctx.read(visible)) return commit((tx) => settle(tx, true));
    if (step.kind === 'seed')
      return commit((tx) => this.#seed(tx, run, step, viewer));
    if (step.kind === 'finish') {
      if (
        run.kind === 'gap' &&
        ctx.read((db) => this.#needsDrain(db, run.sourceId, run.id))
      )
        return blocked(drainHold(run.id));
      return commit((tx) => this.#finish(tx, run, step));
    }

    const candidates =
      run.kind === 'gap' &&
      (step.kind === 'history' || step.kind === 'replies');
    const knownRestriction =
      candidates &&
      ctx.read((db) =>
        Boolean(
          db
            .select({ id: slackHistoryLimits.pageId })
            .from(slackHistoryLimits)
            .innerJoin(
              slackHistoryRuns,
              eq(slackHistoryRuns.id, slackHistoryLimits.runId),
            )
            .where(
              and(
                eq(slackHistoryRuns.sourceId, run.sourceId),
                eq(slackHistoryLimits.reason, 'source-restriction'),
                lte(slackHistoryLimits.from, run.scanTo),
                gte(slackHistoryLimits.to, run.scanFrom),
                or(
                  isNull(slackHistoryLimits.place),
                  eq(slackHistoryLimits.place, step.place),
                ),
                or(
                  isNull(slackHistoryLimits.root),
                  eq(slackHistoryLimits.root, step.root),
                ),
              ),
            )
            .get(),
        ),
      );
    if (candidates && step.admitted === null) {
      return commit((tx) => {
        if (!visible(tx.db)) {
          settle(tx, true);
          return;
        }
        const rows = tx.db
          .select({
            identifier: sourceMessages.identifier,
            version: sourceMessages.materialVersion,
            observation: sourceMessages.observation,
          })
          .from(sourceMessages)
          .where(
            and(
              eq(sourceMessages.sourceId, run.sourceId),
              eq(sourceMessages.placeId, step.place),
              eq(sourceMessages.deleted, false),
              gt(sourceMessages.identifier, step.absenceCursor ?? ''),
              step.kind === 'history'
                ? and(
                    isNull(sourceMessages.parentId),
                    gte(sourceMessages.sourceTime, run.scanFrom),
                    lte(sourceMessages.sourceTime, run.to),
                  )
                : or(
                    eq(
                      sourceMessages.parentId,
                      messageKey(step.place, step.root),
                    ),
                    eq(
                      sourceMessages.identifier,
                      messageKey(step.place, step.root),
                    ),
                  ),
            ),
          )
          .orderBy(sourceMessages.identifier)
          .limit(batch)
          .all();
        for (const m of rows)
          tx.db
            .insert(evidence)
            .values({
              stepId: step.id,
              generation: step.resets,
              nativeId: m.identifier,
              version: m.version,
              observation: m.observation,
            })
            .onConflictDoNothing()
            .run();
        this.#set(tx, step, { accessEpoch: epoch ?? null });
        if (rows.length === batch)
          this.#set(tx, step, { absenceCursor: rows.at(-1)!.identifier });
        else this.#set(tx, step, { admitted: now, absenceCursor: null });
        this.#schedule(tx, step, true);
      });
    }
    if (step.cursor === 'reconcile' && candidates) {
      return commit((tx) =>
        visible(tx.db)
          ? this.#absence(tx, run, step, viewer, settle)
          : settle(tx, true),
      );
    }
    const request = this.#request(run, step);
    const result = await this.session.read(
      ctx.call,
      binding,
      request,
      (db) => !!current(db) && this.#valid(db, run, binding) && visible(db),
    );
    if (result.kind === 'blocked') {
      const ready = ctx.read((db) => {
        const latest = this.session.binding(db);
        return latest && this.#valid(db, run, latest);
      });
      if (
        !ready &&
        ctx.read(
          (db) => !!current(db) && runFor(db, job.run)?.state === 'active',
        )
      )
        return blocked(sessionHold(run.sourceId));
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) =>
            !!current(db) && runFor(db, job.run)?.state === 'active',
          inputsUnchanged: () => true,
        },
        (tx) => {
          const latest = current(tx.db);
          if (latest) this.#schedule(tx, latest, true);
        },
      );
      return;
    }
    if (result.kind === 'wait')
      return defer(Math.max(result.until, this.session.now() + 100));
    const { outcome, sequence } = result;
    if (outcome.kind === 'retry') {
      const retryAt =
        this.session.now() + transientSlackDelayMs(step.retryCount);
      this.session.database.transaction((tx) => {
        if (
          this.jobs.ownsAttempt(tx, ctx.job) &&
          current(tx.db) &&
          this.#valid(tx.db, run, binding)
        )
          this.#set(tx, step, {
            retryCount: step.retryCount + 1,
            retryAtMs: retryAt,
          });
      });
      return defer(retryAt);
    }
    return commit((tx) => {
      if (step.retryCount) this.#set(tx, step, { retryCount: 0, retryAtMs: 0 });
      if (!visible(tx.db)) {
        settle(tx, true);
        return;
      }
      if (
        outcome.kind === 'invalid-cursor' &&
        step.cursor &&
        step.resets === 0
      ) {
        tx.db.delete(evidence).where(eq(evidence.stepId, step.id)).run();
        this.#set(tx, step, {
          cursor: '',
          resets: 1,
          admitted: null,
          absenceCursor: null,
          limited: false,
        });
        this.#schedule(tx, step, true);
        return;
      }
      if (outcome.kind !== 'page' || outcome.page.method !== request.method) {
        settle(tx, true);
        return;
      }
      if (step.place) this.#set(tx, step, { accessEpoch: epoch ?? null });
      const more = this.#consume(
        tx,
        run,
        step,
        binding,
        outcome.page,
        sequence,
        candidates && !knownRestriction,
      );
      if (more === 'done') settle(tx, false);
      else if (more === 'limited') settle(tx, true);
      else this.#schedule(tx, step, true);
    });
  }
  #request(run: Run, step: Step): ContentReadRequest {
    if (step.kind === 'search') {
      // Broad whole-date query; exact UTC decimal time and place visibility are checked locally.
      const date = (t: number) =>
        new Date(Math.max(0, t)).toISOString().slice(0, 10);
      return {
        method: 'search.messages',
        after: date(run.scanFrom - day),
        before: date(run.scanTo + 2 * day),
        page: Number(step.cursor || '1'),
      };
    }
    return step.kind === 'replies'
      ? {
          method: 'conversations.replies',
          channel: step.place,
          ts: step.root,
          cursor: step.cursor,
        }
      : {
          method: 'conversations.history',
          channel: step.place,
          oldest: slackTime(run.scanFrom),
          latest: slackTime(run.scanTo),
          cursor: step.cursor,
        };
  }
  #seed(tx: DatabaseTransaction, run: Run, step: Step, viewer: string) {
    if (step.cursor !== '~threads' && !step.cursor.startsWith('~threads/')) {
      const places = tx.db
        .select({ place: sourcePlaceAccess.place })
        .from(sourcePlaceAccess)
        .where(
          and(
            eq(sourcePlaceAccess.sourceId, run.sourceId),
            eq(sourcePlaceAccess.viewer, viewer),
            eq(sourcePlaceAccess.visible, true),
            gt(sourcePlaceAccess.place, step.cursor),
          ),
        )
        .orderBy(sourcePlaceAccess.place)
        .limit(batch)
        .all();
      if (run.kind === 'gap' || run.kind === 'setup-bridge')
        for (const { place } of places)
          this.#step(tx, run.id, 'history', place);
      if (
        places.length === batch &&
        (run.kind === 'gap' || run.kind === 'setup-bridge')
      ) {
        this.#set(tx, step, { cursor: places.at(-1)!.place });
        this.#schedule(tx, step, true);
      } else {
        this.#set(tx, step, {
          cursor: '~threads',
          jobId: null,
          generation: step.generation + 1,
        });
        this.#pump(tx, run.id);
      }
      return;
    }
    const after = step.cursor.slice('~threads/'.length);
    const from =
      run.kind === 'gap' ? Math.max(0, run.from - run.lookback) : run.from;
    const rows = tx.db
      .select({
        identifier: sourceMessages.identifier,
        parent: sourceMessages.parentId,
        place: sourceMessages.placeId,
        ts: sourceMessages.timestamp,
        knownThread: sourceMessageThreads.identifier,
      })
      .from(sourceMessages)
      .leftJoin(
        sourceMessageThreads,
        and(
          eq(sourceMessages.sourceId, sourceMessageThreads.sourceId),
          eq(sourceMessages.identifier, sourceMessageThreads.identifier),
        ),
      )
      .where(
        and(
          eq(sourceMessages.sourceId, run.sourceId),
          eq(sourceMessages.deleted, false),
          gt(sourceMessages.identifier, after),
          or(
            and(
              gte(sourceMessages.sourceTime, from),
              lte(sourceMessages.sourceTime, run.scanTo),
            ),
            and(
              gte(sourceMessageThreads.activity, from),
              lte(sourceMessageThreads.activity, run.scanTo),
            ),
          ),
        ),
      )
      .orderBy(sourceMessages.identifier)
      .limit(batch)
      .all();
    for (const row of rows) {
      if (!this.#visible(tx.db, run, row.place, viewer)) continue;
      if (
        row.knownThread ||
        row.parent ||
        tx.db
          .select({ id: sourceMessages.id })
          .from(sourceMessages)
          .where(
            and(
              eq(sourceMessages.sourceId, run.sourceId),
              eq(sourceMessages.parentId, row.identifier),
            ),
          )
          .get()
      )
        this.#step(
          tx,
          run.id,
          'replies',
          row.place,
          row.parent?.slice(row.place.length + 1) ?? row.ts,
        );
    }
    if (rows.length === batch) {
      this.#set(tx, step, { cursor: '~threads/' + rows.at(-1)!.identifier });
      this.#schedule(tx, step, true);
    } else {
      this.#step(tx, run.id, 'search');
      this.#settle(tx, run, step, false);
      // History runs before thread seeding. Its method is now free even
      // when reply recovery needs many more pages.
      if (run.kind === 'gap') this.onGapProgress?.(tx);
      this.#pump(tx, run.id);
    }
  }
  #visible(db: ReadDatabase, run: Run, place: string, viewer: string) {
    if (
      !canReadPlace(db, { sourceId: run.sourceId, identifier: place }, viewer)
    )
      return false;
    return (
      run.kind !== 'initial-thread-discovery' ||
      Boolean(
        db
          .select({ place: slackHistoryPlaces.place })
          .from(slackHistoryPlaces)
          .innerJoin(
            slackHistoryRuns,
            eq(slackHistoryRuns.id, slackHistoryPlaces.runId),
          )
          .where(
            and(
              eq(slackHistoryRuns.sourceId, run.sourceId),
              eq(slackHistoryPlaces.place, place),
            ),
          )
          .get(),
      )
    );
  }
  #consume(
    tx: DatabaseTransaction,
    run: Run,
    step: Step,
    binding: SlackBinding,
    page: ContentPage,
    sequence: number,
    candidates: boolean,
  ) {
    let skipped = false;
    const inRange = (ts: string) =>
      compareTime(ts, slackTime(run.scanFrom)) >= 0 &&
      compareTime(ts, slackTime(run.scanTo)) <= 0;
    const viewer = binding.record.identity.slackUserId;
    if (page.method === 'search.messages') {
      for (const hit of page.rows) {
        const place = hit.channel.id;
        if (
          hit.thread_ts &&
          hit.thread_ts !== hit.ts &&
          inRange(hit.ts) &&
          compareTime(hit.thread_ts, hit.ts) < 0 &&
          this.#visible(tx.db, run, place, viewer)
        )
          this.#step(tx, run.id, 'replies', place, hit.thread_ts);
      }
    } else if (
      page.method === 'conversations.history' ||
      page.method === 'conversations.replies'
    ) {
      const context = {
        sourceId: run.sourceId,
        identity: binding.record.identity,
        sequence,
      };
      for (const raw of page.rows) {
        if (
          run.kind === 'live-thread' &&
          !positiveSlackRead(raw, step.place, step.root)
        ) {
          skipped = true;
          continue;
        }
        const m = raw.message ?? raw.previous_message ?? raw;
        const ts = raw.deleted_ts ?? m.ts;
        if (step.kind === 'history' && !inRange(ts)) continue;
        if (
          run.kind !== 'live-thread' &&
          step.kind === 'replies' &&
          ts !== step.root &&
          m.thread_ts !== step.root
        )
          throw new Error('Slack returned unrelated thread');
        const mapped = mapMessage(context, step.place, raw);
        anchorMappedObservation(
          this.records,
          tx,
          mapped,
          this.session.now(),
          viewer,
        );
        if (mapped.kind === 'activity')
          this.records.activity(
            tx,
            mapped.activity,
            this.session.now(),
            viewer,
          );
        else {
          this.records.message(tx, mapped.message, this.session.now(), viewer);
          if (step.kind === 'history' && mapped.thread)
            this.#step(tx, run.id, 'replies', step.place, mapped.thread);
          if (candidates)
            tx.db
              .insert(evidence)
              .values({
                stepId: step.id,
                generation: step.resets,
                nativeId: mapped.message.identifier,
                seen: true,
              })
              .onConflictDoUpdate({
                target: [
                  evidence.stepId,
                  evidence.generation,
                  evidence.nativeId,
                ],
                set: { seen: true },
              })
              .run();
        }
      }
    } else throw new Error('Unexpected Slack recovery page');
    if (page.cursor) {
      const digest =
        'cursor/' + createHash('sha256').update(page.cursor).digest('hex');
      if (
        tx.db
          .insert(evidence)
          .values({
            stepId: step.id,
            generation: step.resets,
            nativeId: digest,
          })
          .onConflictDoNothing()
          .run().changes !== 1
      )
        return 'limited';
      this.#set(tx, step, {
        cursor: page.cursor,
        limited: step.limited || page.limited || skipped,
      });
      return 'next';
    }
    if (page.method === 'search.messages') return 'done';
    if (step.limited || page.limited || skipped) return 'limited';
    if (!candidates) return 'done';
    if (
      step.kind === 'replies' &&
      !tx.db
        .select()
        .from(evidence)
        .where(
          and(
            eq(evidence.stepId, step.id),
            eq(evidence.generation, step.resets),
            eq(evidence.nativeId, messageKey(step.place, step.root)),
            eq(evidence.seen, true),
          ),
        )
        .get()
    )
      return 'limited';
    this.#set(tx, step, { cursor: 'reconcile' });
    return 'next';
  }
  #absence(
    tx: DatabaseTransaction,
    run: Run,
    step: Step,
    viewer: string,
    settle: (tx: DatabaseTransaction, limited: boolean) => void,
  ) {
    const rows = tx.db
      .select({ candidate: evidence, message: sourceMessages })
      .from(evidence)
      .innerJoin(
        sourceMessages,
        and(
          eq(sourceMessages.sourceId, run.sourceId),
          eq(sourceMessages.identifier, evidence.nativeId),
        ),
      )
      .where(
        and(
          eq(evidence.stepId, step.id),
          eq(evidence.generation, step.resets),
          eq(evidence.seen, false),
          gt(evidence.nativeId, step.absenceCursor ?? ''),
        ),
      )
      .orderBy(evidence.nativeId)
      .limit(batch)
      .all();
    // Reserve an observation at reconciliation: later authorized positive reads can correct it.
    const observation = reserveObservation(tx, run.sourceId);
    for (const { candidate, message } of rows) {
      if (
        candidate.version !== message.materialVersion ||
        candidate.observation !== message.observation ||
        message.deleted
      )
        continue;
      this.records.message(
        tx,
        {
          sourceId: message.sourceId,
          identifier: message.identifier,
          place: { sourceId: message.sourceId, identifier: message.placeId },
          timestamp: message.timestamp,
          sourceTime: message.sourceTime,
          link: null,
          sourceVersion: { kind: 'inferred-deleted', observation },
        },
        this.session.now(),
        viewer,
      );
    }
    if (rows.length < batch) settle(tx, false);
    else {
      this.#set(tx, step, { absenceCursor: rows.at(-1)!.candidate.nativeId });
      this.#schedule(tx, step, true);
    }
  }
  #finish(tx: DatabaseTransaction, run: Run, step: Step) {
    const health = readHealth(tx.db, run.sourceId)!;
    const successor =
      run.kind === 'gap' ? getLive(tx.db, run.sourceId)?.gapRunId : null;
    const more = !!successor && successor !== run.id;
    if (run.kind === 'gap') {
      this.jobs.retireWake(tx, drainHold(run.id));
      tx.db
        .update(slackLiveState)
        .set(more ? { gapStart: run.to } : { gapStart: null, gapRunId: null })
        .where(eq(slackLiveState.sourceId, run.sourceId))
        .run();
      recordLimit(tx, run.sourceId, 'older-thread-replies', run.from, run.to);
      recordLimit(tx, run.sourceId, 'gap-edits-deletions', run.from, run.to);
      recordLimit(tx, run.sourceId, 'gap-activities', run.from, run.to);
      if (run.limited)
        recordLimit(tx, run.sourceId, 'gap-read-limited', run.from, run.to);
      writeSourceHealth(
        tx,
        run.sourceId,
        {
          ...health,
          live: more ? health.live : { status: 'current', since: run.to },
          coverageLimits: limits(tx.db, run.sourceId),
        },
        this.session.now(),
      );
    } else if (run.kind === 'setup-bridge') {
      recordLimit(tx, run.sourceId, 'older-thread-replies', run.from, run.to);
      recordLimit(tx, run.sourceId, 'gap-edits-deletions', run.from, run.to);
      if (run.limited)
        recordLimit(tx, run.sourceId, 'gap-read-limited', run.from, run.to);
      writeSourceHealth(
        tx,
        run.sourceId,
        { ...health, coverageLimits: limits(tx.db, run.sourceId) },
        this.session.now(),
      );
    } else if (run.kind === 'initial-thread-discovery') {
      recordLimit(
        tx,
        run.sourceId,
        'initial-thread-discovery',
        run.from,
        run.to,
      );
      const limit = {
        period: { from: run.from, to: run.to },
        description:
          'Slack search could not verify complete reply coverage for this period.',
      };
      writeSourceHealth(
        tx,
        run.sourceId,
        {
          ...health,
          coverageLimits: limits(tx.db, run.sourceId),
          history: {
            status: 'limited',
            limits:
              health.history.status === 'limited'
                ? health.history.limits
                : [
                    {
                      ...limit,
                      description: 'Initial reply discovery was limited.',
                    },
                  ],
          },
        },
        this.session.now(),
      );
    }
    this.#settle(tx, run, step, false);
    tx.db
      .update(runs)
      .set({ state: 'complete' })
      .where(and(eq(runs.id, run.id), ne(runs.state, 'obsolete')))
      .run();
    if (more) this.#startGap(tx, successor);
    else if (run.kind === 'gap') this.onGapProgress?.(tx);
  }
}
