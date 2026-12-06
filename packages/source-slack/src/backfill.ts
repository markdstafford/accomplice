import type { SlackDirectory } from './directory.js';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  blocked,
  continueWith,
  defer,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import {
  canReadPlace,
  compareTime,
  lockSourceIdentity,
  readHealth,
  placeAccessEvidence,
  slackAccessOpen,
  readSlackSource,
  writeSourceHealth,
  type CommonRecords,
  type CoverageLimit,
  type SourceRecord,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { SourceHealth } from '@accomplice/contract';
import { z } from 'zod';
import {
  epoch,
  mapBot,
  mapMember,
  mapMessage,
  mapPlace,
  membership,
  slackTime,
  type MappingContext,
} from './map/index.js';
import { refreshDelay, registerPacing } from './pacing.js';
import type { SlackPage, SlackReadRequest } from './read.js';
import { placeOrder } from './live/state.js';
import { SlackSession, type SlackBinding } from './session.js';
import {
  slackCursorHistory,
  slackHistoryLimits,
  slackHistoryPages,
  slackHistoryPlaces,
  slackHistoryRuns,
  slackHistoryStagedPages as stagedPages,
  slackCatchUpRuns,
} from '@accomplice/sources';

const day = 86_400_000;
const pageType = 'slack.history-page';
const sweepType = 'slack.history-reconcile';
const historyAccess = (id: string) => 'slack-history-access:' + id;
const repair = 'slack.history-access';
const stagedSlot = (runId: string) => 'slack-history-staged-slot:' + runId;
// Keep Slack page handlers below the shared admission budget even while a
// single method is slow. Unadmitted descriptors remain durable in SQLite.
const batch = 8;
const payload = z.strictObject({
  id: z.uuid(),
  generation: z.int().nonnegative(),
});
const retry = { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 } as const;
type Page = typeof slackHistoryPages.$inferSelect;
type Run = typeof slackHistoryRuns.$inferSelect;
type Limit = typeof slackHistoryLimits.$inferSelect;
type PageJob = z.infer<typeof payload>;
const pending = eq(slackHistoryPages.state, 'pending');
const openRun = (db: ReadDatabase, sourceId: string) =>
  db
    .select()
    .from(slackHistoryRuns)
    .where(eq(slackHistoryRuns.sourceId, sourceId))
    .get();
const runById = (db: ReadDatabase, id: string) =>
  db.select().from(slackHistoryRuns).where(eq(slackHistoryRuns.id, id)).get();
const pageById = (db: ReadDatabase, id: string) =>
  db.select().from(slackHistoryPages).where(eq(slackHistoryPages.id, id)).get();
const forRun = (run: Run) => eq(slackHistoryPages.runId, run.id);
const isCoverage = (page: Page) =>
  page.phase !== 'directory' && page.phase !== 'bot';

type HistoryPageIdentity = {
  sourceId: string;
  viewer: string;
  pageId: string;
  checkpoint: number;
};
export interface HistoryPageAdmission {
  waiting(db: ReadDatabase, page: HistoryPageIdentity): string | undefined;
  accepting(tx: DatabaseTransaction): number;
  accepted(
    tx: DatabaseTransaction,
    page: HistoryPageIdentity,
    before: number,
  ): void;
}
const messagePage = (page: Page) =>
  page.phase === 'history' || page.phase === 'thread';
const stagedPage = (db: ReadDatabase, runId: string) =>
  db.select().from(stagedPages).where(eq(stagedPages.runId, runId)).get();
const stagedBinding = (binding: SlackBinding) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        binding.record.id,
        binding.record.identity.workspaceId,
        binding.record.identity.appId,
        binding.record.identity.slackUserId,
        binding.slot,
        binding.accessGeneration,
        binding.membershipFence,
      ]),
    )
    .digest('hex');

export const backfillDays = z.int().min(30);
export class SlackBackfill {
  initialDiscovery?: (tx: DatabaseTransaction, record: SourceRecord) => void;
  constructor(
    readonly session: SlackSession,
    readonly jobs: Jobs,
    readonly records: CommonRecords,
    readonly depth: (db: ReadDatabase) => number,
    private readonly speed = 1,
    private readonly directory?: SlackDirectory,
    private readonly admission?: HistoryPageAdmission,
  ) {
    registerPacing(jobs, speed);
    jobs.defineJobType({
      type: pageType,
      payload,
      priorityClass: 'normal',
      retry: {
        ...retry,
        baseDelayMs: Math.max(1, Math.ceil(retry.baseDelayMs / speed)),
      },
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx, job) => this.#readPage(ctx, job),
    });
    jobs.defineJobType({
      type: sweepType,
      payload: z.strictObject({ id: z.uuid() }),
      priorityClass: 'normal',
      retry,
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx, { id }) => {
        ctx.commitIfCurrent(
          {
            accessIntact: () => true,
            notSuperseded: () => true,
            inputsUnchanged: () => true,
          },
          (tx) => {
            const record = readSlackSource(tx.db);
            if (record?.id !== id) return;
            const run = openRun(tx.db, id);
            if (run?.admission === 'cancelled') {
              if (this.#discard(tx, run)) return continueWith({ id });
            } else this.reconcile(tx, record);
          },
        );
      },
    });
    this.records.onProjectionChange((tx, change) => {
      if (
        change.kind === 'source-gate' &&
        !change.held &&
        slackAccessOpen(tx.db, change.sourceId, this.session.now())
      ) {
        tx.db
          .update(slackHistoryRuns)
          .set({ accessBlocked: false })
          .where(
            and(
              eq(slackHistoryRuns.sourceId, change.sourceId),
              eq(slackHistoryRuns.accessBlocked, true),
            ),
          )
          .run();
        this.jobs.unblock(tx, historyAccess(change.sourceId));
      }
    });
    jobs.registerRecovery((tx) => {
      const record = readSlackSource(tx.db);
      if (!record) return;
      const prior = openRun(tx.db, record.id);
      if (prior && this.hasWork(tx.db, prior.id))
        this.session.afterCommit(tx, { code: 'scan-resumed' });
      if (this.session.binding(tx.db)) this.seed(tx, record);
      else if (prior) this.reconcile(tx, record);
    });
  }
  seed(tx: DatabaseTransaction, record: SourceRecord) {
    if (record.status !== 'connected') return;
    if (!openRun(tx.db, record.id)) {
      if (!lockSourceIdentity(tx, record.id))
        throw new Error('Cannot lock Slack identity');
      const depth = backfillDays.parse(this.depth(tx.db));
      const to = this.session.now();
      const from = Math.max(0, to - depth * day);
      const id = randomUUID();
      tx.db
        .insert(slackHistoryRuns)
        .values({
          id,
          sourceId: record.id,
          from,
          to,
          depth,
          phase: 'discovery',
          window: Math.max(from, to - day),
          windowTo: to,
          discoveryComplete: false,
        })
        .run();
      this.#obligation(tx, { runId: id, phase: 'discovery' });
      this.#obligation(tx, { runId: id, phase: 'directory' });
      this.session.afterCommit(tx, { code: 'scan-started' });
    }
    this.jobs.unblock(tx, repair);
    this.reconcile(tx, record);
  }
  enrichBots(
    tx: DatabaseTransaction,
    record: SourceRecord,
    bots: ReadonlySet<string>,
  ) {
    const run = openRun(tx.db, record.id);
    if (!run || run.admission === 'cancelled' || !bots.size) return;
    let added = false;
    for (const root of bots)
      added =
        this.#obligation(tx, { runId: run.id, phase: 'bot', root }) || added;
    if (added) this.#scheduleSweep(tx, record.id);
  }
  /** Coverage control is private to the connector. The revision fences an
   * observation already in flight, including a pause/resume before it returns. */
  setAdmission(
    tx: DatabaseTransaction,
    sourceId: string,
    admission: Run['admission'],
  ): boolean {
    const record = readSlackSource(tx.db);
    if (record?.id !== sourceId || record.status !== 'connected') return false;
    const run = openRun(tx.db, sourceId);
    if (
      !run ||
      run.phase === 'done' ||
      run.admission === 'cancelled' ||
      run.admission === admission
    )
      return false;
    tx.db
      .update(slackHistoryRuns)
      .set({ admission, admissionRevision: run.admissionRevision + 1 })
      .where(eq(slackHistoryRuns.id, run.id))
      .run();
    if (admission === 'active') {
      this.reconcile(tx, record);
      return true;
    }
    this.#removeStaged(tx, run.id);
    // The pump has at most `batch` admitted page descriptors. Clear their
    // exact job leases now; pause retains the saved cursor for a later resume.
    for (const page of tx.db
      .select()
      .from(slackHistoryPages)
      .where(and(forRun(run), pending, isNotNull(slackHistoryPages.jobId)))
      .limit(batch)
      .all()) {
      this.jobs.retireHandler(tx, { type: pageType }, page.jobId!, {
        abortRunning: true,
      });
      this.#setPage(tx, page, { jobId: null, generation: page.generation + 1 });
    }
    this.records.historyAdmissionStopped(tx, sourceId);
    if (admission === 'cancelled') {
      const health = readHealth(tx.db, sourceId)!;
      writeSourceHealth(
        tx,
        sourceId,
        {
          ...health,
          history: {
            status: 'limited',
            limits: [
              {
                changeKind: 'Slack history',
                description: 'The remaining history import was cancelled.',
              },
            ],
          },
        },
        this.session.now(),
      );
      this.#scheduleSweep(tx, sourceId, this.session.now());
    }
    return true;
  }

  #removeStaged(tx: DatabaseTransaction, runId: string, pageId?: string) {
    const removed = tx.db
      .delete(stagedPages)
      .where(
        and(
          eq(stagedPages.runId, runId),
          pageId === undefined ? undefined : eq(stagedPages.pageId, pageId),
        ),
      )
      .run();
    if (removed.changes) this.jobs.unblock(tx, stagedSlot(runId));
  }

  #discard(tx: DatabaseTransaction, run: Run) {
    this.#removeStaged(tx, run.id);
    const pages = tx.db
      .select({ id: slackHistoryPages.id, jobId: slackHistoryPages.jobId })
      .from(slackHistoryPages)
      .where(and(forRun(run), pending))
      .limit(32)
      .all();
    for (const page of pages) {
      if (page.jobId !== null)
        this.jobs.retireHandler(tx, { type: pageType }, page.jobId, {
          abortRunning: true,
        });
      tx.db
        .update(slackHistoryPages)
        .set({ jobId: null, state: 'cancelled' })
        .where(eq(slackHistoryPages.id, page.id))
        .run();
    }
    return pages.length === 32;
  }
  #obligation(
    tx: DatabaseTransaction,
    values: Omit<typeof slackHistoryPages.$inferInsert, 'id' | 'createdAt'>,
  ) {
    return (
      tx.db
        .insert(slackHistoryPages)
        .values({ id: randomUUID(), createdAt: this.session.now(), ...values })
        .onConflictDoNothing({
          target: [
            slackHistoryPages.runId,
            slackHistoryPages.phase,
            slackHistoryPages.place,
            slackHistoryPages.window,
            slackHistoryPages.root,
          ],
        })
        .run().changes === 1
    );
  }
  #setPage(
    tx: DatabaseTransaction,
    page: Page,
    set: Partial<typeof slackHistoryPages.$inferInsert>,
  ) {
    tx.db
      .update(slackHistoryPages)
      .set(set)
      .where(eq(slackHistoryPages.id, page.id))
      .run();
  }
  #enqueue(tx: DatabaseTransaction, page: Page) {
    const jobId = this.jobs.enqueue(tx, {
      type: pageType,
      key: `${pageType}:${page.id}`,
      payload: { id: page.id, generation: page.generation },
    });
    this.#setPage(tx, page, { jobId });
  }
  #request(run: Run, page: Page, record: SourceRecord): SlackReadRequest {
    switch (page.phase) {
      case 'discovery':
        return {
          method: 'users.conversations',
          user: record.identity.slackUserId,
          cursor: page.cursor,
        };
      case 'directory':
        return { method: 'users.list', cursor: page.cursor };
      case 'bot':
        return { method: 'bots.info', bot: page.root };
      case 'history':
        return {
          method: 'conversations.history',
          channel: page.place,
          oldest: slackTime(page.window),
          latest: slackTime(run.windowTo),
          cursor: page.cursor,
        };
      case 'thread':
        return {
          method: 'conversations.replies',
          channel: page.place,
          ts: page.root,
          cursor: page.cursor,
        };
    }
  }
  async #readPage(ctx: JobContext, job: PageJob) {
    const current = (db: ReadDatabase) => {
      const page = pageById(db, job.id);
      return page?.state === 'pending' &&
        page.generation === job.generation &&
        page.jobId === ctx.job.id
        ? page
        : undefined;
    };
    const loaded = ctx.read((db) => {
      const page = current(db);
      if (!page) return null;
      return {
        page,
        run: runById(db, page.runId)!,
        binding: this.session.binding(db),
      };
    });
    if (!loaded) {
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) => !current(db),
          inputsUnchanged: () => true,
        },
        () => {},
      );
      return;
    }
    if (!loaded.binding) return blocked(repair);
    const { page, run, binding } = loaded;
    if (run.admission !== 'active') return;
    if (run.sourceId !== binding.record.id) return blocked(repair);
    const parkAccess = () => {
      if (isCoverage(page))
        this.session.database.transaction((tx) => {
          if (
            !this.jobs.ownsAttempt(tx, ctx.job) ||
            !checkpoint(tx.db) ||
            this.session.binding(tx.db)?.record.id !== run.sourceId ||
            slackAccessOpen(tx.db, run.sourceId, this.session.now())
          )
            return;
          const marked = tx.db
            .update(slackHistoryRuns)
            .set({ accessBlocked: true })
            .where(
              and(
                eq(slackHistoryRuns.id, run.id),
                eq(slackHistoryRuns.accessBlocked, false),
                sql`${slackHistoryRuns.phase} <> 'done'`,
              ),
            )
            .run();
          if (marked.changes)
            this.records.historyAccessBlocked(tx, run.sourceId);
        });
      return blocked(historyAccess(run.sourceId));
    };
    const checkpoint = (db: ReadDatabase) => {
      if (current(db)?.cursor !== page.cursor) return false;
      const latest = runById(db, run.id);
      return (
        latest?.admission === 'active' &&
        latest.admissionRevision === run.admissionRevision
      );
    };
    if (
      !ctx.read((db) => slackAccessOpen(db, run.sourceId, this.session.now()))
    )
      return parkAccess();
    const place = { sourceId: run.sourceId, identifier: page.place };
    const viewer = binding.record.identity.slackUserId;
    const admitted = page.place
      ? ctx.read((db) => placeAccessEvidence(db, place, viewer)?.epoch)
      : undefined;
    const access = (db: ReadDatabase) =>
      !page.place ||
      (canReadPlace(db, place, viewer) &&
        placeAccessEvidence(db, place, viewer)?.epoch === admitted);
    const guards = {
      accessIntact: (db: ReadDatabase) =>
        this.session.contentCurrent(db, binding),
      notSuperseded: checkpoint,
      inputsUnchanged: () => true,
    };
    const advance = (tx: DatabaseTransaction) => {
      this.#pump(tx, runById(tx.db, run.id)!, binding.record);
    };
    if (!ctx.read(access)) {
      ctx.commitIfCurrent(guards, (tx) => {
        this.#removeStaged(tx, run.id, page.id);
        this.#limit(tx, run, page, 'source-restriction');
        advance(tx);
      });
      return;
    }
    const identity = {
      sourceId: run.sourceId,
      viewer,
      pageId: page.id,
      checkpoint: page.generation,
    };
    const stage =
      this.admission && messagePage(page)
        ? ctx.read((db) => stagedPage(db, run.id))
        : undefined;
    if (stage) {
      // An older installation may have had multiple coverage leases queued
      // before this run adopted single-page staging. They cannot displace
      // the payload owned by the first page.
      if (stage.pageId !== page.id) return blocked(stagedSlot(run.id));
      const fresh = (db: ReadDatabase) =>
        stage.pageId === page.id &&
        stage.generation === page.generation &&
        stage.cursor === page.cursor &&
        stage.admissionRevision === run.admissionRevision &&
        stage.binding === stagedBinding(binding) &&
        stage.accessEpoch === (admitted ?? null) &&
        stagedPage(db, run.id)?.observation === stage.observation;
      if (!ctx.read(fresh)) {
        ctx.commitIfCurrent(guards, (tx) => {
          this.#removeStaged(tx, run.id, page.id);
          this.#enqueue(tx, page);
        });
        return;
      }
      const waiting = ctx.read((db) => this.admission?.waiting(db, identity));
      if (waiting) return blocked(waiting);
      const response = stage.response as SlackPage;
      if (response.method !== this.#request(run, page, binding.record).method)
        throw new Error('Mismatched staged Slack history method');
      ctx.commitIfCurrent(
        {
          ...guards,
          accessIntact: (db) => guards.accessIntact(db) && access(db),
          notSuperseded: (db) =>
            checkpoint(db) &&
            fresh(db) &&
            !this.admission?.waiting(db, identity),
        },
        (tx) => {
          const previous = this.admission!.accepting(tx);
          this.#acceptPage(
            tx,
            run,
            page,
            response,
            {
              sourceId: run.sourceId,
              identity: binding.record.identity,
              sequence: stage.observation,
            },
            stage.fetchedAt,
          );
          this.admission!.accepted(tx, identity, previous);
          this.#removeStaged(tx, run.id, page.id);
          advance(tx);
        },
      );
      return;
    }
    const request = this.#request(run, page, binding.record);
    const before = this.session.now();
    const result = await this.session.read(
      ctx.call,
      binding,
      request,
      (db) =>
        this.session.contentCurrent(db, binding) &&
        checkpoint(db) &&
        access(db),
    );
    if (result.kind === 'blocked') {
      const readiness = ctx.read((db) => ({
        pending: checkpoint(db),
        binding: this.session.binding(db),
        open: slackAccessOpen(db, run.sourceId, this.session.now()),
      }));
      if (readiness.pending) {
        if (readiness.binding?.record.id !== run.sourceId)
          return blocked(repair);
        if (!readiness.open) return parkAccess();
      }
      // The binding, access epoch, or checkpoint changed in flight. Re-capture
      // from the current page once; the old observation cannot publish.
      ctx.commitIfCurrent(
        {
          accessIntact: (db) =>
            this.session.binding(db)?.record.id === run.sourceId,
          notSuperseded: checkpoint,
          inputsUnchanged: () => true,
        },
        (tx) => {
          const latest = current(tx.db);
          if (latest) this.#enqueue(tx, latest);
        },
      );
      return;
    }
    if (result.kind === 'wait')
      return defer(Math.max(result.until, this.session.now() + 100));
    const { outcome, sequence } = result;
    if (
      outcome.kind === 'retry' ||
      (outcome.kind === 'invalid-cursor' && (!page.cursor || page.resets > 0))
    ) {
      this.session.diagnose({
        code: 'page-retry',
        method: request.method,
        durationMs: this.session.now() - before,
      });
      throw new Error('Slack page retry');
    }
    const mapping: MappingContext = {
      sourceId: run.sourceId,
      identity: binding.record.identity,
      sequence,
    };
    if (outcome.kind === 'page' && outcome.page.method !== request.method)
      throw new Error('Slack page method mismatch');
    if (
      outcome.kind === 'page' &&
      this.admission &&
      messagePage(page) &&
      ctx.read((db) => !!stagedPage(db, run.id))
    )
      return blocked(stagedSlot(run.id));
    ctx.commitIfCurrent(
      {
        ...guards,
        accessIntact: (db) => guards.accessIntact(db) && access(db),
      },
      (tx) => {
        if (outcome.kind === 'invalid-cursor') {
          const reset = {
            ...page,
            cursor: '',
            resets: page.resets + 1,
            generation: page.generation + 1,
            jobId: null,
            rootSeen: false,
          };
          this.#setPage(tx, page, reset);
          this.#enqueue(tx, reset);
          this.session.afterCommit(tx, {
            code: 'cursor-reset',
            method: request.method,
          });
        } else if (outcome.kind === 'restricted') {
          if (page.place && outcome.placeUnavailable)
            this.records.access(
              tx,
              {
                place,
                viewer,
                visible: false,
                sourceVersion: { kind: 'snapshot', sequence },
              },
              this.session.now(),
            );
          this.#limit(tx, run, page, 'source-restriction');
        } else if (outcome.kind === 'page') {
          if (this.admission && messagePage(page)) {
            tx.db
              .insert(stagedPages)
              .values({
                runId: run.id,
                pageId: page.id,
                generation: page.generation,
                cursor: page.cursor,
                admissionRevision: run.admissionRevision,
                binding: stagedBinding(binding),
                accessEpoch: admitted ?? null,
                observation: sequence,
                response: outcome.page,
                fetchedAt: before,
              })
              .run();
            this.#enqueue(tx, page);
            return;
          }
          this.#acceptPage(tx, run, page, outcome.page, mapping, before);
        }
        advance(tx);
      },
    );
  }
  #acceptPage(
    tx: DatabaseTransaction,
    run: Run,
    page: Page,
    response: SlackPage,
    mapping: MappingContext,
    before: number,
  ) {
    if (isCoverage(page))
      tx.db
        .update(slackHistoryRuns)
        .set({ accessBlocked: false })
        .where(
          and(
            eq(slackHistoryRuns.id, run.id),
            eq(slackHistoryRuns.accessBlocked, true),
          ),
        )
        .run();
    this.#commitPage(tx, run, page, response, mapping);
    this.session.afterCommit(tx, {
      code: 'page-committed',
      method: response.method,
      rows: 'rows' in response ? response.rows.length : 1,
      durationMs: this.session.now() - before,
    });
  }
  #commitPage(
    tx: DatabaseTransaction,
    run: Run,
    page: Page,
    response: SlackPage,
    ctx: MappingContext,
  ) {
    const now = this.session.now();
    const viewer = ctx.identity.slackUserId;
    let rootSeen = page.rootSeen;
    const cursor = 'cursor' in response ? response.cursor : '';
    const limited = page.limited || ('limited' in response && response.limited);
    if (cursor) {
      const digest = createHash('sha256').update(cursor).digest('hex');
      const wrote = tx.db
        .insert(slackCursorHistory)
        .values({ pageId: page.id, generation: page.resets, digest })
        .onConflictDoNothing()
        .run();
      if (wrote.changes !== 1) throw new Error('Cyclic Slack cursor');
    }
    switch (response.method) {
      case 'users.conversations':
        for (const raw of response.rows) {
          const mapped = mapPlace(ctx, raw);
          if (!mapped) continue;
          const order = placeOrder(tx.db, run.sourceId, mapped.identifier);
          if (
            order?.deleted ||
            order?.denied ||
            order?.initialExcluded ||
            (order && order.sequence > ctx.sequence)
          )
            continue;
          const place = {
            sourceId: run.sourceId,
            identifier: mapped.identifier,
          };
          this.records.access(
            tx,
            {
              place,
              viewer,
              visible: true,
              sourceVersion: mapped.sourceVersion,
            },
            now,
          );
          this.records.place(tx, mapped, now, viewer);
          this.records.evidence(tx, membership(ctx, place));
          tx.db
            .insert(slackHistoryPlaces)
            .values({ runId: run.id, place: place.identifier, oldest: run.to })
            .onConflictDoNothing()
            .run();
        }
        break;
      case 'search.messages':
        throw new Error('Unexpected search page in initial history');
      case 'users.list':
        for (const raw of response.rows) {
          const { account, evidence } = mapMember(ctx, raw);
          this.records.account(tx, account, now);
          if (evidence) this.records.evidence(tx, evidence);
          this.directory?.observeMember(tx, raw, ctx.sequence);
        }
        break;
      case 'bots.info':
        this.records.account(tx, mapBot(ctx, response.row), now);
        break;
      case 'team.profile.get':
      case 'users.profile.get':
        throw new Error('Unexpected directory response in history');
      default:
        this.records.markHistoryPage(tx);
        for (const raw of response.rows) {
          const mapped = mapMessage(ctx, page.place, raw);
          if (
            page.phase === 'history' &&
            (compareTime(mapped.timestamp, slackTime(page.window)) < 0 ||
              compareTime(mapped.timestamp, slackTime(run.windowTo)) >= 0)
          )
            continue;
          if (
            page.phase === 'thread' &&
            mapped.kind === 'message' &&
            mapped.timestamp === page.root
          )
            rootSeen = true;
          if (mapped.kind === 'activity') {
            this.records.activity(tx, mapped.activity, now, viewer);
            continue;
          }
          if (
            page.phase === 'thread' &&
            mapped.timestamp !== page.root &&
            mapped.thread !== page.root
          )
            throw new Error('Unexpected Slack thread message');
          this.records.message(tx, mapped.message, now, viewer);
          if (mapped.bot)
            this.#obligation(tx, {
              runId: run.id,
              phase: 'bot',
              root: mapped.bot,
            });
          if (page.phase === 'history' && mapped.thread)
            this.#obligation(tx, {
              runId: run.id,
              phase: 'thread',
              place: page.place,
              root: mapped.thread,
              ownerWindow: run.window,
            });
        }
    }
    if (cursor) {
      const next = {
        ...page,
        cursor,
        generation: page.generation + 1,
        jobId: null,
        rootSeen,
        limited,
      };
      this.#setPage(tx, page, next);
      this.#enqueue(tx, next);
    } else if (limited || (page.phase === 'thread' && !rootSeen)) {
      this.#limit(tx, run, page, 'source-restriction');
    } else {
      this.#setPage(tx, page, { state: 'covered', rootSeen, limited });
      if (page.phase === 'discovery')
        tx.db
          .update(slackHistoryRuns)
          .set({ discoveryComplete: true })
          .where(eq(slackHistoryRuns.id, run.id))
          .run();
    }
  }
  #limit(
    tx: DatabaseTransaction,
    run: Run,
    page: Page,
    reason: Limit['reason'],
  ) {
    if (isCoverage(page)) {
      // A thread gap is keyed by its root. Bound its potential overlap by
      // the root time when possible; an older root can have replies anywhere
      // in the requested interval.
      const rootTime = page.phase === 'thread' ? epoch(page.root) : run.from;
      tx.db
        .insert(slackHistoryLimits)
        .values({
          pageId: page.id,
          runId: run.id,
          place: page.place || null,
          root: page.root || null,
          from:
            page.phase === 'history'
              ? page.window
              : rootTime < run.to
                ? Math.max(run.from, rootTime)
                : run.from,
          to: page.phase === 'history' ? run.windowTo : run.to,
          reason,
        })
        .onConflictDoNothing()
        .run();
    }
    this.#setPage(tx, page, { state: 'limited' });
    this.session.afterCommit(tx, {
      code:
        reason === 'import-failed'
          ? 'obligation-exhausted'
          : isCoverage(page)
            ? 'source-restriction'
            : 'enrichment-unavailable',
    });
  }
  #phases(run: Run) {
    if (run.phase === 'discovery')
      return eq(slackHistoryPages.phase, 'discovery');
    if (run.phase === 'threads')
      return and(
        eq(slackHistoryPages.phase, 'thread'),
        eq(slackHistoryPages.ownerWindow, run.window),
      );
    return and(
      eq(slackHistoryPages.phase, 'history'),
      eq(slackHistoryPages.window, run.window),
    );
  }
  #pump(tx: DatabaseTransaction, run: Run, record: SourceRecord) {
    const coverageWasComplete = run.phase === 'done';
    // Bulk-create only the place/window descriptors. Admission keeps active jobs bounded.
    for (let steps = 0; steps < 4 && run.phase !== 'done'; steps++) {
      if (run.phase === 'history') {
        tx.db
          .run(sql`INSERT INTO slack_history_page (id,run_id,phase,place_id,window_ms,created_at_ms)
          SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
            ${run.id},'history',place_id,${run.window},${this.session.now()}
          FROM slack_history_place WHERE run_id=${run.id}
          ON CONFLICT (run_id,phase,place_id,window_ms,thread_root) DO NOTHING`);
      }
      const outstanding = tx.db
        .select({ id: slackHistoryPages.id })
        .from(slackHistoryPages)
        .where(and(forRun(run), pending, this.#phases(run)))
        .get();
      if (outstanding) break;
      if (run.phase === 'discovery')
        run = {
          ...run,
          phase: run.window === run.windowTo ? 'done' : 'history',
        };
      else if (run.phase === 'history') run = { ...run, phase: 'threads' };
      else {
        tx.db.run(sql`UPDATE slack_history_place SET
          oldest_ms = CASE WHEN NOT EXISTS (
            SELECT 1 FROM slack_history_page p WHERE p.run_id = ${run.id} AND p.place_id = slack_history_place.place_id
              AND p.state='limited' AND p.phase='history' AND p.window_ms=${run.window}
          ) THEN ${run.window} ELSE oldest_ms END,
          contiguous = NOT EXISTS (
            SELECT 1 FROM slack_history_page p WHERE p.run_id = ${run.id} AND p.place_id = slack_history_place.place_id
              AND p.state='limited' AND p.phase='history' AND p.window_ms=${run.window}
          )
          WHERE run_id=${run.id} AND contiguous=1`);
        run =
          run.window === run.from
            ? { ...run, phase: 'done' }
            : {
                ...run,
                phase: 'history',
                windowTo: run.window,
                window: Math.max(run.from, run.window - day),
              };
      }
      if (
        run.phase === 'history' &&
        !tx.db
          .select()
          .from(slackHistoryPlaces)
          .where(eq(slackHistoryPlaces.runId, run.id))
          .get()
      )
        run = { ...run, phase: 'done' };
      tx.db
        .update(slackHistoryRuns)
        .set(run)
        .where(eq(slackHistoryRuns.id, run.id))
        .run();
    }
    if (run.phase === 'done') {
      tx.db
        .update(slackHistoryPlaces)
        .set({
          state: sql`CASE WHEN ${slackHistoryPlaces.oldest}=${run.from} AND ${slackHistoryPlaces.contiguous}=1 THEN 'covered' ELSE 'limited' END`,
        })
        .where(
          and(
            eq(slackHistoryPlaces.runId, run.id),
            eq(slackHistoryPlaces.state, 'pending'),
          ),
        )
        .run();
    }
    const eligible = or(
      run.phase === 'done' ? undefined : this.#phases(run),
      eq(slackHistoryPages.phase, 'directory'),
      eq(slackHistoryPages.phase, 'bot'),
    );
    const active = tx.db
      .select({
        count: sql<number>`count(*)`,
        messages: sql<number>`count(CASE WHEN ${slackHistoryPages.phase} IN ('history','thread') THEN 1 END)`,
      })
      .from(slackHistoryPages)
      .where(and(forRun(run), pending, isNotNull(slackHistoryPages.jobId)))
      .get()!;
    let remaining = batch - active.count;
    const ready = and(
      forRun(run),
      pending,
      isNull(slackHistoryPages.jobId),
      eligible,
    );
    const messagePhase = sql`${slackHistoryPages.phase} IN ('history','thread')`;
    if (remaining > 0 && this.admission && !active.messages) {
      const next = tx.db
        .select()
        .from(slackHistoryPages)
        .where(and(ready, messagePhase))
        .limit(1)
        .get();
      if (next) {
        this.#enqueue(tx, next);
        remaining--;
      }
    }
    if (remaining > 0) {
      const rows = tx.db
        .select()
        .from(slackHistoryPages)
        .where(
          and(ready, this.admission ? sql`NOT (${messagePhase})` : undefined),
        )
        .limit(remaining)
        .all();
      for (const page of rows) this.#enqueue(tx, page);
    }
    this.#health(tx, run, record);
    if (!coverageWasComplete && run.phase === 'done')
      this.records.historyFinished(tx);
  }
  reconcile(tx: DatabaseTransaction, record: SourceRecord) {
    const run = openRun(tx.db, record.id);
    if (!run) return;
    if (run.admission === 'cancelled') {
      if (this.hasWork(tx.db, run.id))
        this.#scheduleSweep(tx, record.id, this.session.now());
      return;
    }
    if (run.admission === 'paused') return;
    const rows = tx.db
      .select()
      .from(slackHistoryPages)
      .where(and(forRun(run), pending, isNotNull(slackHistoryPages.jobId)))
      .limit(batch)
      .all();
    for (const page of rows) {
      const status = this.jobs.status(tx.db, page.jobId!);
      if (status === 'dead' || status === 'done' || status === undefined) {
        this.#removeStaged(tx, run.id, page.id);
        if (status === 'dead') this.#limit(tx, run, page, 'import-failed');
        else
          this.#setPage(tx, page, {
            jobId: null,
            generation: page.generation + 1,
          });
      }
    }
    this.#pump(tx, run, record);
    if (this.hasWork(tx.db, run.id)) {
      const at = this.session.now();
      const work = tx.db
        .select({
          pending: sql<number>`count(*)`,
          oldest: sql<number | null>`min(${slackHistoryPages.createdAt})`,
        })
        .from(slackHistoryPages)
        .where(and(forRun(run), pending))
        .get()!;
      this.session.afterCommit(tx, {
        code: 'scan-pending',
        pending: work.pending,
        oldestPendingMs: at - (work.oldest ?? at),
      });
      this.#scheduleSweep(tx, record.id);
    }
  }
  #scheduleSweep(
    tx: DatabaseTransaction,
    id: string,
    due = this.session.now() + Math.max(25, Math.ceil(60_000 / this.speed)),
  ) {
    this.jobs.enqueueAt(
      tx,
      { type: sweepType, key: `${sweepType}:${id}`, payload: { id } },
      due,
    );
  }
  hasWork(db: ReadDatabase, runId: string) {
    return (
      !!db
        .select({ id: slackHistoryPages.id })
        .from(slackHistoryPages)
        .where(and(eq(slackHistoryPages.runId, runId), pending))
        .get() ||
      (() => {
        const run = runById(db, runId);
        return !!run && run.phase !== 'done' && run.admission === 'active';
      })()
    );
  }
  #health(tx: DatabaseTransaction, run: Run, record: SourceRecord) {
    const at = this.session.now();
    const health = readHealth(tx.db, record.id)!;
    let history: SourceHealth['history'];
    if (run.phase === 'done') {
      const limits = limitsFor(tx.db, run, run.from, run.to);
      history = limits.length
        ? { status: 'limited', limits }
        : { status: 'complete', period: { from: run.from, to: run.to } };
    } else {
      const all = tx.db
        .select({
          total: sql<number>`count(*)`,
          completed: sql<number>`coalesce(sum(${slackHistoryPlaces.oldest}=${run.from}),0)`,
          oldest: sql<number | null>`max(${slackHistoryPlaces.oldest})`,
        })
        .from(slackHistoryPlaces)
        .where(eq(slackHistoryPlaces.runId, run.id))
        .get()!;
      history = {
        status: 'loading',
        unit: 'places',
        completed: all.completed,
        ...(run.discoveryComplete ? { total: all.total } : {}),
        oldestCoveredAt:
          run.discoveryComplete && all.oldest !== null && all.oldest < run.to
            ? all.oldest
            : null,
      };
    }
    const initial =
      this.initialDiscovery &&
      tx.db
        .select()
        .from(slackCatchUpRuns)
        .where(
          and(
            eq(slackCatchUpRuns.sourceId, record.id),
            eq(slackCatchUpRuns.kind, 'initial-thread-discovery'),
          ),
        )
        .get();
    if (!initial) {
      writeSourceHealth(tx, record.id, { ...health, history }, at);
      if (run.phase === 'done')
        this.initialDiscovery?.(tx, readSlackSource(tx.db)!);
    }
    refreshDelay(tx, record, at);
  }
}

export function historyLimits(
  db: ReadDatabase,
  sourceId: string,
  from: number,
  to: number,
  place: string,
  threads: ReadonlySet<string>,
) {
  const run = openRun(db, sourceId);
  return run ? limitsFor(db, run, from, to, { place, threads }) : [];
}
function limitDescription(reason: Limit['reason']): string {
  return reason === 'source-restriction'
    ? 'Slack does not provide this history.'
    : 'Accomplice could not finish reading this history after retrying.';
}
export function threadCoverageLimit(reason: Limit['reason']): CoverageLimit {
  return {
    changeKind: 'Slack thread replies',
    description: limitDescription(reason),
  };
}
function limitsFor(
  db: ReadDatabase,
  run: Run,
  from: number,
  to: number,
  scope?: { place: string; threads: ReadonlySet<string> },
): CoverageLimit[] {
  const rows = db
    .select()
    .from(slackHistoryLimits)
    .where(
      and(
        eq(slackHistoryLimits.runId, run.id),
        sql`${slackHistoryLimits.from} < ${to} AND ${slackHistoryLimits.to} > ${from}`,
        scope === undefined
          ? undefined
          : or(
              eq(slackHistoryLimits.place, scope.place),
              isNull(slackHistoryLimits.place),
            ),
      ),
    )
    .orderBy(slackHistoryLimits.reason, slackHistoryLimits.from)
    .all();
  const ranges: {
    period: { from: number; to: number };
    description: string;
  }[] = [];
  const threadGaps = new Set<Limit['reason']>();
  for (const limit of rows) {
    if (limit.root !== null) {
      if (!scope || scope.threads.has(limit.root)) threadGaps.add(limit.reason);
      continue;
    }
    const description = limitDescription(limit.reason);
    const lower = Math.max(from, limit.from);
    const upper = Math.min(to, limit.to);
    const last = ranges.at(-1);
    if (last?.description === description && lower <= last.period.to)
      last.period.to = Math.max(last.period.to, upper);
    else ranges.push({ period: { from: lower, to: upper }, description });
  }
  return [...ranges, ...Array.from(threadGaps, threadCoverageLimit)];
}
