/// <reference lib="es2024.promise" />
import {
  browseCoverage,
  currentConversationBinding,
  currentConversationHistoryImport,
  currentConversationPublication,
  UnprovedBrowseProjection,
} from '@accomplice/conversations';
import type { FastifyReply } from 'fastify';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { routes } from '@accomplice/contract';
import { viewIds, type ViewHandoff } from '@accomplice/views';
import {
  monotonicMilliseconds,
  slackAccessAt,
  slackAccessOpen,
  slackLiveState,
} from '@accomplice/sources';
import { eq } from 'drizzle-orm';
import { BrowseProofPending } from '../browse-proof-basis.js';
import {
  readLogHead,
  readViewReadFence,
  type CommittedReader,
  type ReadDatabase,
  type Synchronous,
} from '@accomplice/store';
import { encodeMarker, type Checkpoint } from './marker.js';
import { PublicationPermit, PublicationUnavailable } from './permit.js';
import {
  LiveProviders,
  UnsafeProjection,
  ViewCatchingUp,
  type LiveProvider,
  type PrepareViewRead,
  type RestViewRead,
} from './providers.js';
import type { PreviewEmojiInput } from '@accomplice/contract';
import { RestBody } from './rest-body.js';
import {
  encodeEvent,
  rejection,
  renderBatch,
  WorkBudgetExceeded,
} from './replay.js';
export { ViewCatchingUp } from './providers.js';

interface Log {
  warn(value: object, message: string): void;
  debug(value: object, message: string): void;
}
const heartbeatMs = 15_000;
const maxWorkMs = 25;

function readerCpuMs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
function budget(start: number, now: () => number) {
  return () => {
    if (now() - start >= maxWorkMs) throw new WorkBudgetExceeded();
  };
}
function checkAdmission(reply: FastifyReply): boolean {
  const raw = reply.raw;
  return !raw.destroyed && !raw.writableEnded && !raw.socket?.destroyed;
}
function sendHeaders(
  reply: FastifyReply,
  contentType: string,
  status = 200,
): void {
  if (!reply.sent) reply.hijack();
  reply.raw.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
  });
}

const turnTargetMs = 12;
const fullSnapshotTargetMs = 16;
const previewOptionalMs = 1200;
const maxPreparing = 16;
const restWaitMs = 1300;
const viewRequestMs = 2000;
class ViewReadInvalidated extends Error {}
/** Views were not settled. The detail is logged and holds no content. */
class ReadinessRefused extends UnsafeProjection {
  constructor(readonly detail: object) {
    super();
  }
}
class ViewRequestTimeout extends Error {}
class RestWaitExpired extends Error {}
type WaitState = {
  databaseId: string;
  importing: boolean;
  handoff: ViewHandoff | undefined;
};
class RestWaitPending extends Error {
  constructor(readonly state: WaitState) {
    super();
  }
}
type WaitProbe =
  | { databaseId: string; access: false }
  | (WaitState & { access: true; settled: boolean; built: boolean });
type RestWaiter = {
  provider: LiveProvider;
  state: WaitState;
  observe(probe: WaitProbe): void;
  fail(error: unknown): void;
};
function browseGateOpen(db: ReadDatabase) {
  const binding = currentConversationBinding(db);
  return !binding || slackAccessOpen(db, binding.sourceId);
}

function readBrowseFence(db: ReadDatabase) {
  const publication = currentConversationPublication(db);
  const coverage = browseCoverage(db);
  return {
    ...readViewReadFence(db),
    publication,
    // Appending a covered suffix cannot replace routed entries at a pinned P.
    // A LOG head change is fenced independently; loss of coverage is not safe.
    covered:
      publication === undefined ||
      (coverage !== undefined && coverage.through >= publication),
    importing: currentConversationHistoryImport(db),
  };
}

type Fence = ReturnType<typeof readBrowseFence>;
export type RestReadTrace =
  | { kind: 'waiting'; path: string }
  | {
      kind: 'admitted';
      path: string;
      firstHead: number;
      head: number;
      waitedMs?: number;
    };

export interface RestReadFixture {
  /** Drives only bounded REST elapsed time and both expiry timers. */
  clock?: {
    now(): number;
    schedule(expire: () => void, delayMs: number): () => void;
  };
  trace(event: RestReadTrace, reply: FastifyReply): void;
  afterPrepare?(
    reply: FastifyReply,
    signal: AbortSignal,
  ): Promise<void> | undefined;
}

function scheduleRestExpiry(expire: () => void, delayMs: number) {
  const timer = setTimeout(expire, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

const sameFence = (left: Fence, right: Fence) =>
  left.databaseId === right.databaseId &&
  left.head === right.head &&
  left.revision === right.revision &&
  left.publication === right.publication &&
  left.covered === right.covered &&
  left.importing === right.importing;

export function advance<T>(
  steps: Generator<void, T>,
  elapsed: () => number,
  target = turnTargetMs,
) {
  let workMs = elapsed();
  if (workMs >= maxWorkMs) throw new WorkBudgetExceeded();
  while (workMs < target) {
    const step = steps.next();
    workMs = elapsed();
    if (workMs >= maxWorkMs) throw new WorkBudgetExceeded();
    if (step.done) return step;
  }
  return { done: false } as const;
}

export class LiveTransport {
  readonly #listeners = new Set<() => void>();
  readonly #streams = new Set<() => void>();
  readonly #preparing = new Set<AbortController>();
  readonly #restWaiters = new Set<RestWaiter>();
  #restProbeScheduled = false;
  readonly #restExpiries = new Map<LiveProvider, object[]>();
  #closed = false;
  #proofFlight: Promise<void> | undefined;
  #proofWork: 'placement' | 'directory' = 'placement';

  #continueBrowse(work: 'placement' | 'directory') {
    if (!this.#proofFlight || work === 'directory') this.#proofWork = work;
    if (this.#proofFlight) return this.#proofFlight;
    const deadline = this.elapsedNow() + viewRequestMs;
    const signal = AbortSignal.timeout(viewRequestMs);
    const defer = () => {
      throw new BrowseProofPending(this.#proofWork);
    };
    const run = async () => {
      try {
        while (
          !this.#closed &&
          !signal.aborted &&
          this.elapsedNow() < deadline
        ) {
          await yieldTurn();
          if (this.#closed || signal.aborted || this.elapsedNow() >= deadline)
            break;
          try {
            const done = await this.permit.run(
              () => {
                const start = this.workNow();
                const check = budget(start, this.workNow);
                return this.reader.readCommitted((db) => {
                  if (!browseGateOpen(db)) return true;
                  const bounded = () => {
                    check();
                    if (this.workNow() - start >= turnTargetMs) defer();
                  };
                  try {
                    do {
                      if (
                        this.providers.continueProof(
                          db,
                          this.#proofWork,
                          bounded,
                        )
                      ) {
                        check();
                        return true;
                      }
                    } while (this.workNow() - start < turnTargetMs);
                    return false;
                  } catch (error) {
                    if (error instanceof BrowseProofPending) return false;
                    if (
                      error instanceof UnprovedBrowseProjection ||
                      error instanceof UnsafeProjection
                    )
                      return true; // replay the durable fences before the rejection
                    throw error;
                  }
                });
              },
              signal,
              'browse-proof',
            );
            if (done) return;
          } catch (error) {
            if (!(
              error instanceof PublicationUnavailable ||
              error instanceof WorkBudgetExceeded
            ))
              throw error;
            // Neither refusal disproves placement. Yield and try another turn.
          }
        }
      } catch {
        this.log.warn({ code: 'browse_proof_failed' }, 'Browse proof refused');
      }
    };
    this.#proofFlight = run().finally(() => {
      this.#proofFlight = undefined;
    });
    return this.#proofFlight;
  }

  constructor(
    private readonly reader: CommittedReader,
    private readonly permit: PublicationPermit,
    private readonly providers: LiveProviders,
    private readonly replayLimit: number,
    private readonly log: Log,
    private readonly heartbeatInterval = heartbeatMs,
    private readonly workNow: () => number = readerCpuMs,
    private readonly fixture?: RestReadFixture,
    private readonly elapsedNow: () => number = () => performance.now(),
  ) {}

  has(view: string) {
    return this.providers.has(view);
  }

  wake(): void {
    for (const listener of this.#listeners) listener();
    this.#scheduleRestProbe();
  }

  #scheduleRestProbe() {
    if (this.#closed || this.#restProbeScheduled || !this.#restWaiters.size)
      return;
    this.#restProbeScheduled = true;
    setImmediate(() => {
      // Clear before opening the scope so a wake during observation isn't lost.
      this.#restProbeScheduled = false;
      if (this.#closed || !this.#restWaiters.size) return;
      const waiters = [...this.#restWaiters];
      // Built-in views (and their directory) share the conversation provider.
      const provider = waiters[0]!.provider;
      try {
        const check = budget(this.workNow(), this.workNow);
        const probe = this.reader.readCommitted((db): WaitProbe => {
          const access = browseGateOpen(db);
          const { databaseId } = readLogHead(db);
          if (!access) return { databaseId, access };
          const importing = currentConversationHistoryImport(db);
          const settled = provider.ready?.(db) ?? true;
          return {
            databaseId,
            access,
            importing,
            settled,
            built: !settled && (provider.reconciling?.(db) ?? false),
            handoff:
              !settled &&
              !importing &&
              waiters.some(({ state }) => state.handoff)
                ? provider.restHandoff?.(db)
                : undefined,
          };
        });
        check();
        for (const waiter of waiters) waiter.observe(probe);
      } catch (error) {
        for (const waiter of waiters) waiter.fail(error);
      }
    });
  }

  #recordRestExpiry(provider: LiveProvider, detail: object) {
    const batch = this.#restExpiries.get(provider);
    if (batch) {
      batch.push(detail);
      return;
    }
    this.#restExpiries.set(provider, [detail]);
    setImmediate(() => {
      const expiries = this.#restExpiries.get(provider)!;
      this.#restExpiries.delete(provider);
      let lag: ReturnType<NonNullable<LiveProvider['lag']>> | undefined;
      if (!this.#closed && provider.lag) {
        try {
          const check = budget(this.workNow(), this.workNow);
          const observed = this.reader.readCommitted(provider.lag);
          check();
          lag = observed;
        } catch {
          // The refusal does not depend on diagnostics.
        }
      }
      for (const expiry of expiries)
        this.log.warn(
          {
            ...expiry,
            ...(lag && { lagObserved: 'at_or_after_expiry', ...lag }),
          },
          'view read not admitted',
        );
    });
  }

  closeStreams(): void {
    this.#closed = true;
    for (const close of this.#streams) close();
    for (const read of this.#preparing) read.abort();
  }

  async listViews(reply: FastifyReply): Promise<void> {
    const prepare = this.providers.prepareRest();
    if (prepare) return this.#boundedRead(prepare, reply);
    try {
      await this.permit.run(
        () => {
          if (this.#closed) throw new PublicationUnavailable();
          if (!checkAdmission(reply)) return;
          const check = budget(this.workNow(), this.workNow);
          const directory = this.reader.readCommitted((db) =>
            this.providers.directory(db, check),
          );
          if (!directory) throw new PublicationUnavailable();
          const data = JSON.stringify(
            routes.listViews.responses[200].schema.parse(directory),
          );
          check();
          sendHeaders(reply, 'application/json; charset=utf-8');
          reply.raw.end(data);
        },
        undefined,
        'directory',
      );
    } catch (error) {
      if (
        error instanceof UnsafeProjection ||
        error instanceof WorkBudgetExceeded
      )
        throw new PublicationUnavailable();
      throw error;
    }
  }
  async snapshot(viewId: string, reply: FastifyReply): Promise<void> {
    const prepare = this.providers.prepareRest(viewId);
    if (prepare) return this.#boundedRead(prepare, reply, viewId);
    try {
      const requestedAt = performance.now();
      const admission = await this.permit.run(
        () => {
          if (this.#closed) throw new PublicationUnavailable();
          if (!checkAdmission(reply)) return;
          const admittedAt = performance.now();
          const start = this.workNow();
          const check = budget(start, this.workNow);
          const prepared = this.reader.readCommitted((db) => {
            const { databaseId, head } = readLogHead(db);
            const catchingUp =
              viewId === 'local-all' && currentConversationHistoryImport(db);
            if (!this.providers.isReady(db, new Set([viewId]))) {
              if (viewId === 'local-all') throw new ViewCatchingUp();
              throw new UnsafeProjection();
            }
            const scope = this.providers.read(db, check);
            const items = scope.snapshot(viewId).filter(({ itemRef }) => {
              check();
              return scope.visible(itemRef);
            });
            if (catchingUp && !items.length) throw new ViewCatchingUp();
            const groups = scope.groups(viewId);
            const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
              {
                viewId,
                items,
                ...(groups ? { groups } : {}),
                count: items.length,
                marker: encodeMarker(databaseId, head),
                ...(catchingUp && { catchingUp }),
                ...(this.providers.hasDirectory(viewId)
                  ? { directory: scope.directory(viewId) }
                  : {}),
              },
            );
            return {
              data: JSON.stringify(snapshot),
              ...(groups
                ? {
                    groups: groups.length,
                    occurrences: groups.reduce(
                      (sum, group) => sum + group.count,
                      0,
                    ),
                  }
                : {}),
            };
          });
          check();
          sendHeaders(reply, 'application/json; charset=utf-8');
          const { data, ...layout } = prepared;
          reply.raw.end(data);
          return {
            code: 'snapshot_admitted',
            workMs: this.workNow() - start,
            waitMs: admittedAt - requestedAt,
            holdMs: performance.now() - admittedAt,
            ...layout,
          };
        },
        undefined,
        'snapshot',
      );
      if (admission) this.log.debug(admission, 'snapshot publication');
    } catch (error) {
      if (
        error instanceof WorkBudgetExceeded ||
        error instanceof UnsafeProjection
      ) {
        this.log.warn(
          {
            code:
              error instanceof WorkBudgetExceeded
                ? 'snapshot_work_budget_exceeded'
                : 'snapshot_unsafe_projection',
          },
          'snapshot not admitted',
        );
        throw new PublicationUnavailable();
      }
      throw error;
    }
  }

  async preview(viewId: string, itemId: string, reply: FastifyReply) {
    const prepare = this.providers.prepareRest();
    if (!prepare) throw new PublicationUnavailable();
    return this.#boundedRead(prepare, reply, viewId, itemId);
  }

  async previewEmoji(
    viewId: string,
    itemId: string,
    input: PreviewEmojiInput,
    reply: FastifyReply,
  ) {
    const prepare = this.providers.prepareRest();
    if (!prepare) throw new PublicationUnavailable();
    return this.#boundedRead(prepare, reply, viewId, itemId, input);
  }

  async #boundedRead(
    prepare: PrepareViewRead,
    reply: FastifyReply,
    viewId?: string,
    previewId?: string,
    emoji?: PreviewEmojiInput,
  ): Promise<void> {
    if (this.#closed || this.#preparing.size >= maxPreparing)
      throw new PublicationUnavailable();
    if (!checkAdmission(reply)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const raw = reply.raw;
    const cancel = () => controller.abort();
    raw.once('close', cancel);
    this.#preparing.add(controller);
    const checkOpen = () => {
      if (signal.aborted || this.#closed || !checkAdmission(reply))
        throw new PublicationUnavailable();
    };
    const clock = this.fixture?.clock;
    const elapsedNow = clock ? () => clock.now() : this.elapsedNow;
    const started = elapsedNow();
    const optionalExpired = () => elapsedNow() >= started + previewOptionalMs;
    const route = emoji
      ? 'preview_emoji'
      : previewId !== undefined
        ? 'preview'
        : viewId === undefined
          ? 'directory'
          : 'snapshot';
    const provider = this.providers.restProvider(viewId);
    const builtIn =
      provider?.kind === 'conversation' &&
      (viewId === undefined || viewIds.includes(viewId));
    const allSnapshot = previewId === undefined && viewId === 'local-all';
    let wait:
      | (WaitState & {
          started: number;
          cutoff: number;
          beganWithHandoff: boolean;
        })
      | undefined;
    let waitedMs: number | undefined;
    let restart = 0;
    let firstHead: number | undefined;
    const requestDeadline = started + viewRequestMs;
    const requestTimer = clock && new AbortController();
    const cancelRequestExpiry =
      requestTimer &&
      clock?.schedule(() => requestTimer.abort(), viewRequestMs);
    const requestSignal = AbortSignal.any([
      signal,
      requestTimer?.signal ?? AbortSignal.timeout(viewRequestMs),
    ]);
    let waitMs = 0;
    let workMs = 0;
    let totalCpuMs = 0;
    let fenceChecks = 0;
    const fenceAt = (db: ReadDatabase) => {
      fenceChecks++;
      return readBrowseFence(db);
    };
    let turns = 0;
    const measure = () => {
      const start = this.workNow();
      turns++;
      let counted = 0;
      const elapsed = () => this.workNow() - start;
      return {
        elapsed,
        finish: () => {
          const used = elapsed();
          workMs = Math.max(used, workMs);
          totalCpuMs += used - counted;
          counted = used;
          return used;
        },
      };
    };
    const checkRequestDeadline = () => {
      if (
        (requestSignal.aborted && !signal.aborted) ||
        elapsedNow() >= requestDeadline
      )
        throw new ViewRequestTimeout();
    };
    const acquire = async <T>(fn: () => Synchronous<T>) => {
      const queued = elapsedNow();
      checkRequestDeadline();
      try {
        return await this.permit.run<T>(
          () => {
            waitMs += elapsedNow() - queued;
            checkOpen();
            checkRequestDeadline();
            return fn();
          },
          requestSignal,
          route === 'preview_emoji' ? 'emoji' : route,
        );
      } catch (error) {
        checkRequestDeadline();
        throw error;
      }
    };
    const unavailable = () =>
      allSnapshot ? new ViewCatchingUp() : new PublicationUnavailable();
    const ready = (
      db: ReadDatabase,
      current: Fence,
      changed: boolean,
      finish: () => number,
    ) => {
      if (
        ((viewId === undefined || viewIds.includes(viewId)) &&
          !browseGateOpen(db)) ||
        (wait && wait.databaseId !== current.databaseId)
      )
        throw new PublicationUnavailable();
      if (!this.providers.restReady(db, viewId)) {
        if (allSnapshot && current.importing) throw new ViewCatchingUp();
        if (builtIn) {
          if (!current.covered) throw new UnprovedBrowseProjection();
          const proof =
            !wait && !current.importing
              ? provider.restHandoff?.(db)
              : undefined;
          const handoff =
            proof?.state === 'pending' &&
            proof.databaseId === current.databaseId
              ? proof
              : undefined;
          if (handoff || provider.reconciling?.(db)) {
            if (finish() >= maxWorkMs) throw new WorkBudgetExceeded();
            throw new RestWaitPending({
              databaseId: current.databaseId,
              importing: current.importing,
              handoff,
            });
          }
        }
        if (!changed) {
          if (allSnapshot) throw new ViewCatchingUp();
          throw new ReadinessRefused({
            reason: 'views_unsettled',
            importing: current.importing,
            waitedForHandoff: wait?.beganWithHandoff ?? false,
            firstHead,
            ...provider?.lag?.(db),
          });
        }
      }
      if (changed) throw new ViewReadInvalidated();
    };

    const park = async (pending: WaitState) => {
      const now = elapsedNow();
      const state = (wait ??= {
        ...pending,
        started: now,
        cutoff: Math.min(requestDeadline, now + restWaitMs),
        beganWithHandoff: !!pending.handoff,
      });
      state.handoff = pending.handoff;
      state.importing = pending.importing;
      checkOpen();
      if (now >= state.cutoff || requestSignal.aborted)
        throw new RestWaitExpired();
      const result = Promise.withResolvers<void>();
      const cancelWait = () =>
        result.reject(
          signal.aborted ? new PublicationUnavailable() : new RestWaitExpired(),
        );
      const waiter: RestWaiter = {
        provider: provider!,
        state,
        fail: result.reject,
        observe: (probe) => {
          if (signal.aborted) return cancelWait();
          if (probe.databaseId !== state.databaseId || !probe.access)
            return result.reject(new PublicationUnavailable());
          state.importing = probe.importing;
          if (!probe.settled && allSnapshot && probe.importing)
            return result.reject(new ViewCatchingUp());
          if (!probe.settled) {
            const sameHandoff =
              state.handoff &&
              probe.handoff?.state === 'pending' &&
              probe.handoff.databaseId === state.handoff.databaseId &&
              probe.handoff.publication === state.handoff.publication;
            if (!sameHandoff) state.handoff = undefined;
            if (!state.handoff && !probe.built)
              return result.reject(
                allSnapshot
                  ? new ViewCatchingUp()
                  : new ReadinessRefused({
                      reason: 'wait_ineligible',
                      importing: state.importing,
                      waitedForHandoff: state.beganWithHandoff,
                      firstHead,
                    }),
              );
          }
          if (elapsedNow() >= state.cutoff || requestSignal.aborted)
            return cancelWait();
          if (probe.settled) result.resolve();
        },
      };
      const delayMs = Math.ceil(state.cutoff - now);
      const cancelExpiry = clock
        ? clock.schedule(cancelWait, delayMs)
        : scheduleRestExpiry(cancelWait, delayMs);
      this.#restWaiters.add(waiter);
      requestSignal.addEventListener('abort', cancelWait, { once: true });
      try {
        // Register before rechecking, even if settlement won the race between
        // the admission turn and waiter registration.
        this.#scheduleRestProbe();
        this.log.debug(
          {
            code: state.handoff
              ? 'view_handoff_wait'
              : 'view_reconciliation_wait',
            route,
          },
          'waiting for view reconciliation',
        );
        this.fixture?.trace(
          { kind: 'waiting', path: reply.request.url },
          reply,
        );
        await result.promise;
        checkOpen();
        waitedMs = elapsedNow() - state.started;
        state.handoff = undefined;
      } finally {
        cancelExpiry();
        requestSignal.removeEventListener('abort', cancelWait);
        this.#restWaiters.delete(waiter);
      }
    };

    try {
      while (restart <= 2) {
        let began = false;
        let pending: WaitState | undefined;
        try {
          const body = new RestBody();
          let scope: ReadDatabase | undefined;
          let elapsedInScope: (() => number) | undefined;
          const target =
            viewId !== undefined && previewId === undefined
              ? fullSnapshotTargetMs
              : turnTargetMs;
          let fence: Fence | undefined;
          let plan: RestViewRead | undefined;
          let catchingUp = false;
          while (
            !(await acquire(() => {
              const { elapsed, finish } = measure();
              const done = this.reader.readCommitted((db) => {
                const current = fenceAt(db);
                firstHead ??= current.head;
                if (fence)
                  ready(
                    db,
                    current,
                    !sameFence(fence, current) || plan!.expired(),
                    finish,
                  );
                if (!fence) {
                  ready(db, current, false, finish);
                  if (!current.covered) throw new UnprovedBrowseProjection();
                  catchingUp = allSnapshot && current.importing;
                  fence = current;
                  began = true;
                  plan = prepare(
                    () => {
                      if (!scope) throw new Error('View read outside its turn');
                      return scope;
                    },
                    body,
                    viewId,
                    encodeMarker(fence.databaseId, fence.head),
                    catchingUp,
                    previewId,
                    optionalExpired,
                    undefined,
                    emoji,
                    () => {
                      if (!elapsedInScope)
                        throw new Error('View read outside its turn');
                      const work = elapsedInScope();
                      if (work >= maxWorkMs) throw new WorkBudgetExceeded();
                      if (work >= target)
                        throw new BrowseProofPending('directory');
                    },
                  );
                }
                scope = db;
                elapsedInScope = elapsed;
                try {
                  return advance(plan!.steps, elapsed, target).done;
                } finally {
                  scope = undefined;
                  elapsedInScope = undefined;
                }
              });
              if (finish() >= maxWorkMs) throw new WorkBudgetExceeded();
              return done;
            }))
          ) {
            await yieldTurn();
          }

          const pause = this.fixture?.afterPrepare?.(reply, requestSignal);
          if (pause) await pause;
          const assembly = body.assemble();
          let data: Buffer;
          for (;;) {
            await yieldTurn();
            checkOpen();
            checkRequestDeadline();
            const { elapsed, finish } = measure();
            const step = advance(assembly, elapsed);
            if (finish() >= maxWorkMs) throw new WorkBudgetExceeded();
            if (step.done) {
              data = step.value;
              break;
            }
          }

          let submissionMs: number | undefined;
          do {
            await yieldTurn();
            submissionMs = await acquire(() => {
              const { finish } = measure();
              let chunks: readonly Buffer[] | undefined;
              this.reader.readCommitted((db) => {
                const current = fenceAt(db);
                ready(db, current, !sameFence(fence!, current), finish);
                if (plan!.finalize) chunks = plan!.finalize(db, data);
              });
              if (plan!.expired()) throw new ViewReadInvalidated();
              checkOpen();
              checkRequestDeadline();
              const used = finish();
              if (used >= maxWorkMs) throw new WorkBudgetExceeded();
              // A soft yield does not discard the assembled response, but
              // must reacquire the permit and recheck every admission fence.
              if (used >= turnTargetMs) return;
              this.fixture?.trace(
                {
                  kind: 'admitted',
                  path: reply.request.url,
                  firstHead: firstHead!,
                  head: fence!.head,
                  ...(waitedMs !== undefined && { waitedMs }),
                },
                reply,
              );
              sendHeaders(
                reply,
                'application/json; charset=utf-8',
                plan!.status?.(),
              );
              if (chunks) {
                for (const chunk of chunks.slice(0, -1)) raw.write(chunk);
                raw.end(chunks.at(-1));
              } else raw.end(data);
              // Submission is irrevocable. Record a native overrun, but
              // never attempt to replace an admitted response.
              return finish();
            });
          } while (submissionMs === undefined);
          const sample = {
            workMs,
            waitMs,
            turns,
            restarts: restart,
            responseMs: elapsedNow() - started,
            submissionMs,
            ...(plan?.preview && { totalCpuMs, fenceChecks, ...plan.preview }),
            ...(waitedMs !== undefined && { waitedMs }),
          };
          if (submissionMs >= maxWorkMs)
            this.log.warn(
              { code: route + '_submission_overrun', ...sample },
              'view response submission exceeded the turn budget',
            );
          else
            this.log.debug(
              { code: route + '_admitted', ...sample },
              'view read publication',
            );
          return;
        } catch (error) {
          if (error instanceof RestWaitPending) {
            if (began && restart++ === 2) throw new ViewReadInvalidated();
            pending = error.state;
          } else {
            if (!(error instanceof ViewReadInvalidated) || restart++ === 2)
              throw error;
          }
        }
        // No staged bytes, generator, or fence from this attempt survive a park.
        if (pending) await park(pending);
        else await yieldTurn();
      }
    } catch (error) {
      if (error instanceof RestWaitExpired) {
        const detail = {
          code: wait!.handoff
            ? 'view_handoff_timeout'
            : 'view_reconciliation_timeout',
          route,
          importing: wait!.importing,
          durationMs: elapsedNow() - wait!.started,
          restarts: restart,
        };
        if (wait!.handoff) this.log.warn(detail, 'view read not admitted');
        else this.#recordRestExpiry(provider!, detail);
        throw unavailable();
      }
      if (error instanceof ViewRequestTimeout) {
        this.log.warn(
          { code: 'view_request_timeout', route },
          'view read not admitted',
        );
        throw unavailable();
      }
      if (
        error instanceof WorkBudgetExceeded ||
        error instanceof UnsafeProjection ||
        error instanceof UnprovedBrowseProjection ||
        error instanceof ViewReadInvalidated
      ) {
        this.log.warn(
          {
            code:
              error instanceof WorkBudgetExceeded
                ? route + '_work_budget_exceeded'
                : error instanceof UnsafeProjection ||
                    error instanceof UnprovedBrowseProjection
                  ? route + '_unsafe_projection'
                  : 'view_read_invalidated',
            ...(error instanceof ReadinessRefused && error.detail),
          },
          'view read not admitted',
        );
        throw new PublicationUnavailable();
      }
      throw error;
    } finally {
      cancelRequestExpiry?.();
      // Shutdown can abort an active response after the server closes idle sockets.
      // Close its connection when the refusal is sent so the HTTP drain can finish.
      if (this.#closed && signal.aborted) raw.shouldKeepAlive = false;
      this.#preparing.delete(controller);
      raw.off('close', cancel);
    }
  }

  async stream(
    views: ReadonlySet<string>,
    after: Checkpoint | undefined,
    reply: FastifyReply,
  ): Promise<void> {
    if (this.#closed) throw new PublicationUnavailable();
    const raw = reply.raw;
    let closed = false;
    let running = true;
    let pending = false;
    let tick = false;
    let cancelHeartbeat = () => {};
    let gateTimer: ReturnType<typeof setTimeout> | undefined;
    const proofDeadline = this.elapsedNow() + viewRequestMs;
    let checkpoint = after;
    const browse = viewIds.some((id) => views.has(id));

    const detach = () => {
      if (closed) return;
      closed = true;
      cancelHeartbeat();
      clearTimeout(gateTimer);
      this.#listeners.delete(wake);
      this.#streams.delete(disconnect);
      raw.off('close', detach);
      if (raw.headersSent)
        queueMicrotask(() =>
          this.log.debug({ code: 'stream_disconnected' }, 'stream closed'),
        );
    };
    const disconnect = () => {
      detach();
      raw.destroy();
    };

    // `expired`: the opening stream has waited a whole heartbeat interval.
    const admit = async (expired = false): Promise<void> => {
      const admission = await this.permit.run(
        () => {
          if (closed || !checkAdmission(reply)) return;
          // Until headers go out, every batch keeps first-batch semantics.
          const initial = !raw.headersSent;
          if (raw.writableNeedDrain) {
            disconnect();
            return { issue: 'stream_backpressure' };
          }
          const start = this.workNow();
          const check = budget(start, this.workNow);
          let databaseId = '';
          let observedHead = 0;
          let batch = this.reader.readCommitted((db) => {
            ({ databaseId, head: observedHead } = readLogHead(db));
            const binding = browse && currentConversationBinding(db);
            const gate = binding
              ? db
                  .select()
                  .from(slackLiveState)
                  .where(eq(slackLiveState.sourceId, binding.sourceId))
                  .get()
              : undefined;
            if (!slackAccessAt(gate, Date.now(), monotonicMilliseconds()))
              return rejection(observedHead, 'not-replayable');
            clearTimeout(gateTimer);
            if (
              gate &&
              gate.opening !== null &&
              gate.confirmed !== null &&
              gate.confirmedMono !== null
            ) {
              const remaining = Math.min(
                gate.confirmed + 20_001 - Date.now(),
                gate.confirmedMono + 20_001 - monotonicMilliseconds(),
              );
              gateTimer = setTimeout(wake, Math.max(1, remaining));
              gateTimer.unref();
            }
            try {
              const rendered = renderBatch(
                db,
                this.providers,
                views,
                checkpoint,
                initial,
                this.replayLimit,
                check,
                true,
              );
              return slackAccessAt(gate, Date.now(), monotonicMilliseconds())
                ? rendered
                : rejection(observedHead, 'not-replayable');
            } catch (error) {
              if (!(error instanceof BrowseProofPending)) throw error;
              return initial && this.elapsedNow() >= proofDeadline
                ? rejection(observedHead, 'not-replayable')
                : error;
            }
          });
          if (batch instanceof BrowseProofPending) {
            if (initial) {
              if (!reply.sent) reply.hijack();
            } else {
              // No new marker; clean EOF puts the SDK back in held-back state
              // before it retries. Do not leave the current projection live.
              raw.end();
              detach();
            }
            return { proof: batch.work, initial };
          }
          if (batch.waiting) {
            if (!expired) {
              // Fastify otherwise ends the response when the route returns.
              // Reserve it now, but defer SSE headers until the first batch.
              if (initial && !reply.sent) reply.hijack();
              return { waiting: true as const };
            }
            batch = {
              ...rejection(observedHead, 'not-replayable'),
              views: 'reconcile-wait-expired',
            };
          }
          if (!batch.data) return;
          if (!batch.reason) {
            try {
              check();
            } catch {
              batch = rejection(observedHead, 'not-replayable');
            }
          }
          if (initial)
            sendHeaders(reply, routes.stream.responses[200].mediaType);
          if (batch.reason) {
            raw.end(batch.data);
            detach();
            return {
              issue: batch.reason,
              workMs: this.workNow() - start,
              views: batch.views,
            };
          } else {
            raw.write(batch.data);
            checkpoint = { databaseId, position: batch.head };
            return {
              workMs: this.workNow() - start,
              frames: batch.frames,
              groupMs: batch.groupMs,
            };
          }
        },
        undefined,
        'stream',
      );
      if (admission && 'proof' in admission && admission.proof) {
        const proof = this.#continueBrowse(admission.proof);
        if (admission.initial) {
          // A shared run may have started for another request much earlier.
          // Wait at most our own remaining time, then replay the durable
          // fences before refusing any still-pending proof.
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              proof,
              new Promise<void>((resolve) => {
                timeout = setTimeout(
                  resolve,
                  Math.max(0, Math.ceil(proofDeadline - this.elapsedNow())),
                );
                timeout.unref();
              }),
            ]);
          } finally {
            clearTimeout(timeout);
          }
          if (!closed) await admit(expired);
        }
      } else if (admission && 'waiting' in admission)
        this.log.debug(
          { code: 'stream_waiting_for_views', views: 'reconciling' },
          'stream publication',
        );
      else if (admission?.issue)
        this.log.warn(
          {
            code: admission.issue,
            ...(admission.workMs !== undefined && { workMs: admission.workMs }),
            ...('views' in admission &&
              admission.views && { views: admission.views }),
          },
          'stream batch rejected',
        );
      else if (admission)
        this.log.debug(
          {
            code: 'stream_admitted',
            workMs: admission.workMs,
            frames: admission.frames,
            ...(admission.groupMs !== undefined && {
              groupMs: admission.groupMs,
            }),
          },
          'stream publication',
        );
    };

    const pump = async () => {
      running = true;
      try {
        while (!closed && (pending || tick)) {
          const heartbeat = tick;
          tick = false;
          const dirty = pending;
          pending = false;
          const observed = heartbeat
            ? this.reader.readCommitted(readLogHead)
            : undefined;
          if (
            dirty ||
            (observed &&
              (browse ||
                !raw.headersSent ||
                observed.head !== checkpoint?.position))
          )
            // The first heartbeat tick ends an opening stream's wait, so the
            // bound is one interval on the timer's own clock.
            await admit(!!observed && !raw.headersSent);
          // An opening stream that is still waiting for views sends nothing.
          if (observed && !closed && raw.headersSent) {
            if (raw.writableNeedDrain) {
              this.log.warn({ code: 'stream_backpressure' }, 'stream closed');
              disconnect();
            } else {
              raw.write(
                encodeEvent({ type: 'heartbeat', position: observed.head }),
              );
            }
          }
        }
      } catch (error) {
        this.log.warn(
          {
            code:
              error instanceof PublicationUnavailable
                ? 'publication_unavailable'
                : 'stream_failed',
          },
          'stream closed',
        );
        disconnect();
      } finally {
        running = false;
      }
    };
    const wake = () => {
      pending = true;
      if (!running) void pump();
    };
    raw.once('close', detach);
    this.#streams.add(disconnect);
    this.#listeners.add(wake);
    try {
      await admit();
    } catch (error) {
      if (raw.headersSent) {
        disconnect();
        return;
      }
      detach();
      throw error;
    }
    if (closed) return;
    const interval = setInterval(() => {
      tick = true;
      if (!running) void pump();
    }, this.heartbeatInterval);
    interval.unref();
    cancelHeartbeat = () => clearInterval(interval);
    void pump();
  }
}
