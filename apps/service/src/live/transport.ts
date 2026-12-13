import { currentConversationHistoryImport } from '@accomplice/conversations';
import type { FastifyReply } from 'fastify';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { routes } from '@accomplice/contract';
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
  type PrepareViewRead,
  type RestViewRead,
} from './providers.js';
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
function sendHeaders(reply: FastifyReply, contentType: string): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
  });
}

const turnTargetMs = 12;
const maxPreparing = 16;
class ViewReadInvalidated extends Error {}
type Fence = ReturnType<typeof readViewReadFence>;

const sameFence = (left: Fence, right: Fence) =>
  left.databaseId === right.databaseId &&
  left.head === right.head &&
  left.revision === right.revision;

function advance<T>(steps: Generator<void, T>, elapsed: () => number) {
  let workMs = elapsed();
  if (workMs >= maxWorkMs) throw new WorkBudgetExceeded();
  while (workMs < turnTargetMs) {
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
  #closed = false;

  constructor(
    private readonly reader: CommittedReader,
    private readonly permit: PublicationPermit,
    private readonly providers: LiveProviders,
    private readonly replayLimit: number,
    private readonly log: Log,
    private readonly heartbeatInterval = heartbeatMs,
    private readonly workNow: () => number = readerCpuMs,
  ) {}

  has(view: string) {
    return this.providers.has(view);
  }

  wake(): void {
    for (const listener of this.#listeners) listener();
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
      await this.permit.run(() => {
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
      });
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
      const admission = await this.permit.run(() => {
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
          const snapshot = routes.getViewSnapshot.responses[200].schema.parse({
            viewId,
            items,
            ...(groups ? { groups } : {}),
            count: items.length,
            marker: encodeMarker(databaseId, head),
            ...(catchingUp && { catchingUp }),
            ...(this.providers.hasDirectory(viewId)
              ? { directory: scope.directory(viewId) }
              : {}),
          });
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
      });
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

  async #boundedRead(
    prepare: PrepareViewRead,
    reply: FastifyReply,
    viewId?: string,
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
    const started = performance.now();
    const route = viewId === undefined ? 'directory' : 'snapshot';
    let waitMs = 0;
    let workMs = 0;
    let turns = 0;
    const measure = () => {
      const start = this.workNow();
      turns++;
      const elapsed = () => this.workNow() - start;
      return {
        elapsed,
        finish: () => {
          const used = elapsed();
          workMs = Math.max(used, workMs);
          return used;
        },
      };
    };
    const acquire = <T>(fn: () => Synchronous<T>) => {
      const queued = performance.now();
      return this.permit.run<T>(() => {
        waitMs += performance.now() - queued;
        checkOpen();
        return fn();
      }, signal);
    };
    const ready = (db: ReadDatabase) => {
      if (!this.providers.restReady(db, viewId)) {
        if (viewId === 'local-all') throw new ViewCatchingUp();
        throw new UnsafeProjection();
      }
    };
    const importInProgress = (db: ReadDatabase) =>
      viewId === 'local-all' && currentConversationHistoryImport(db);

    try {
      for (let restart = 0; restart <= 2; restart++) {
        const body = new RestBody();
        let scope: ReadDatabase | undefined;
        let fence: Fence | undefined;
        let plan: RestViewRead | undefined;
        let catchingUp = false;
        try {
          while (
            !(await acquire(() => {
              const { elapsed, finish } = measure();
              const done = this.reader.readCommitted((db) => {
                const current = readViewReadFence(db);
                if (fence && (!sameFence(fence, current) || plan!.expired()))
                  throw new ViewReadInvalidated();
                if (!fence) {
                  ready(db);
                  catchingUp = importInProgress(db);
                  fence = current;
                  plan = prepare(
                    () => {
                      if (!scope) throw new Error('View read outside its turn');
                      return scope;
                    },
                    body,
                    viewId,
                    encodeMarker(fence.databaseId, fence.head),
                    catchingUp,
                  );
                }
                scope = db;
                try {
                  return advance(plan!.steps, elapsed).done;
                } finally {
                  scope = undefined;
                }
              });
              if (finish() >= maxWorkMs) throw new WorkBudgetExceeded();
              return done;
            }))
          ) {
            await yieldTurn();
          }

          const assembly = body.assemble();
          let data: Buffer;
          for (;;) {
            await yieldTurn();
            checkOpen();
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
              this.reader.readCommitted((db) => {
                if (
                  !sameFence(fence!, readViewReadFence(db)) ||
                  catchingUp !== importInProgress(db)
                )
                  throw new ViewReadInvalidated();
                ready(db);
              });
              if (plan!.expired()) throw new ViewReadInvalidated();
              checkOpen();
              const used = finish();
              if (used >= maxWorkMs) throw new WorkBudgetExceeded();
              // A soft yield does not discard the assembled response, but
              // must reacquire the permit and recheck every admission fence.
              if (used >= turnTargetMs) return;
              sendHeaders(reply, 'application/json; charset=utf-8');
              raw.end(data);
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
            responseMs: performance.now() - started,
            submissionMs,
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
          if (!(error instanceof ViewReadInvalidated)) throw error;
          if (restart === 2) throw error;
          await yieldTurn();
        }
      }
    } catch (error) {
      if (
        error instanceof WorkBudgetExceeded ||
        error instanceof UnsafeProjection ||
        error instanceof ViewReadInvalidated
      ) {
        this.log.warn(
          {
            code:
              error instanceof WorkBudgetExceeded
                ? route + '_work_budget_exceeded'
                : error instanceof UnsafeProjection
                  ? route + '_unsafe_projection'
                  : 'view_read_invalidated',
          },
          'view read not admitted',
        );
        throw new PublicationUnavailable();
      }
      throw error;
    } finally {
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
    let checkpoint = after;

    const detach = () => {
      if (closed) return;
      closed = true;
      cancelHeartbeat();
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

    const admit = async (initial: boolean) => {
      const admission = await this.permit.run(() => {
        if (closed || !checkAdmission(reply)) return;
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
          return renderBatch(
            db,
            this.providers,
            views,
            checkpoint,
            initial,
            this.replayLimit,
            check,
          );
        });
        if (!batch.data) return;
        if (!batch.reason) {
          try {
            check();
          } catch {
            batch = rejection(observedHead, 'not-replayable');
          }
        }
        if (initial) sendHeaders(reply, routes.stream.responses[200].mediaType);
        if (batch.reason) {
          raw.end(batch.data);
          detach();
          return { issue: batch.reason };
        } else {
          raw.write(batch.data);
          checkpoint = { databaseId, position: batch.head };
          return { workMs: this.workNow() - start, frames: batch.frames };
        }
      });
      if (admission?.issue)
        this.log.warn({ code: admission.issue }, 'stream batch rejected');
      else if (admission)
        this.log.debug(
          {
            code: 'stream_admitted',
            workMs: admission.workMs,
            frames: admission.frames,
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
          if (dirty || (observed && observed.head !== checkpoint?.position))
            await admit(false);
          if (observed && !closed) {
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
      await admit(true);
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
