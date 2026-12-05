import type { AccessIssue } from '@accomplice/contract';
import {
  readSlackSource,
  slackAccessOpen,
  writeSourceHealth,
  type SourceRecord,
} from '@accomplice/sources';
import type { ApplicationDatabase, ReadDatabase } from '@accomplice/store';
import {
  clearElapsedFloor,
  destination,
  recordRateLimit,
  reserveObservation,
  retryFloor,
} from './pacing.js';
import { getLive } from './live/state.js';
import type {
  ReadMethod,
  SlackReadOutcome,
  SlackReadRequest,
  SlackReadTransport,
} from './read.js';

export type SlackBinding = {
  record: SourceRecord;
  slot: string;
  accessGeneration: number;
  membershipFence: number;
};
export type BoundRead =
  | { kind: 'blocked' }
  | { kind: 'wait'; until: number }
  | {
      kind: 'observed';
      sequence: number;
      outcome: Exclude<
        SlackReadOutcome,
        { kind: 'rate-limited' } | { kind: 'credential' }
      >;
    };
export const transientSlackDelayMs = (failures: number) =>
  Math.min(300_000, 15_000 * 2 ** Math.min(5, failures));
export type Call = <T>(
  key: string,
  run: (signal: AbortSignal) => T | PromiseLike<T>,
) => Promise<T>;
export type LookupBinding = (
  db: ReadDatabase,
  record: SourceRecord,
) => string | null;
export type SlackHistoryEvent = {
  code:
    | 'scan-started'
    | 'scan-resumed'
    | 'page-committed'
    | 'page-retry'
    | 'cursor-reset'
    | 'rate-limited'
    | 'credential-blocked'
    | 'source-restriction'
    | 'obligation-exhausted'
    | 'enrichment-unavailable'
    | 'scan-pending';
  method?: ReadMethod;
  rows?: number;
  durationMs?: number;
  /** Monotonic writer time for acceptance tests and contention diagnostics. */
  committedAtNs?: string;
  retryAt?: number;
  waitMs?: number;
  pending?: number;
  oldestPendingMs?: number;
};
export class SlackSession {
  onCredentialIssue?: (
    tx: Parameters<typeof writeSourceHealth>[0],
    record: SourceRecord,
    issue: AccessIssue,
  ) => void;
  constructor(
    readonly database: ApplicationDatabase,
    readonly slotFor: LookupBinding,
    readonly transport: SlackReadTransport,
    readonly now = Date.now,
    readonly log?: (event: SlackHistoryEvent) => void,
    private readonly onAccessLost?: (
      tx: Parameters<typeof writeSourceHealth>[0],
    ) => void,
  ) {}
  diagnose(event: SlackHistoryEvent) {
    try {
      this.log?.(event);
    } catch {
      /* Diagnostics do not control ingestion. */
    }
  }
  afterCommit(
    tx: Parameters<typeof writeSourceHealth>[0],
    event: SlackHistoryEvent,
  ) {
    this.database.afterCommit(tx, () =>
      this.diagnose(
        event.code === 'page-committed'
          ? { ...event, committedAtNs: process.hrtime.bigint().toString() }
          : event,
      ),
    );
  }

  binding(db: ReadDatabase): SlackBinding | null {
    const record = readSlackSource(db);
    if (!record || record.status !== 'connected' || record.health.accessIssue)
      return null;
    const slot = this.slotFor(db, record);
    const live = getLive(db, record.id);
    return slot
      ? {
          record,
          slot,
          accessGeneration: live?.accessGeneration ?? 0,
          membershipFence: live?.membershipFence ?? 0,
        }
      : null;
  }
  current(db: ReadDatabase, captured: SlackBinding): boolean {
    const binding = this.binding(db);
    return (
      binding !== null &&
      binding.record.id === captured.record.id &&
      binding.slot === captured.slot &&
      binding.accessGeneration === captured.accessGeneration &&
      binding.membershipFence === captured.membershipFence &&
      binding.record.identity.appId === captured.record.identity.appId &&
      binding.record.identity.workspaceId ===
        captured.record.identity.workspaceId &&
      binding.record.identity.slackUserId ===
        captured.record.identity.slackUserId
    );
  }
  contentCurrent(db: ReadDatabase, captured: SlackBinding): boolean {
    return (
      this.current(db, captured) &&
      slackAccessOpen(db, captured.record.id, this.now())
    );
  }
  async read(
    call: Call,
    captured: SlackBinding,
    request: SlackReadRequest,
    guard: (db: ReadDatabase) => boolean,
  ): Promise<BoundRead> {
    const now = this.now;
    const preflight = () =>
      this.database.read((db) =>
        this.current(db, captured) && guard(db)
          ? retryFloor(db, captured.record, request.method)
          : null,
      );
    const current = preflight();
    if (current === null) return { kind: 'blocked' };
    if (current > now()) return { kind: 'wait', until: current };
    return call(
      destination(request.method),
      async (signal): Promise<BoundRead> => {
        const dispatch = this.database.transaction((tx) => {
          if (!this.current(tx.db, captured) || !guard(tx.db))
            return { kind: 'blocked' } as const;
          const until = retryFloor(tx.db, captured.record, request.method);
          if (until > now()) return { kind: 'wait', until } as const;
          return {
            kind: 'dispatch',
            sequence: reserveObservation(tx, captured.record.id),
          } as const;
        });
        if (dispatch.kind !== 'dispatch') return dispatch;
        const outcome = await this.transport(request, captured.slot, signal);
        signal.throwIfAborted();
        return this.database.transaction((tx): BoundRead => {
          const stillCurrent = this.current(tx.db, captured) && guard(tx.db);
          if (outcome.kind === 'rate-limited') {
            const at = now();
            const until = recordRateLimit(
              tx,
              captured.record,
              request.method,
              outcome.retryAt,
              at,
            );
            this.afterCommit(tx, {
              code: 'rate-limited',
              method: request.method,
              retryAt: until,
              waitMs: until - at,
            });
            return stillCurrent ? { kind: 'wait', until } : { kind: 'blocked' };
          }
          if (!stillCurrent) return { kind: 'blocked' };
          if (outcome.kind === 'credential') {
            this.recordIssue(tx, captured, outcome.issue);
            this.afterCommit(tx, {
              code: 'credential-blocked',
              method: request.method,
            });
            return { kind: 'blocked' };
          }
          if (outcome.kind === 'page')
            clearElapsedFloor(tx, captured.record, request.method, now());
          return { kind: 'observed', sequence: dispatch.sequence, outcome };
        });
      },
    );
  }
  private recordIssue(
    tx: Parameters<typeof writeSourceHealth>[0],
    binding: SlackBinding,
    issue: AccessIssue,
  ) {
    const latest = readSlackSource(tx.db)!;
    if (this.onCredentialIssue)
      return this.onCredentialIssue(tx, latest, issue);
    writeSourceHealth(
      tx,
      binding.record.id,
      { ...latest.health, accessIssue: issue },
      this.now(),
    );
    this.onAccessLost?.(tx);
  }
}
