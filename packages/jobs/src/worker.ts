import {
  assertSynchronousCallback,
  WriterGateContention,
} from '@accomplice/store';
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
  type DestinationReservation,
} from './destinations.js';
import {
  compareModelRank,
  type ModelRank,
  type ReadyModelWork,
} from './ready-model-work.js';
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
  reservation?: { name: string; permit: DestinationReservation };
  ranked?: true;
  destination?: string;
  handedOff?: true;
  admission: Lane;
  slot: Lane | undefined;
  abort: AbortController;
  renewAt: number;
  deadline: number;
  abortBy: number;
  completed: boolean;
  finalizing?: true;
  expiry?: Promise<void>;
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
  #modelWork?: ReadyModelWork;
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
  orderModelWork(policy: ReadyModelWork): void {
    if (this.#state !== 'new' || this.#modelWork)
      throw new Error('Model ordering registration is closed');
    this.#modelWork = policy;
    if (policy.retire)
      this.#queue.modelRetired = (tx, row) => policy.retire!(tx, row);
  }

  readonly #wakeForModelWork = () => this.#arm(this.#clock.now());

  /** A committed readiness change can affect a pending row without unblocking it. */
  wakeModelWork(tx: DatabaseTransaction): void {
    if (this.#modelWork)
      this.#queue.database.afterCommit(tx, this.#wakeForModelWork);
  }

  #destinationReadiness() {
    const ready = new Map<string, boolean>();
    return (destination: string) => {
      let available = ready.get(destination);
      if (available === undefined) {
        available =
          this.#destinations.readyAt(destination) <= this.#clock.now();
        ready.set(destination, available);
      }
      return available;
    };
  }

  #unsent() {
    return [...this.#active.values()].filter(
      ({ completed, handedOff, abort }) =>
        !completed && !handedOff && !abort.signal.aborted,
    );
  }

  /** Read current contenders just before a provider send, without advancing clocks. */
  modelTurn(
    db: ReadDatabase,
    job: JobContext['job'],
    destination: string,
  ): boolean {
    const active = this.#active.get(job.key);
    if (!active || !this.#modelWork) return true;
    if (!active.ranked) return !this.#modelWork.optedIn?.(active.claim);
    const now = this.#clock.now();
    const destinationReady = this.#destinationReadiness();
    const rows = this.#modelWork.sendDebounceTypes
      ? this.#queue.sendCandidates(db, now, this.#modelWork.sendDebounceTypes)
      : this.#queue.candidates(db);
    const unsent = this.#unsent().filter((other) => other !== active);
    const preparing = unsent
      .filter((other) => other.destination === destination)
      .map(({ claim }) => claim);
    const { ranks } = this.#modelWork.snapshot(
      db,
      [...rows, ...unsent.map(({ claim }) => claim), active.claim],
      now,
      destinationReady,
      { id: job.id },
    );
    const own = ranks.get(job.id);
    if (!own || own.destination !== destination) return false;
    return ![
      ...rows.filter((row) => !this.#active.has(row.key)),
      ...preparing,
    ].some((row) => {
      if (due(row) > now) return false;
      const other = ranks.get(row.id);
      // The current reservation can yield to a same-destination contender.
      // It can't make room on a different, busy connection.
      return (
        !!other &&
        (other.destination === destination ||
          (other.address === own.address &&
            (!other.destination || destinationReady(other.destination)))) &&
        (compareModelRank(other, own) ||
          due(row) - due(active.claim) ||
          row.id - job.id) < 0
      );
    });
  }

  modelSent(job: JobContext['job']): void {
    const active = this.#active.get(job.key);
    if (active?.claim.currentAttemptId === job.attemptId)
      active.handedOff = true;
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
  waitsOnModelInput(tx: DatabaseTransaction, key: string) {
    return this.#queue.waitsOnModelInput(tx, key);
  }
  /** A newer recipe basis can reselect the route; unrelated wakes preserve its pin. */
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
          const delay =
            error instanceof WriterGateContention
              ? busyDelays.at(-1)
              : busyDelay(error, this.#busyFailures);
          if (delay === undefined) {
            this.#fatal();
            return;
          }
          if (!(error instanceof WriterGateContention)) this.#busyFailures++;
          this.#busyUntil = this.#clock.now() + delay;
          // A partially successful pump may already have scheduled an earlier wake.
          this.#arm(this.#busyUntil, true);
        }
      },
    );
  }

  /** Retry safe writes at the capped cadence while this worker can drain. */
  async #retryWrite(write: () => void, deferred?: () => void): Promise<void> {
    let contention = 0;
    let busy = 0;
    for (
      ;
      this.#state === 'running' ||
      (this.#state === 'stopping' && this.#clock.now() < this.#drainUntil);
    ) {
      try {
        write();
        return;
      } catch (error) {
        const delay =
          error instanceof WriterGateContention
            ? busyDelays[Math.min(contention++, busyDelays.length - 1)]
            : busyDelay(error, busy++);
        if (delay === undefined) throw error;
        deferred?.();
        deferred = undefined;
        await new Promise<void>((resolve) => this.#clock.timer(delay, resolve));
      }
    }
  }

  #fatal(): void {
    if (this.#state === 'failed') return;
    this.#state = 'failed';
    this.#cancelWake?.();
    for (const active of this.#active.values()) {
      active.reservation?.permit.release();
      active.abort.abort(canceled);
    }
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
    active.abortBy = now + this.tuning.abortGraceMs;
    active.reservation?.permit.release();
    active.abort.abort(canceled);
    // An already-runnable continuation need not reacquire a slot just to unwind.
    active.runnableAt = undefined;
    active.cycle?.resume();
    this.#arm(active.abortBy);
    if (recover && !active.completed)
      active.expiry = this.#retryWrite(() =>
        this.#queue.expire(active.claim, this.#clock.now(), true),
      ).catch(() => this.#fatal());
  }

  #tick(): void {
    let now = this.#clock.now();
    const drained = this.#state === 'stopping' && now >= this.#drainUntil;
    if (drained) {
      for (const active of this.#active.values())
        this.#abort(active, now, false);
    }
    let next = drained ? Infinity : this.#drainUntil;
    for (const active of this.#active.values()) {
      if (active.finalizing) continue;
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
      const policy = this.#queue.database.read((db) =>
        this.#modelWork?.snapshot(db, [], now),
      );
      policy?.checkpoint?.();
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
    const policy =
      this.#state === 'running' && !this.#holding && this.#modelWork
        ? this.#queue.database.read((db) =>
            this.#modelWork!.snapshot(
              db,
              [...rows, ...this.#unsent().map(({ claim }) => claim)],
              now,
              this.#destinationReadiness(),
            ),
          )
        : undefined;
    policy?.checkpoint?.();
    next = Math.min(next, policy?.checkpointAt ?? Infinity);
    // Each pump is bounded by currently free slots; jobs started here yield before finalization.
    for (const lane of ['shared', 'live'] as const) {
      while (this.#freeSlots(lane) > 0) {
        now = this.#clock.now();
        let candidates: Candidate[] = [];
        const bookkeeping: Candidate[] = [];
        const capacity = new Map<string, number>();
        let shared = 0,
          live = 0;
        for (const active of this.#active.values()) {
          if (active.admission === 'shared') shared++;
          else live++;
        }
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
          const admission =
            shared < this.tuning.sharedAdmission
              ? 'shared'
              : row.priorityClass === 'live' && live < this.tuning.liveAdmission
                ? 'live'
                : undefined;
          if (!admission) continue;
          const at = due(row);
          const rank = policy?.ranks.get(row.id);
          if (rank === null) continue;
          let destinationAt = 0;
          if (rank?.destination) {
            const cached = capacity.get(rank.destination);
            destinationAt =
              cached ?? this.#destinations.readyAt(rank.destination);
            if (cached === undefined)
              capacity.set(rank.destination, destinationAt);
          }
          const readyAt = Math.max(at, destinationAt);
          if (readyAt <= now) {
            // Disabled/held/unconfigured work may record why it cannot run,
            // but it is not a ready model bid and must not borrow ordinary age.
            const pick =
              !rank && this.#modelWork?.optedIn?.(row)
                ? bookkeeping
                : candidates;
            pick.push({ row, at, admission });
          } else next = Math.min(next, readyAt);
        }
        if (!candidates.length) candidates = bookkeeping;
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
        let reservedPick = false;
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
            reservedPick = true;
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
                reservedPick = true;
                this.#backgroundTurns = 0;
                this.#reservedRemaining =
                  this.#reservedBatch - (replay ? 0 : 1);
                yieldToReplay = !!replay;
              }
            }
          }
        }
        // Legacy head wins the place; only then choose the model work for it.
        const ranked = (candidate: Candidate) =>
          candidate.active
            ? undefined
            : (policy?.ranks.get(candidate.row.id) ?? undefined);
        if (!reservedPick && ranked(first)) {
          let best: ModelRank = ranked(first)!;
          for (const candidate of candidates) {
            const rank = ranked(candidate);
            if (
              rank &&
              (compareModelRank(rank, best) ||
                candidate.at - first.at ||
                candidate.row.id - first.row.id) < 0
            ) {
              first = candidate;
              best = rank;
            }
          }
        }
        if (first.active) {
          first.active.slot = lane;
          first.active.runnableAt = undefined;
          first.active.cycle!.resume();
          first.active.cycle = undefined;
        } else {
          const name = ranked(first)?.destination;
          const permit =
            name &&
            this.#destinations.reserve(name, () =>
              this.#arm(this.#clock.now()),
            );
          if (name && !permit) break;
          const active = this.#launch(
            first.row.id,
            now,
            lane,
            first.admission!,
            permit && name ? { name, permit } : undefined,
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

  #launch(
    id: number,
    now: number,
    slot: Lane,
    admission: Lane,
    reservation?: Active['reservation'],
  ): Active {
    let claim: Claim;
    try {
      claim = this.#queue.claim(id, now);
    } catch (error) {
      reservation?.permit.release();
      throw error;
    }
    const active: Active = {
      claim,
      ...(reservation && {
        reservation,
        destination: reservation.name,
        ranked: true as const,
      }),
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
    if (!active.ranked && this.#modelWork?.optedIn?.(active.claim))
      throw new DestinationWaitElapsed(now + 1000);
    let permit: DestinationReservation | undefined;
    if (active.ranked) {
      const saved = active.reservation;
      delete active.reservation;
      if (saved?.name === destination) permit = saved.permit;
      else if (saved) {
        saved.permit.release();
        throw new DestinationWaitElapsed(now + 1);
      } else
        permit = this.#destinations.reserve(destination, () =>
          this.#arm(this.#clock.now()),
        );
      if (!permit)
        throw new DestinationWaitElapsed(
          Math.max(
            now + 1,
            Math.min(now + 1000, this.#destinations.readyAt(destination)),
          ),
        );
    }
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
      this.#abort(active, now, recover);
    };
    let cancel = timing
      ? undefined
      : this.#clock.timer(this.tuning.destinationMs, expire);
    try {
      const call = (activeSignal: AbortSignal) => {
        if (timing) cancel = this.#clock.timer(timing.guardMs, expire);
        return fn(activeSignal);
      };
      return await (permit
        ? permit.call(signal, call)
        : this.#destinations.call(destination, signal, call, grantBy));
    } finally {
      permit?.release();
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
    let pendingPublication:
      (() => ReturnType<JobContext['commitIfCurrent']>) | undefined;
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
        const [guards, write] = args;
        let started = false;
        const publish = () =>
          this.#queue.publish(
            claim,
            guards,
            (tx, options) => {
              started = true;
              pendingPublication = undefined;
              assertSynchronousCallback(write);
              return write(tx, options);
            },
            dependencies.length
              ? (db) => {
                  for (const check of dependencies) {
                    const reason = check(db);
                    if (reason) return reason;
                  }
                }
              : undefined,
          );
        try {
          const outcome = publish();
          if (outcome !== 'rejected-lease') active.completed = true;
          return outcome;
        } catch (error) {
          // Preserve the unstarted publication, not the handler that prepared it.
          if (!started && error instanceof WriterGateContention)
            pendingPublication = publish;
          throw error;
        }
      },
    });
    let disposition: Disposition | void = undefined;
    let failed = false;
    let contended = false;
    try {
      signal.throwIfAborted();
      const definition = this.#queue.type(claim.type);
      const handler =
        claim.executionMode === 'reconcile'
          ? definition.reconcile!
          : definition.handler;
      disposition = await handler(ctx, this.#queue.payload(claim));
    } catch (error) {
      contended = error instanceof WriterGateContention;
      failed = !contended;
    }
    // An unwinding handler may have detached I/O. Cancellation resumes handler code
    // but does not release its local key gate until those calls actually settle.
    active.reservation?.permit.release();
    delete active.reservation;
    const cycle = active.cycle;
    if (cycle) {
      await cycle.settled;
      await cycle.promise;
    }
    // The handler and its I/O have unwound. Keep the key tracked, without
    // occupying a lane or applying the abort grace to a bookkeeping retry.
    active.finalizing = true;
    const deferred = () => {
      active.slot = undefined;
      this.#arm(this.#clock.now());
    };
    if (active.expiry) {
      deferred();
      await active.expiry;
    } else if (!signal.aborted && !active.completed) {
      await this.#retryWrite(() => {
        if (signal.aborted || active.completed) return;
        let now = this.#clock.now();
        if (now < claim.leaseExpiresAt && now < active.deadline) {
          if (pendingPublication && contended) {
            try {
              if (pendingPublication() !== 'rejected-lease') return;
            } catch (error) {
              if (error instanceof WriterGateContention) throw error;
              // A domain error in the deferred callback is still a handler
              // failure. Only bookkeeping failures reach the worker fatal path.
              pendingPublication = undefined;
              contended = false;
              failed = true;
              now = this.#clock.now();
            }
          }
          if (
            !contended &&
            now < claim.leaseExpiresAt &&
            now < active.deadline
          ) {
            this.#queue.finalize(claim, disposition, failed);
            return;
          }
        }
        this.#queue.expire(claim, now, true);
      }, deferred);
    }
    active.slot = undefined;
    active.completed = true;
    this.#active.delete(claim.key);
    this.#arm(this.#clock.now());
  }
}
