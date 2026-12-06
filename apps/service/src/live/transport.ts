import { setImmediate } from 'node:timers/promises';
import {
  currentConversationBootstrapping,
  currentConversationHistoryImport,
  currentConversationHistoryOwesScope,
} from '@accomplice/conversations';
import type { FastifyReply } from 'fastify';
import { routes } from '@accomplice/contract';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import { encodeMarker, type Checkpoint } from './marker.js';
import { PublicationPermit, PublicationUnavailable } from './permit.js';
import { LiveProviders, UnsafeProjection } from './providers.js';
import {
  encodeEvent,
  rejection,
  renderBatch,
  WorkBudgetExceeded,
} from './replay.js';

interface Log {
  warn(value: object, message: string): void;
  debug(value: object, message: string): void;
}
const heartbeatMs = 15_000;
const maxWorkMs = 25;
const snapshotAssemblyMs = 4_000;
const snapshotHeader = routes.getViewSnapshot.responses[200].schema.omit({
  items: true,
});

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
  return !raw.destroyed && !raw.writableEnded;
}
function sendHeaders(reply: FastifyReply, contentType: string): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
  });
}

export class ViewCatchingUp extends Error {}

export class LiveTransport {
  readonly #listeners = new Set<() => void>();
  readonly #streams = new Set<() => void>();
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
  }

  async listViews(reply: FastifyReply): Promise<void> {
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
    try {
      const requestedAt = performance.now();
      if (
        this.providers.supportsPagedSnapshot(viewId) &&
        (await this.#pagedSnapshot(viewId, reply, requestedAt))
      )
        return;
      const admission = await this.permit.run(() => {
        if (this.#closed) throw new PublicationUnavailable();
        if (!checkAdmission(reply)) return;
        const admittedAt = performance.now();
        const start = this.workNow();
        const check = budget(start, this.workNow);
        const prepared = this.reader.readCommitted((db) => {
          const { databaseId, head } = readLogHead(db);
          if (viewId === 'local-all' && currentConversationBootstrapping(db))
            throw new ViewCatchingUp();
          const catchingUp =
            viewId === 'local-all' &&
            (currentConversationHistoryImport(db) ||
              currentConversationHistoryOwesScope(db));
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

  /** Only ordinal pages are read while holding the permit. A change of head
   * discards the entire attempt; no old page survives to socket admission. */
  async #pagedSnapshot(
    viewId: string,
    reply: FastifyReply,
    requestedAt: number,
  ) {
    const deadline = requestedAt + snapshotAssemblyMs;
    const checkDeadline = () => {
      if (performance.now() < deadline) return;
      this.log.warn(
        { code: 'snapshot_assembly_deadline' },
        'snapshot not admitted',
      );
      throw new PublicationUnavailable();
    };
    for (;;) {
      checkDeadline();
      const initial = await this.permit.run(() => {
        if (this.#closed) throw new PublicationUnavailable();
        if (!checkAdmission(reply)) return 'closed' as const;
        const check = budget(this.workNow(), this.workNow);
        const initial = this.reader.readCommitted((db) => {
          // The provider can use retained flat placements, but never while
          // the current binding has no safe serving generation.
          if (viewId === 'local-all' && currentConversationBootstrapping(db))
            return;
          const plan = this.providers.pagedSnapshot(db, viewId);
          if (!plan) return;
          return {
            ...readLogHead(db),
            plan,
            catchingUp:
              currentConversationHistoryImport(db) ||
              currentConversationHistoryOwesScope(db),
          };
        });
        check();
        return initial;
      });
      if (initial === 'closed') return true;
      if (!initial) return false;
      const { plan, head, databaseId, catchingUp } = initial;
      let pages = 0;
      let maxPageCpuMs = 0;
      for (;;) {
        // Give change notifications and other HTTP work a turn between pages.
        await setImmediate();
        checkDeadline();
        const outcome = await this.permit.run(() => {
          if (this.#closed) throw new PublicationUnavailable();
          if (!checkAdmission(reply)) return 'closed' as const;
          const start = this.workNow();
          const check = budget(start, this.workNow);
          const state = this.reader.readCommitted((db) => {
            const current = readLogHead(db);
            if (
              current.head !== head ||
              current.databaseId !== databaseId ||
              (viewId === 'local-all' && currentConversationBootstrapping(db))
            )
              return 'changed' as const;
            return plan.readPage(db, check) ? 'complete' : 'more';
          });
          check();
          if (state === 'complete') {
            if (catchingUp && !plan.items.length) throw new ViewCatchingUp();
            const metadata = JSON.stringify(
              snapshotHeader.parse({
                viewId,
                count: plan.items.length,
                marker: encodeMarker(databaseId, head),
                ...(catchingUp && { catchingUp }),
                directory: plan.directory,
              }),
            );
            const body =
              metadata.slice(0, -1) +
              ',"items":[' +
              plan.items.join(',') +
              ']}';
            check();
            sendHeaders(reply, 'application/json; charset=utf-8');
            reply.raw.end(body);
          }
          maxPageCpuMs = Math.max(maxPageCpuMs, this.workNow() - start);
          return state;
        });
        if (outcome === 'changed') break;
        if (outcome === 'closed') return true;
        pages++;
        if (outcome === 'complete') {
          this.log.debug(
            {
              code: 'snapshot_admitted',
              pages,
              maxPageCpuMs,
              elapsedMs: performance.now() - requestedAt,
            },
            'snapshot publication',
          );
          return true;
        }
      }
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
