import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
  Synchronous,
} from '@accomplice/store';
import {
  Destinations,
  DestinationWaitElapsed,
  type DestinationLimits,
} from './destinations.js';
import { due, Queue, type Claim, type Row } from './queue.js';
import { priorityClasses, workerTuning, type Tuning } from './tuning.js';
import {
  retentionType,
  systemClock,
  type DestinationCallTiming,
  type Disposition,
  type Enqueue,
  type JobContext,
  type JobEvent,
  type JobType,
  type WorkerClock,
} from './types.js';

type Lane = 'shared' | 'live';
interface Active {
  claim: Claim;
  admission: Lane;
  slot: Lane | undefined;
  abort: AbortController;
  renewAt: number;
  deadline: number;
  abortBy: number;
  completed: boolean;
  calls: number;
  cycle:
    | {
        promise: Promise<void>;
        resume: () => void;
        settled: Promise<void>;
        settle: () => void;
      }
    | undefined;
  runnableAt: number | undefined;
}
type Candidate = { row: Row; at: number; active?: Active; admission?: Lane };
const canceled = new Error('Job canceled');
const busyDelays = [10, 20, 40] as const;
function busyDelay(error: unknown, failures: number): number | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return;
  const { code } = error;
  if (
    typeof code === 'string' &&
    (code === 'SQLITE_BUSY' || code.startsWith('SQLITE_BUSY_'))
  )
    return busyDelays[failures];
}
export interface JobsOptions {
  tuning?: Partial<Tuning>;
  clock?: WorkerClock;
  random?: () => number;
  log?: (event: JobEvent) => void;
  onFatal?: () => void;
  /** Startup-only synthetic composition allowlist. No production domain type may opt in. */
  syntheticInternalTypes?: readonly string[];
  /** Test composition only: hold initial claims until explicitly released. */
  holdClaims?: boolean;
  /** Test composition only: report the sealed type registry on the job event channel. */
  reportRegistrations?: true;
}

export class Jobs {
  readonly tuning: Readonly<Tuning>;
  readonly #queue: Queue;
  readonly #clock: WorkerClock;
  readonly #destinations: Destinations;
  readonly #active = new Map<string, Active>();
  #state: 'new' | 'running' | 'stopping' | 'stopped' | 'failed' = 'new';
  #reserveBackground?: (
    candidate: Readonly<{ type: string; key: string }>,
  ) => 'replay' | 'work' | undefined;
  #backgroundTurns = 0;
  #reservedBatch = 0;
  #reservedRemaining = 0;
  #cancelWake: (() => void) | undefined;
  #wakeAt = Infinity;
  #busyUntil = 0;
  #busyFailures = 0;
  #drainUntil = Infinity;
  #finishStop: (() => void) | undefined;
  #rejectStop: ((error: Error) => void) | undefined;
  #stopPromise: Promise<void> | undefined;
  readonly #holding: boolean;

  constructor(
    database: ApplicationDatabase,
    private readonly options: JobsOptions = {},
  ) {
    this.tuning = workerTuning(options.tuning);
    this.#clock = options.clock ?? systemClock;
    this.#destinations = new Destinations(this.#clock);
    this.#holding = options.holdClaims ?? false;
    this.#queue = new Queue(
      database,
      this.tuning,
      () => this.#clock.now(),
      () => this.#arm(this.#clock.now()),
      (event) => this.#log(event),
      options.random ?? Math.random,
      new Set([retentionType, ...(options.syntheticInternalTypes ?? [])]),
    );
  }

  #log(event: JobEvent): void {
    try {
      this.options.log?.(event);
    } catch {
      /* Diagnostics cannot affect job state. */
    }
  }
  defineJobType<P>(definition: JobType<P>): void {
    this.#queue.define(definition);
  }
  defineDestination(name: string, limits: DestinationLimits): void {
    if (this.#state !== 'new')
      throw new Error('Destination registration is closed');
    this.#destinations.define(name, limits);
  }
  /** Configure pacing for a destination with a durable runtime identity. */
  ensureDestination(name: string, limits: DestinationLimits): void {
    this.#destinations.ensure(name, limits);
  }
  ownsAttempt(tx: DatabaseTransaction, identity: JobContext['job']): boolean {
    return this.isCurrentAttempt(tx.db, identity);
  }
  isCurrentAttempt(db: ReadDatabase, identity: JobContext['job']): boolean {
    const row = this.#queue.readJob(db, identity.id);
    return (
      row?.state === 'running' &&
      row.key === identity.key &&
      row.currentAttemptId === identity.attemptId &&
      row.lastTriggerSeq === identity.lastTriggerSeq &&
      row.leaseExpiresAt! > this.#clock.now()
    );
  }
  registerRecovery(fn: (tx: DatabaseTransaction) => void): void {
    this.#queue.registerRecovery(fn);
  }
  enqueue(tx: DatabaseTransaction, input: Enqueue): number {
    return this.#queue.enqueue(tx, input);
  }
  hasObligation(
    tx: DatabaseTransaction,
    key: string,
    includeRunning = true,
    payloadMatches?: (payload: unknown) => boolean,
  ): boolean {
    return this.#queue.hasObligation(tx, key, includeRunning, payloadMatches);
  }

  retireUnclaimed(
    tx: DatabaseTransaction,
    key: string,
    blockedOnly = false,
  ): void {
    this.#queue.retireUnclaimed(tx, key, blockedOnly);
  }

  retireHandler(
    tx: DatabaseTransaction,
    owner: string | { type: string },
    id: number,
  ): void {
    this.#queue.retireHandler(tx, owner, id);
  }

  ensureDue(
    tx: DatabaseTransaction,
    input: Enqueue,
    exceptRunningId?: number,
  ): void {
    this.#queue.ensureDue(tx, input, exceptRunningId);
  }
  /** One startup-owned background lane; a turn opens with replay, then bounded work. */
  reserveBackground(
    select: (
      candidate: Readonly<{ type: string; key: string }>,
    ) => 'replay' | 'work' | undefined,
    batchSize: number,
  ): void {
    if (this.#state !== 'new' || this.#reserveBackground)
      throw new Error('Background reservation is closed');
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 64)
      throw new Error('Invalid background batch size');
    this.#reserveBackground = select;
    this.#reservedBatch = batchSize;
  }
  /** Exact job lookup for a durable obligation; no payload or diagnostics are exposed. */
  status(db: ReadDatabase, id: number): Row['state'] | undefined {
    return this.#queue.status(db, id);
  }

  wasLeaseExhausted(db: ReadDatabase, id: number, trigger: number): boolean {
    return this.#queue.wasLeaseExhausted(db, id, trigger);
  }
  historicalType(row: Pick<Row, 'type' | 'key' | 'payload'>) {
    return this.#queue.historicalType(row);
  }
  /** Schedule a registered absolute recurrence without postponing an existing wake-up. */
  enqueueAt(tx: DatabaseTransaction, input: Enqueue, at: number): number {
    if (!Number.isSafeInteger(at) || at < 0)
      throw new TypeError('Invalid schedule time');
    const pending = this.#queue.pending(tx, input.key);
    return this.#queue.enqueue(
      tx,
      input,
      this.#clock.now(),
      Math.min(at, pending?.runAfter ?? at),
    );
  }
  /** Schedule a relative delay in the worker's clock domain. */
  enqueueAfter(tx: DatabaseTransaction, input: Enqueue, delay: number): number {
    if (!Number.isSafeInteger(delay) || delay < 0)
      throw new TypeError('Invalid schedule delay');
    return this.enqueueAt(tx, input, this.#clock.now() + delay);
  }
  /** Move an unclaimed deadline in either direction. Running work rereads its basis. */
  replaceDeadline(tx: DatabaseTransaction, input: Enqueue, at: number): number {
    if (!Number.isSafeInteger(at) || at < 0)
      throw new TypeError('Invalid schedule time');
    return this.#queue.enqueue(tx, input, this.#clock.now(), at);
  }
  callDestination<T>(
    name: string,
    signal: AbortSignal,
    fn: (signal: AbortSignal) => T | PromiseLike<T>,
  ): Promise<T> {
    return this.#destinations.call(name, signal, fn);
  }
  unblock(tx: DatabaseTransaction, reason: string, delayMs = 0): void {
    this.#queue.unblock(tx, reason, delayMs);
  }
  /** A newer recipe basis can reselect the route; unrelated wakes preserve its pin. */
  waitsOnModelInput(tx: DatabaseTransaction, key: string) {
    return this.#queue.waitsOnModelInput(tx, key);
  }
  wakeChangedModelInput(
    tx: DatabaseTransaction,
    key: string,
    canonicalKey = key,
  ): void {
    this.#queue.wakeChangedModelInput(tx, key, canonicalKey);
  }
  wakeChangedModelRoute(tx: DatabaseTransaction, reason: string): void {
    this.#queue.unblock(tx, reason, 0, false, true);
  }
  /** Final wake for an owner whose identity cannot be reused. */
  retireWake(tx: DatabaseTransaction, reason: string): void {
    this.#queue.unblock(tx, reason, 0, true);
  }
  pruneRetiredWakes(tx: DatabaseTransaction, limit: number): boolean {
    return this.#queue.pruneRetiredWakes(tx, limit);
  }
  /** @internal Service-owned retention is the only absolute recurrence in this slice. */
  scheduleRetention(tx: DatabaseTransaction, at: number, seed = false): void {
    this.#queue.maintenance(tx, at, seed);
  }

  start(): void {
    if (this.#state !== 'new') throw new Error('Worker already started');
    this.#queue.recover();
    if (this.options.reportRegistrations)
      for (const type of this.#queue.registeredTypes())
        this.#log({ event: 'worker', outcome: 'registered', type });
    this.#state = 'running';
    this.#log({ event: 'worker', outcome: 'started' });
    this.#arm(this.#clock.now());
  }

  stop(): Promise<void> {
    if (this.#stopPromise) return this.#stopPromise;
    if (this.#state === 'failed')
      return Promise.reject(new Error('Job worker failed'));
    if (this.#state === 'new' || this.#state === 'stopped') {
      this.#state = 'stopped';
      return Promise.resolve();
    }
    this.#state = 'stopping';
    this.#log({ event: 'worker', outcome: 'draining' });
    this.#drainUntil = this.#clock.now() + this.tuning.drainMs;
    this.#stopPromise = new Promise((resolve, reject) => {
      this.#finishStop = resolve;
      this.#rejectStop = reject;
    });
    this.#arm(this.#clock.now());
    return this.#stopPromise;
  }

  #arm(at: number, replace = false): void {
    if (replace) {
      this.#cancelWake?.();
      this.#cancelWake = undefined;
      this.#wakeAt = Infinity;
    }
    at = Math.max(at, this.#busyUntil);
    if (
      (this.#state !== 'running' && this.#state !== 'stopping') ||
      at >= this.#wakeAt
    )
      return;
    this.#wakeAt = at;
    this.#cancelWake?.();
    this.#cancelWake = this.#clock.timer(
      Math.max(0, at - this.#clock.now()),
      () => {
        this.#wakeAt = Infinity;
        this.#cancelWake = undefined;
        try {
          this.#tick();
          this.#busyFailures = 0;
          this.#busyUntil = 0;
        } catch (error) {
          const delay = busyDelay(error, this.#busyFailures);
          if (delay === undefined) {
            this.#fatal();
            return;
          }
          this.#busyFailures++;
          this.#busyUntil = this.#clock.now() + delay;
          // A partially successful pump may already have scheduled an earlier wake.
          this.#arm(this.#busyUntil, true);
        }
      },
    );
  }

  /** Retry the bookkeeping transaction, never the handler or its provider call. */
  async #retryWrite(write: () => void): Promise<void> {
    for (
      let failures = 0;
      this.#state === 'running' || this.#state === 'stopping';
      failures++
    ) {
      try {
        write();
        return;
      } catch (error) {
        const delay = busyDelay(error, failures);
        if (delay === undefined) throw error;
        await new Promise<void>((resolve) => this.#clock.timer(delay, resolve));
      }
    }
  }

  #fatal(): void {
    if (this.#state === 'failed') return;
    this.#state = 'failed';
    this.#cancelWake?.();
    for (const active of this.#active.values()) active.abort.abort(canceled);
    this.#log({ event: 'worker', outcome: 'failed' });
    const error = new Error('Job worker failed');
    this.#rejectStop?.(error);
    if (this.options.onFatal) this.options.onFatal();
    else
      queueMicrotask(() => {
        throw error;
      });
  }

  #abort(active: Active, now: number, recover: boolean): void {
    if (active.abort.signal.aborted) return;
    if (recover && !active.completed)
      this.#queue.expire(active.claim, now, true);
    active.abortBy = now + this.tuning.abortGraceMs;
    active.abort.abort(canceled);
    // An already-runnable continuation need not reacquire a slot just to unwind.
    active.runnableAt = undefined;
    active.cycle?.resume();
    this.#arm(active.abortBy);
  }

  #tick(): void {
    let now = this.#clock.now();
    if (this.#state === 'stopping' && now >= this.#drainUntil) {
      this.#drainUntil = Infinity;
      for (const active of this.#active.values())
        this.#abort(active, now, false);
    }
    let next = this.#drainUntil;
    for (const active of this.#active.values()) {
      if (
        !active.abort.signal.aborted &&
        (now >= active.deadline ||
          (!active.completed && now >= active.claim.leaseExpiresAt))
      )
        this.#abort(active, now, true);
      if (active.abort.signal.aborted) {
        if (now >= active.abortBy) {
          this.#fatal();
          return;
        }
        next = Math.min(next, active.abortBy);
        continue;
      }
      next = Math.min(next, active.deadline);
      if (active.completed) continue;
      if (now >= active.renewAt) {
        const lease = this.#queue.renew(active.claim, now);
        if (lease === undefined) {
          this.#abort(active, now, true);
          next = Math.min(next, active.abortBy);
          continue;
        }
        active.claim.leaseExpiresAt = lease;
        active.renewAt = now + this.tuning.renewMs;
      }
      next = Math.min(next, active.renewAt, active.claim.leaseExpiresAt);
    }
    if (this.#state === 'stopping' && !this.#active.size) {
      this.#state = 'stopped';
      this.#cancelWake?.();
      this.#log({ event: 'worker', outcome: 'stopped' });
      this.#finishStop?.();
      return;
    }

    const rows =
      this.#state === 'running' && !this.#holding
        ? this.#queue.candidates()
        : [];
    // Each pump is bounded by currently free slots; jobs started here yield before finalization.
    for (const lane of ['shared', 'live'] as const) {
      while (this.#freeSlots(lane) > 0) {
        now = this.#clock.now();
        const candidates: Candidate[] = [];
        for (const active of this.#active.values()) {
          if (
            active.runnableAt !== undefined &&
            (lane === 'shared' || active.claim.priorityClass === 'live')
          )
            candidates.push({
              row: active.claim,
              at: active.runnableAt,
              active,
            });
        }
        for (const row of rows) {
          if (
            this.#active.has(row.key) ||
            (lane === 'live' && row.priorityClass !== 'live')
          )
            continue;
          const admission = this.#admission(row);
          if (!admission) continue;
          const at = due(row);
          if (at <= now) candidates.push({ row, at, admission });
          else next = Math.min(next, at);
        }
        const score = ({ row, at }: Candidate) =>
          priorityClasses.indexOf(row.priorityClass) * this.tuning.bandWidth +
          row.basePriority +
          Math.floor(Math.max(0, now - at) / this.tuning.agingStepMs);
        candidates.sort(
          (a, b) => score(b) - score(a) || a.at - b.at || a.row.id - b.row.id,
        );
        let first = candidates[0];
        if (!first) break;
        let yieldToReplay = false;
        if (
          first.row.priorityClass === 'background' &&
          this.#reserveBackground &&
          !candidates.some(({ row }) => row.priorityClass !== 'background')
        ) {
          const work = candidates.find(
            ({ row }) => this.#reserveBackground!(row) === 'work',
          );
          if (this.#reservedRemaining && work) {
            first = work;
            this.#reservedRemaining--;
          } else {
            this.#reservedRemaining = 0;
            this.#backgroundTurns = Math.min(4, this.#backgroundTurns + 1);
            if (this.#backgroundTurns === 4) {
              const replay = candidates.find(
                ({ row }) => this.#reserveBackground!(row) === 'replay',
              );
              if (replay || work) {
                first = (replay ?? work)!;
                this.#backgroundTurns = 0;
                this.#reservedRemaining =
                  this.#reservedBatch - (replay ? 0 : 1);
                yieldToReplay = !!replay;
              }
            }
          }
        }
        if (first.active) {
          first.active.slot = lane;
          first.active.runnableAt = undefined;
          first.active.cycle!.resume();
          first.active.cycle = undefined;
        } else {
          const active = this.#launch(
            first.row.id,
            now,
            lane,
            first.admission!,
          );
          next = Math.min(
            next,
            active.renewAt,
            active.deadline,
            active.claim.leaseExpiresAt,
          );
        }
        if (yieldToReplay) break;
      }
    }
    this.#arm(next);
  }

  #freeSlots(lane: Lane): number {
    const used = [...this.#active.values()].filter(
      (active) => active.slot === lane,
    ).length;
    return (
      (lane === 'live' ? this.tuning.liveSlots : this.tuning.sharedSlots) - used
    );
  }

  #admission(row: Row): Lane | undefined {
    const active = [...this.#active.values()];
    if (
      active.filter((job) => job.admission === 'shared').length <
      this.tuning.sharedAdmission
    )
      return 'shared';
    if (
      row.priorityClass === 'live' &&
      active.filter((job) => job.admission === 'live').length <
        this.tuning.liveAdmission
    )
      return 'live';
  }

  #launch(id: number, now: number, slot: Lane, admission: Lane): Active {
    const claim = this.#queue.claim(id, now);
    const active: Active = {
      claim,
      admission,
      slot,
      abort: new AbortController(),
      renewAt: now + this.tuning.renewMs,
      deadline: now + this.tuning.handlerMs,
      abortBy: Infinity,
      completed: false,
      calls: 0,
      cycle: undefined,
      runnableAt: undefined,
    };
    this.#active.set(claim.key, active);
    // Defer invocation until dispatch releases the writer and has assigned the other slots.
    void Promise.resolve()
      .then(() => this.#run(active))
      .catch(() => this.#fatal());
    return active;
  }

  async #call<T>(
    active: Active,
    destination: string,
    fn: (signal: AbortSignal) => T | PromiseLike<T>,
    timing?: DestinationCallTiming,
  ): Promise<T> {
    const signal = active.abort.signal;
    signal.throwIfAborted();
    if (
      active.completed ||
      (!active.slot && (!active.cycle || active.calls === 0))
    )
      throw new Error('Job cannot start a destination call');
    const now = this.#clock.now();
    if (
      timing &&
      (!Object.values(timing).every(
        (ms) => Number.isSafeInteger(ms) && ms > 0,
      ) ||
        timing.headroomMs <= timing.guardMs)
    )
      throw new RangeError('Invalid destination call timing');
    const grantBy = timing
      ? Math.min(now + timing.waitMs, active.deadline - timing.headroomMs)
      : undefined;
    if (grantBy !== undefined && grantBy <= now)
      throw new DestinationWaitElapsed(now + 1000);
    if (!active.cycle) {
      let resume!: () => void;
      const promise = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let settle!: () => void;
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      active.cycle = { promise, resume, settled, settle };
    }
    const cycle = active.cycle;
    active.calls++;
    active.slot = undefined;
    this.#arm(this.#clock.now());
    const expire = () => {
      if (signal.aborted) return;
      const now = this.#clock.now();
      const recover =
        !active.completed &&
        (this.#state === 'running' || now < this.#drainUntil);
      // Fence late provider results at the deadline even if SQLite is busy.
      this.#abort(active, now, false);
      if (recover)
        void this.#retryWrite(() =>
          this.#queue.expire(active.claim, this.#clock.now(), true),
        ).catch(() => this.#fatal());
    };
    let cancel = timing
      ? undefined
      : this.#clock.timer(this.tuning.destinationMs, expire);
    try {
      return await this.#destinations.call(
        destination,
        signal,
        (activeSignal) => {
          if (timing) cancel = this.#clock.timer(timing.guardMs, expire);
          return fn(activeSignal);
        },
        grantBy,
      );
    } finally {
      cancel?.();
      active.calls--;
      if (!active.calls) {
        cycle.settle();
        if (!signal.aborted) {
          active.runnableAt = this.#clock.now();
          this.#arm(active.runnableAt);
        }
      }
      await cycle.promise;
      signal.throwIfAborted();
    }
  }

  async #run(active: Active): Promise<void> {
    const { claim } = active;
    const signal = active.abort.signal;
    const dependencies: Parameters<
      NonNullable<JobContext['protectPublication']>
    >[0][] = [];
    const ctx: JobContext = Object.freeze({
      signal,
      job: Object.freeze({
        id: claim.id,
        key: claim.key,
        attemptId: claim.currentAttemptId,
        lastTriggerSeq: claim.lastTriggerSeq,
      }),
      read: <T>(fn: (db: ReadDatabase) => Synchronous<T>): T => {
        signal.throwIfAborted();
        if (!active.slot || active.completed)
          throw new Error('Job has no active read slot');
        return this.#queue.database.read(fn);
      },
      call: <T>(
        name: string,
        fn: (signal: AbortSignal) => T | PromiseLike<T>,
        timing?: DestinationCallTiming,
      ) => {
        const promise = this.#call(active, name, fn, timing);
        // Track even calls the handler neglects to await.
        void promise.catch(() => undefined);
        return promise;
      },
      protectPublication: (
        dependency: Parameters<
          NonNullable<JobContext['protectPublication']>
        >[0],
      ) => {
        dependencies.push(dependency);
      },
      commitIfCurrent: (...args: Parameters<JobContext['commitIfCurrent']>) => {
        const reject = () => {
          this.#log({
            event: 'commit',
            outcome: 'rejected-lease',
            jobId: claim.id,
            type: claim.type,
            key: claim.key,
            attemptId: claim.currentAttemptId,
          });
          return 'rejected-lease' as const;
        };
        if (signal.aborted || active.completed) return reject();
        const now = this.#clock.now();
        if (now >= active.deadline) {
          this.#abort(active, now, true);
          return reject();
        }
        if (!active.slot) throw new Error('Job has no active publication slot');
        const outcome = this.#queue.publish(
          claim,
          ...args,
          dependencies.length
            ? (db) => {
                for (const check of dependencies) {
                  const reason = check(db);
                  if (reason) return reason;
                }
              }
            : undefined,
        );
        if (outcome !== 'rejected-lease') active.completed = true;
        return outcome;
      },
    });
    let disposition: Disposition | void = undefined;
    let failed = false;
    try {
      signal.throwIfAborted();
      const definition = this.#queue.type(claim.type);
      const handler =
        claim.executionMode === 'reconcile'
          ? definition.reconcile!
          : definition.handler;
      disposition = await handler(ctx, this.#queue.payload(claim));
    } catch {
      failed = true;
    }
    // An unwinding handler may have detached I/O. Cancellation resumes handler code
    // but does not release its local key gate until those calls actually settle.
    const cycle = active.cycle;
    if (cycle) {
      await cycle.settled;
      await cycle.promise;
    }
    if (!signal.aborted && !active.completed) {
      await this.#retryWrite(() => {
        // A timer may have expired this attempt while finalization backed off.
        if (signal.aborted || active.completed) return;
        const now = this.#clock.now();
        if (now >= claim.leaseExpiresAt || now >= active.deadline)
          this.#queue.expire(claim, now, true);
        else this.#queue.finalize(claim, disposition, failed);
      });
    }
    active.slot = undefined;
    active.completed = true;
    this.#active.delete(claim.key);
    this.#arm(this.#clock.now());
  }
}
