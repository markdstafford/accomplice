import { createHash } from 'node:crypto';
import {
  aiInputBudgets,
  blockedCheck,
  checkSteps,
  connectionById,
  connectionsInUse,
  languageSettingsRow,
  recipes,
  releaseHeld,
  resolveCheck,
  selectModel,
  type BasisReference,
  type Connection,
  type FailureDiagnostics,
  type InvalidOutputReason,
  type Recipe,
  type Revision,
  type SelectedModel,
  type SessionObservation,
  type Task,
} from '@accomplice/ai';
import { and, eq, sql } from 'drizzle-orm';
import {
  modelInputKey,
  type Disposition,
  type DomainGuards,
  type JobContext,
  type JobEvent,
  type Jobs,
} from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { AiCheckRetries, type RetryReason } from './ai-check-retry.js';
import {
  connectionWait,
  type Admission,
  type ConnectionHealth,
} from './ai-connection-health.js';
import { DailyChecks, dailyLimitWait, type Timer } from './ai-daily-limit.js';
import { aiOff, EndpointHealth } from './ai-endpoint-health.js';
import {
  budget,
  budgetFor,
  inputWait,
  writeBudget,
  type Budget,
} from './ai-input-budget.js';
import type { CallRequest, DispatchIdentity, Inference } from './ai-jobs.js';
import { legacyModelSpendUncertain } from './ai-recover-dead.js';
import {
  abandonUsage,
  closeSend,
  inputOpen,
  possibleSends,
  type Delivery,
} from './ai-send-ledger.js';
import { SessionHealth } from './ai-session-health.js';

const hash = (input: unknown) =>
  createHash('sha256').update(JSON.stringify(input)).digest('base64url');

export function callBasis(
  job: JobContext['job'],
  task: Task,
  revisionId: string,
  inference: Inference | { kind: 'embedding'; inputs: string[] },
  fingerprint?: string,
  splitBasis?: string,
): BasisReference & { input: string } {
  const key = job.key.replace(
    /^attention\.unstructured\.background:/,
    'attention.unstructured:',
  );
  const logicalKey = modelInputKey(key);
  return {
    logicalKey,
    // The model belongs to the budget below, not to the question asked. Split
    // validation also depends on the exact captured window and witnesses.
    input: hash([task, logicalKey, splitBasis ?? null, inference]),
    id: hash([
      task,
      logicalKey,
      null,
      revisionId,
      fingerprint ?? null,
      inference,
    ]),
  };
}

/** What the owner reads about a question that may not be asked again. */
const stopReasons = {
  'budget-held': 'attempts-used-up',
  'request-rejected': 'rejected',
  refusal: 'refusal',
  truncated: 'truncated',
  empty: 'unreadable',
  'schema-mismatch': 'unreadable',
} as const satisfies Record<NonNullable<Budget['stop']>, RetryReason>;

/**
 * Decides whether work may use a connection, and records what each call
 * proved. Every rule about one question lives here. What a kind of connection
 * needs to stay healthy lives in its `ConnectionHealth`.
 */
export class AiRuntime {
  readonly #unsettled = new Map<string, number>();
  readonly retries: AiCheckRetries;
  readonly endpoints: EndpointHealth;
  readonly daily: DailyChecks;
  readonly #sessions: SessionHealth;
  constructor(
    private readonly jobs: Jobs,
    database: ApplicationDatabase,
    readonly now = Date.now,
    /** A caller in this process still waits for this send. */
    private readonly owned: (callId: string) => boolean = () => false,
    connectionsChanged: (tx: DatabaseTransaction) => void = () => {},
    timer?: Timer,
  ) {
    this.daily = new DailyChecks(now, {
      database,
      wake: (tx) => {
        jobs.unblock(tx, dailyLimitWait);
        jobs.wakeModelWork(tx);
        this.retries.wakeAll(tx);
      },
      timer,
    });
    this.retries = new AiCheckRetries(jobs, now, {
      storageBlocked: (id) => this.#unsettled.has(id),
      settleUnowned: (tx, id) => this.settleUnowned(tx, id),
      capacity: (db, connection) => {
        const trial = this.#health(connection).trial(connection);
        if (!trial && this.#waiting(db, connection)) return;
        // Released now, a check would only wait for the day instead.
        if (!this.daily.hasRoom(db)) return;
        return trial
          ? { rows: 1, last: trial.suspects }
          : { rows: 2, last: [] };
      },
    });
    this.endpoints = new EndpointHealth(jobs, this.retries, now, (id) =>
      this.#unsettled.has(id),
    );
    this.#sessions = new SessionHealth(
      jobs,
      this.retries,
      now,
      connectionsChanged,
    );
  }

  #health({ endpointId }: Connection): ConnectionHealth {
    return endpointId === null ? this.#sessions : this.endpoints;
  }
  #waiting(db: ReadDatabase, connection: Connection) {
    return this.#health(connection).waiting(db, connection);
  }

  /** Hold a connection until a result it returned is saved. */
  failClosed(connectionId: string) {
    if (!this.#unsettled.has(connectionId))
      this.#unsettled.set(connectionId, this.now());
  }
  storageDestinations() {
    return [...this.#unsettled.keys()];
  }
  storageSince(connectionId: string) {
    return this.#unsettled.get(connectionId);
  }
  storageRecovered(connectionId: string) {
    this.#unsettled.delete(connectionId);
  }

  /** Save why this check waits for its connection, or for a send of its own. */
  park(
    tx: DatabaseTransaction,
    request: DispatchIdentity,
    connectionId: string,
    blocked: string,
  ) {
    const connection = connectionById(tx.db, connectionId);
    if (!connection) return;
    if (this.#abandoned(tx.db, connection.id))
      this.retries.wake(tx, connection.id);
    const { basis } = request;
    const own = basis && blocked === inputWait(basis.logicalKey);
    const reason = !own
      ? this.#waiting(tx.db, connection)
      : basis.input && inputOpen(tx.db, basis.input)
        ? 'send-unknown'
        : undefined;
    if (!reason) {
      const stop =
        own &&
        this.#spent(tx.db, basis, {
          key: request.job.key,
          revisionId: request.revisionId,
        });
      if (stop) this.retries.spent(tx, basis, stop);
      return;
    }
    return this.retries.parkBeforeSend(
      tx,
      request,
      connection.id,
      String(connection.activeBinding),
      this.#health(connection).generation(tx.db, connection),
      reason,
    );
  }

  /** A result came back but could not be saved. Record it as unknown. */
  recoverSettlement(
    tx: DatabaseTransaction,
    request: DispatchIdentity,
    admission: Admission,
    revision: Revision,
  ) {
    this.#returnReservation(tx, admission);
    closeSend(tx, request.id);
    this.retries.finish(tx, request, { kind: 'unanswered', reason: 'storage' });
    this.#health(admission.target.connection).unsaved(
      tx,
      admission,
      request,
      revision,
    );
  }
  #returnReservation(tx: DatabaseTransaction, { basis, mode }: Admission) {
    const prior = basis && budget(tx.db, basis.id);
    if (prior && mode !== 'next-day')
      writeBudget(tx, {
        ...prior,
        reservations: Math.max(0, prior.reservations - 1),
      });
  }

  /** Record how a send ended. One that never left gives its place back. */
  closeSend(tx: DatabaseTransaction, id: string, delivery: Delivery) {
    closeSend(tx, id, delivery);
    if (delivery.handoff === 'not-sent') this.daily.reconcile(tx);
  }

  /** The permit was never used, so nothing was sent. */
  withdrawn(
    tx: DatabaseTransaction,
    request: CallRequest,
    admission: Admission,
    unavailable: boolean,
  ) {
    this.#returnReservation(tx, admission);
    this.closeSend(tx, request.id, { handoff: 'not-sent' });
    this.retries.unused(tx, request);
    this.#health(admission.target.connection).withdrawn(
      tx,
      admission,
      request.id,
      unavailable,
    );
  }

  /** The caller stopped waiting. The provider may still have the request. */
  interrupted(
    tx: DatabaseTransaction,
    request: CallRequest,
    admission: Admission,
  ) {
    closeSend(tx, request.id);
    this.retries.interrupted(tx, request);
    this.#health(admission.target.connection).interrupted(
      tx,
      admission.target.connection,
    );
  }

  #abandoned(db: ReadDatabase, connectionId: string) {
    return possibleSends(db, connectionId).some(({ id }) => !this.owned(id));
  }
  /** Close sends whose caller is gone. Their answers will never arrive. */
  settleUnowned(tx: DatabaseTransaction, connectionId?: string) {
    const connections = new Set<string>();
    for (const send of possibleSends(tx.db, connectionId)) {
      if (this.owned(send.id)) continue;
      closeSend(tx, send.id);
      abandonUsage(tx, send.id, this.now());
      connections.add(send.connectionId);
    }
    for (const id of connections) {
      const connection = connectionById(tx.db, id)!;
      this.#health(connection).interrupted(tx, connection);
      this.jobs.unblock(tx, connectionWait(id));
    }
  }

  /** What each step uses now, to compare after an edit. */
  choices(db: ReadDatabase) {
    return new Map(
      recipes.map((recipe) => {
        const { selected } = resolveCheck(db, recipe);
        return [
          recipe,
          {
            revision: selected?.revision.id,
            binding: selected?.connection.activeBinding,
            connection: selected?.connection.id,
          },
        ] as const;
      }),
    );
  }

  /** Follow every connection an edit may have changed. */
  edit<T>(tx: DatabaseTransaction, write: () => T): T {
    const connections = connectionsInUse(tx.db);
    const choices = this.choices(tx.db);
    const result = write();
    for (const before of connections)
      this.#health(before).changed(
        tx,
        before,
        connectionById(tx.db, before.id)!,
      );
    this.choicesChanged(tx, choices);
    this.daily.reconcile(tx);
    return result;
  }
  /** The owner asked to try now, and the look at the connection is saved. */
  rechecked(tx: DatabaseTransaction, connectionId: string) {
    this.retries.retryLimited(tx, connectionId);
    const connection = connectionById(tx.db, connectionId);
    if (connection) this.endpoints.rechecked(tx, connection);
  }
  /** Save what a look at a signed-in account found. */
  observed(
    tx: DatabaseTransaction,
    seen: { id: string; generation: number; value: SessionObservation },
  ) {
    this.#sessions.observed(tx, seen.id, seen.generation, seen.value);
  }

  /** Let work move to the model its step uses after an edit. */
  choicesChanged(
    tx: DatabaseTransaction,
    before: ReturnType<AiRuntime['choices']>,
  ) {
    const after = this.choices(tx.db);
    this.jobs.wakeModelWork(tx);
    const retired: { recipe: Recipe; revision: string }[] = [];
    for (const recipe of recipes) {
      const prior = before.get(recipe)!;
      const next = after.get(recipe)!;
      if (prior.revision && prior.revision !== next.revision)
        retired.push({ recipe, revision: prior.revision });
      if (prior.revision === next.revision && prior.binding === next.binding)
        continue;
      this.jobs.unblock(tx, blockedCheck(recipe));
      if (prior.connection && prior.connection !== next.connection)
        this.jobs.unblock(tx, connectionWait(prior.connection));
    }
    if (languageSettingsRow(tx.db).enabled) this.jobs.unblock(tx, aiOff);
    const waiting = this.retries.follow(tx);
    this.retries.wakeAll(tx);
    if (!retired.length) return;
    const stopped = new Set(
      retired.flatMap(({ recipe, revision }) =>
        tx.db
          .select({ logicalKey: aiInputBudgets.logicalKey })
          .from(aiInputBudgets)
          .where(
            and(
              eq(aiInputBudgets.task, checkSteps[recipe].task),
              eq(aiInputBudgets.revisionId, revision),
            ),
          )
          .all()
          .map(({ logicalKey }) => logicalKey),
      ),
    );
    for (const key of stopped)
      if (!waiting.has(key))
        this.jobs.wakeChangedModelRoute(tx, inputWait(key));
    // A job held only by uncertain legacy spend has no budget row to find it
    // by. The hold is scoped to the retired revision, so let it reselect.
    const held = tx.db.all<{ reason: string }>(sql`
      SELECT DISTINCT blocked_reason AS reason FROM jobs
      WHERE state = 'blocked' AND blocked_reason LIKE ${inputWait('') + '%'}
        AND NOT EXISTS (
          SELECT 1 FROM ai_input_budgets b
          WHERE ${inputWait('')} || b.logical_key = jobs.blocked_reason
        )
        AND NOT EXISTS (
          SELECT 1 FROM ai_check_retry r
          WHERE r.state <> 'inline' AND ${inputWait('')} || r.logical_key = jobs.blocked_reason
        )
    `);
    for (const { reason } of held) this.jobs.wakeChangedModelRoute(tx, reason);
  }

  /** Why this work may not use the connection now. */
  block(
    db: ReadDatabase,
    { connection }: SelectedModel,
    basis?: BasisReference & { input?: string },
    history?: { key: string; revisionId: string },
  ) {
    const retry = this.retries.basis(db, basis);
    // One saved check at a time may try a connection that has recovered.
    const trying =
      this.#health(connection).trial(connection) &&
      (!basis?.input || retry?.batch);
    if (
      this.#unsettled.has(connection.id) ||
      (this.#waiting(db, connection) && !trying) ||
      this.#abandoned(db, connection.id)
    )
      return connectionWait(connection.id);
    if (basis) {
      const waiting = this.retries.block(db, basis);
      if (waiting) return waiting;
      if (
        (basis.input && inputOpen(db, basis.input)) ||
        this.#spent(db, basis, history)
      )
        return inputWait(basis.logicalKey);
    }
  }
  /** Why this model may not be asked the question again. */
  #spent(
    db: ReadDatabase,
    basis: BasisReference & { input?: string },
    history?: { key: string; revisionId: string },
  ): RetryReason | undefined {
    const prior = budget(db, basis.id);
    if (prior?.stop) return stopReasons[prior.stop];
    const spent = prior
      ? prior.reservations >= 2 &&
        this.retries.basis(db, basis)?.mode !== 'next-day'
      : history &&
        legacyModelSpendUncertain(db, history.key, history.revisionId);
    if (spent) return 'attempts-used-up';
  }
  /** The provider keeps refusing questions, so only a few may be open. */
  full(db: ReadDatabase, { connection }: SelectedModel, inFlight: number) {
    return this.#health(connection).full(db, connection, inFlight);
  }

  reserve(
    tx: DatabaseTransaction,
    request: CallRequest,
    target: SelectedModel,
  ): Admission {
    const { connection } = target;
    const health = this.#health(connection);
    const binding = String(connection.activeBinding);
    const generation = health.generation(tx.db, connection);
    const { basis } = request;
    const limited = this.retries.limitedBefore(tx.db, basis, binding, (send) =>
      health.worksSince(tx.db, connection, send),
    );
    const retry = this.retries.start(
      tx,
      request,
      connection.id,
      binding,
      generation,
    );
    let repeat = false;
    if (basis) {
      const prior = budgetFor(tx.db, basis, request);
      const recovered = prior.recoveryBinding === binding;
      repeat =
        recovered &&
        prior.recoveryGeneration !== null &&
        prior.recoveryGeneration <= generation;
      writeBudget(tx, {
        ...prior,
        jobKey: request.job.key,
        reservations: prior.reservations + (retry?.mode === 'next-day' ? 0 : 1),
        stop: null,
        recoveryBinding: recovered ? binding : null,
        recoveryGeneration: recovered ? prior.recoveryGeneration : null,
      });
    }
    health.begin(tx, connection, request.id);
    return {
      target,
      binding,
      generation,
      basis,
      repeat,
      ...(limited && { limited }),
      ...(retry && {
        mode: retry.mode,
        sentAt: retry.sentAt,
        ...(retry.diagnostic && { diagnostic: retry.diagnostic }),
      }),
    };
  }

  settle(
    tx: DatabaseTransaction,
    admission: Admission,
    request: CallRequest,
    revision: Revision,
    now: number,
    outcome: {
      usable: boolean;
      failure?: FailureDiagnostics | undefined;
      invalid?: InvalidOutputReason | undefined;
      obsolete?: boolean;
      review?: boolean | undefined;
    },
  ) {
    const { target, basis } = admission;
    const { connection } = target;
    const health = this.#health(connection);
    let failure = outcome.failure;
    let repeat = false;
    const active = selectModel(tx.db, revision)?.connection;
    const sameBinding =
      !!active && String(active.activeBinding) === admission.binding;
    const current =
      sameBinding && health.generation(tx.db, active) === admission.generation;
    const prior = basis && budget(tx.db, basis.id);
    if (failure?.failureClass === 'provider-rejected' && admission.repeat) {
      failure = { ...failure, failureClass: 'request-rejected' };
      repeat = true;
    }
    const tooLong = failure?.inferenceFailure === 'input-too-long';
    const unanswered =
      failure?.failureClass === 'network' ||
      failure?.failureClass === 'server-error';
    // A provider failure still counts in usage, never as an answered reservation.
    if (prior) {
      if (failure && admission.mode !== 'next-day')
        prior.reservations = Math.max(0, prior.reservations - 1);
      if (failure?.failureClass === 'request-rejected' && !tooLong)
        prior.stop = 'request-rejected';
      else if (
        outcome.invalid &&
        (outcome.invalid === 'truncated' || admission.mode === 'next-day')
      )
        prior.stop = outcome.invalid;
      writeBudget(tx, prior);
    }
    let reason = prior?.stop && basis ? inputWait(basis.logicalKey) : undefined;
    if (outcome.obsolete) {
      this.retries.finish(tx, request, { kind: 'retired' });
    } else if (outcome.usable) {
      this.retries.finish(tx, request, { kind: 'ready' });
      // It was held back and works now, so the limit was not about the check.
      if (admission.limited === 'scheduled')
        this.retries.retryLimited(tx, connection.id);
      if (current) health.answered(tx, admission);
    } else if (unanswered) {
      const timeout = failure?.inferenceFailure === 'timeout';
      const diagnostic =
        timeout && current && !admission.diagnostic
          ? health.diagnose(tx, admission, request, now)
          : undefined;
      this.retries.finish(tx, request, {
        kind: 'unanswered',
        reason: outcome.review
          ? 'send-unknown'
          : timeout
            ? 'timeout'
            : 'connection',
        ...(diagnostic && { diagnostic }),
      });
      if (basis) reason = inputWait(basis.logicalKey);
    } else if (tooLong || failure?.failureClass === 'request-rejected') {
      this.retries.finish(tx, request, {
        kind: 'stopped',
        reason: tooLong ? 'input-too-long' : 'rejected',
      });
      if (basis) reason = inputWait(basis.logicalKey);
    } else if (outcome.invalid) {
      const reasonCode = stopReasons[outcome.invalid];
      const kind =
        outcome.invalid === 'truncated' || admission.mode === 'next-day'
          ? 'stopped'
          : reasonCode === 'unreadable' &&
              (admission.mode === 'initial' || admission.mode === undefined) &&
              (prior?.reservations ?? 0) < 2
            ? 'repair'
            : 'next-day';
      this.retries.finish(tx, request, { kind, reason: reasonCode });
      if (kind !== 'repair' && basis) reason = inputWait(basis.logicalKey);
    } else if (failure?.failureClass === 'configuration') {
      this.retries.finish(tx, request, { kind: 'stopped', reason: 'settings' });
    } else if (failure) {
      this.retries.finish(tx, request, {
        kind: 'provider',
        repeated: !!admission.limited,
        reason:
          failure.failureClass === 'unauthorized'
            ? 'key'
            : failure.failureClass === 'quota' ||
                failure.failureClass === 'rate-limited'
              ? failure.failureClass
              : 'rejected',
      });
    } else this.retries.finish(tx, request, { kind: 'retired' });
    const stopped = health.settle(tx, {
      admission,
      request,
      revision,
      now,
      usable: outcome.usable,
      failure,
      review: !!outcome.review,
      sameBinding,
    });
    if (stopped && !outcome.usable && !outcome.obsolete)
      reason = connectionWait(connection.id);
    return { failure, repeat, reason };
  }

  register(
    run: (
      ctx: JobContext,
      request: CallRequest,
      guards: DomainGuards,
    ) => Promise<void | Disposition>,
    log?: (event: JobEvent) => void,
  ) {
    // First, so that the retries below find these questions free again.
    this.jobs.registerRecovery((tx) => {
      releaseHeld(tx.db);
      this.settleUnowned(tx);
    });
    this.retries.register();
    this.endpoints.register(run);
    this.jobs.registerRecovery((tx) => {
      this.endpoints.recover(tx);
      // The fail-closed set does not survive a restart, and a guard can park
      // work without a committed pause. Without a pause nothing will wake
      // these waits, so release them once here.
      const paused = new Set(
        connectionsInUse(tx.db)
          .filter((connection) => this.#waiting(tx.db, connection))
          .map(({ id }) => connectionWait(id)),
      );
      const waits = (prefix: string) =>
        tx.db.all<{ reason: string }>(sql`
          SELECT DISTINCT blocked_reason AS reason FROM jobs
          WHERE state = 'blocked' AND blocked_reason LIKE ${prefix + '%'}
        `);
      for (const { reason } of waits(connectionWait('')))
        if (!paused.has(reason)) this.jobs.unblock(tx, reason);
      for (const { reason } of waits('ai-input-in-flight:'))
        this.jobs.retireWake(tx, reason);
      for (const { reason } of waits('ai-rejection-capacity:'))
        this.jobs.unblock(tx, reason);
      this.daily.start(tx, log);
    });
  }
}
