import type {
  DatabaseTransaction,
  ReadDatabase,
  Synchronous,
} from '@accomplice/store';
import type { z } from 'zod';
import type { PriorityClass } from './tuning.js';

export type Publication =
  | 'committed-current'
  | 'committed-stale'
  | 'rejected-lease'
  | 'rejected-access'
  | 'rejected-superseded'
  | 'blocked';
export interface DomainGuards {
  /** Content-free or transient recipe basis; only an opaque digest is persisted by AI. */
  inputFingerprint?: string;
  accessIntact(db: ReadDatabase): boolean;
  notSuperseded(db: ReadDatabase): boolean;
  inputsUnchanged(db: ReadDatabase): boolean;
  /** Reconcile current obligations after a domain rejection marks this attempt done,
   * in the same transaction. Do not publish the rejected result here. */
  onRejected?(
    tx: DatabaseTransaction,
    outcome: Extract<Publication, 'rejected-access' | 'rejected-superseded'>,
  ): void;
}

/** Only types explicitly allowlisted by the static service composition can use this. */
export const noDomainGuards = Symbol('no-domain-guards');
export const retentionType = 'store.retention';
export const retentionKey = 'store.retention:log';

const continuation = Symbol('continuation');
export interface Continuation {
  readonly [continuation]: unknown;
}
export const continueWith = (payload: unknown): Continuation => ({
  [continuation]: payload,
});
export function isContinuation(value: unknown): value is Continuation {
  return typeof value === 'object' && value !== null && continuation in value;
}
export const continuationPayload = (value: Continuation): unknown =>
  value[continuation];

export type Disposition =
  { kind: 'blocked'; reason: string } | { kind: 'deferred'; until: number };
export const blocked = (reason: string): Disposition => ({
  kind: 'blocked',
  reason,
});
export const defer = (until: number): Disposition => ({
  kind: 'deferred',
  until,
});

/** Opt in to a bounded FIFO wait and start the destination guard at grant. */
export interface DestinationCallTiming {
  waitMs: number;
  headroomMs: number;
  guardMs: number;
}

export interface JobContext {
  readonly signal: AbortSignal;
  readonly job: Readonly<{
    id: number;
    key: string;
    attemptId: string;
    lastTriggerSeq: number;
  }>;
  read<T>(fn: (db: ReadDatabase) => Synchronous<T>): T;
  call<T>(
    destination: string,
    fn: (signal: AbortSignal) => T | PromiseLike<T>,
    timing?: DestinationCallTiming,
  ): Promise<T>;
  /** Attach a dependency to the result, checked inside its publication transaction. */
  protectPublication?(
    dependency: (db: ReadDatabase) => string | undefined,
  ): void;
  commitIfCurrent(
    guards: DomainGuards | typeof noDomainGuards,
    write: (
      tx: DatabaseTransaction,
      result: { stale: boolean },
    ) => void | Continuation,
  ): Publication;
}
type Handler<P> = (
  ctx: JobContext,
  payload: P,
) => void | Disposition | Promise<void | Disposition>;
export type Retry =
  | { kind: 'never' }
  | { kind: 'safe'; maxAttempts: number; baseDelayMs: number };
export interface JobType<P = unknown> {
  type: string;
  payload: z.ZodType<P>;
  handler: Handler<P>;
  /** A deterministic exact key for a parsed payload instead of the default type prefix. */
  keyFor?: (payload: P) => string;
  retry: Retry;
  debounceMs: number;
  maxWaitMs: number;
  timing?: (db: ReadDatabase) => { debounceMs: number; maxWaitMs: number };
  priorityClass: PriorityClass;
  /**
   * Expiry of a normal claim counts as a failed attempt. `reclaim` replays the handler
   * only with `retry: { kind: 'safe', ... }` and attempts remaining; otherwise it marks
   * the job dead. A provider may have accepted the expired attempt's call before the
   * service recorded a result.
   */
  onLeaseExpired: 'reclaim' | 'reconcile-only' | 'dead';
  reconcile?: Handler<P>;
  /** React to a dependency actually being parked, in its writer transaction. */
  onBlocked?: (tx: DatabaseTransaction, payload: P, reason: string) => void;
  /** Owner cleanup in the terminal failure transaction, including lease exhaustion. */
  onDead?: (
    tx: DatabaseTransaction,
    payload: P,
    job: { id: number; lastTriggerSeq: number },
  ) => void;
}

export interface Enqueue {
  type: string;
  key: string;
  payload: unknown;
  priority?: number;
  /** The producer's payload includes the exact input fingerprint, not a clock or generic trigger. */
  wakeOnInputChange?: boolean;
}
export interface WorkerClock {
  now(): number;
  /** Schedule, never invoke synchronously. Return a cancellation function. */
  timer(delayMs: number, fn: () => void): () => void;
}
export interface JobEvent {
  event:
    | 'claim'
    | 'commit'
    | 'retry'
    | 'block'
    | 'defer'
    | 'dead'
    | 'lease-recovery'
    | 'quarantine'
    | 'worker';
  jobId?: number;
  type?: string;
  key?: string;
  attemptId?: string;
  outcome: string;
  /** Stable dependency identifier, never payload or provider text. */
  reason?: string;
  durationMs?: number;
  count?: number;
  counts?: Readonly<Record<string, number>>;
  modelCall?: {
    id: string;
    failureClass?: string;
    httpStatus?: number | null;
    providerErrorCode?: string | null;
    retryAfterMs?: number | null;
    invalidOutputReason?: string;
    effectiveOutputLimit?: number | null;
    reasoningOutputTokens?: number | null;
  };
}
export const systemClock: WorkerClock = {
  now: Date.now,
  timer(delay, fn) {
    const handle = setTimeout(
      fn,
      Math.max(0, Math.min(2_147_483_647, Math.ceil(delay))),
    );
    return () => clearTimeout(handle);
  },
};
