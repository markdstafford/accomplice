import { randomUUID } from 'node:crypto';
import {
  aiEndpointRuntime,
  connectionForEndpoint,
  languageSettingsRow,
  recipes,
  resolveCheck,
  revisionById,
  selectModel,
  type Connection,
  type Endpoint,
  type FailureDiagnostics,
  type Revision,
  type SelectedModel,
  type Task,
} from '@accomplice/ai';
import { and, eq, sql } from 'drizzle-orm';
import {
  blocked,
  defer,
  type Disposition,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import {
  connectionWait,
  type Admission,
  type ConnectionHealth,
  type Settled,
} from './ai-connection-health.js';
import type { AiCheckRetries, RetryReason } from './ai-check-retry.js';
import {
  budget,
  budgetFor,
  inputWait,
  writeBudget,
} from './ai-input-budget.js';
import type { CallRequest, Inference } from './ai-jobs.js';
import { aiTimeoutDiagnostics } from './schema/ai-check-retry.js';

/** A model reached over HTTPS with the owner's key. */
type ApiModel = SelectedModel & { endpoint: Endpoint };
const apiModel = (selected: SelectedModel | undefined): ApiModel | undefined =>
  selected?.endpoint && selected.connection.activeBinding !== null
    ? { ...selected, endpoint: selected.endpoint }
    : undefined;
const savedModel = (db: ReadDatabase, revision: Revision) =>
  apiModel(selectModel(db, revision));
type Runtime = typeof aiEndpointRuntime.$inferSelect;
type Operation = Runtime['operation'];
const probeType = 'ai.endpoint.probe';
const probeKey = (id: string) => probeType + ':' + id;
export const diagnosticType = 'ai.timeout.diagnostic';
const diagnosticKey = (id: string) => diagnosticType + ':' + id;
export const rejectionCapacityWait = (id: string, operation: Operation) =>
  'ai-rejection-capacity:' + id + ':' + operation;
/** Connection tests wait here while AI is off. */
export const aiOff = 'ai-off';
const off = (ctx: JobContext) =>
  ctx.read((db) => !languageSettingsRow(db).enabled);
const initialDelay = 15_000;
const probeTimeout = 10_000;
const cancellationHorizon = 5_000;

function runtime(db: ReadDatabase, id: string | null) {
  return id === null
    ? undefined
    : db
        .select()
        .from(aiEndpointRuntime)
        .where(eq(aiEndpointRuntime.endpointId, id))
        .get();
}
/** Health seen under an earlier address or key says nothing about this one. */
function activeRuntime(db: ReadDatabase, connection: Connection) {
  const row = runtime(db, connection.endpointId);
  return row?.binding === String(connection.activeBinding) ? row : undefined;
}
const bindingOf = ({ connection }: ApiModel) =>
  String(connection.activeBinding);
function writeRuntime(tx: DatabaseTransaction, row: Runtime) {
  tx.db
    .insert(aiEndpointRuntime)
    .values(row)
    .onConflictDoUpdate({ target: aiEndpointRuntime.endpointId, set: row })
    .run();
}
const endpointFailure = (result: FailureDiagnostics) =>
  result.inferenceFailure !== 'timeout' &&
  result.failureClass !== 'configuration' &&
  result.failureClass !== 'request-rejected';
/** Why a test failed, in the classes that a stopped provider reports. */
const stopClass = (failure?: FailureDiagnostics) =>
  !failure || failure.failureClass === 'configuration'
    ? 'network'
    : failure.failureClass === 'request-rejected'
      ? 'provider-rejected'
      : failure.failureClass;

function newRow(admission: Admission, task: Task, revision: Revision): Runtime {
  const { endpoint, credential } = admission.target;
  return {
    endpointId: endpoint!.id,
    endpointVersion: endpoint!.version,
    credentialVersion: credential?.version ?? null,
    binding: admission.binding,
    generation: admission.generation,
    state: 'ready',
    failureClass: null,
    httpStatus: null,
    providerErrorCode: null,
    sinceMs: null,
    lastFailureMs: null,
    nextCheckAtMs: null,
    recoveredAtMs: null,
    revisionId: revision.id,
    task,
    operation: 'language',
    delayMs: initialDelay,
    trigger: null,
    streaks: null,
  };
}

/** Health of an API provider. A small prompt tests one that has failed. */
export class EndpointHealth implements ConnectionHealth {
  constructor(
    private readonly jobs: Jobs,
    private readonly retries: AiCheckRetries,
    private readonly now: () => number,
    private readonly unsettled: (connectionId: string) => boolean,
  ) {}

  generation = (db: ReadDatabase, connection: Connection) =>
    activeRuntime(db, connection)?.generation ?? 0;

  waiting(db: ReadDatabase, connection: Connection): RetryReason | undefined {
    const row = activeRuntime(db, connection);
    if (!row || row.state === 'ready') return;
    const failure = row.failureClass;
    return failure === 'unauthorized'
      ? 'key'
      : failure === 'quota' || failure === 'rate-limited'
        ? failure
        : failure === 'provider-rejected'
          ? 'rejected'
          : 'connection';
  }
  /** Each limit pauses it, and only a test that passes ends the pause. */
  worksSince(
    db: ReadDatabase,
    connection: Connection,
    { generation }: { generation: number },
  ) {
    return this.generation(db, connection) > generation;
  }
  trial() {
    return undefined;
  }
  full(db: ReadDatabase, connection: Connection, inFlight: number) {
    const count = activeRuntime(db, connection)?.streaks?.language?.length ?? 0;
    return count >= 3 && count + inFlight >= 5
      ? rejectionCapacityWait(connection.id, 'language')
      : undefined;
  }
  begin() {}
  /** Nothing was sent, so a look into a timeout is still to be made. */
  withdrawn(tx: DatabaseTransaction, _admission: Admission, call: string) {
    tx.db
      .update(aiTimeoutDiagnostics)
      .set({ state: 'pending', callId: null })
      .where(
        and(
          eq(aiTimeoutDiagnostics.callId, call),
          eq(aiTimeoutDiagnostics.state, 'admitted'),
        ),
      )
      .run();
  }
  interrupted() {}

  answered(tx: DatabaseTransaction, admission: Admission) {
    const { connection } = admission.target;
    if (admission.sentAt === undefined) return;
    const matched = tx.db
      .update(aiTimeoutDiagnostics)
      .set({ state: 'completed', result: 'usable' })
      .where(
        and(
          eq(aiTimeoutDiagnostics.binding, admission.binding),
          eq(aiTimeoutDiagnostics.generation, admission.generation),
          eq(aiTimeoutDiagnostics.state, 'pending'),
          sql`${aiTimeoutDiagnostics.dueAt} < ${admission.sentAt}`,
        ),
      )
      .returning({ id: aiTimeoutDiagnostics.id })
      .all();
    for (const { id } of matched)
      this.jobs.retireUnclaimed(tx, diagnosticKey(id));
    if (matched.length) this.retries.wake(tx, connection.id);
  }

  unsaved(
    tx: DatabaseTransaction,
    admission: Admission,
    request: Pick<CallRequest, 'task'>,
    revision: Revision,
  ) {
    const now = this.now();
    const target = savedModel(tx.db, revision);
    if (!target || bindingOf(target) !== admission.binding) {
      this.jobs.unblock(tx, connectionWait(admission.target.connection.id));
      return;
    }
    const active = activeRuntime(tx.db, target.connection);
    if (active && active.state !== 'ready') return;
    const state = active ?? newRow(admission, request.task, revision);
    state.state = 'paused';
    state.generation++;
    state.sinceMs = state.lastFailureMs = now;
    state.failureClass = 'network';
    state.nextCheckAtMs = now + initialDelay;
    writeRuntime(tx, state);
    this.schedule(tx, state);
  }

  settle(
    tx: DatabaseTransaction,
    {
      admission,
      request,
      revision,
      now,
      usable,
      failure,
      sameBinding,
    }: Settled,
  ) {
    if (!sameBinding) return false;
    const { basis } = admission;
    const { connection } = admission.target;
    const row = activeRuntime(tx.db, connection);
    if (row && row.state !== 'ready') return true;
    if ((row?.generation ?? 0) !== admission.generation) return false;
    if (usable) {
      if (row?.streaks) {
        writeRuntime(tx, { ...row, streaks: null });
        if (Object.values(row.streaks).some((streak) => streak.length >= 3))
          this.jobs.unblock(tx, connectionWait(connection.id));
      }
      return false;
    }
    if (!failure) return false;
    const operation = request.inference.kind;
    const state = row ?? newRow(admission, request.task, revision);
    const streak = state.streaks?.[operation] ?? [];
    const grow =
      failure.failureClass === 'request-rejected' &&
      failure.inferenceFailure !== 'input-too-long' &&
      basis &&
      !admission.repeat &&
      !streak.some(({ id }) => id === basis.id);
    if (grow)
      state.streaks = { ...state.streaks, [operation]: [...streak, basis] };
    const escalated = !!grow && streak.length === 4;
    if (!endpointFailure(failure) && !escalated) {
      if (grow) writeRuntime(tx, state);
      else if (streak.length >= 3)
        this.jobs.unblock(tx, connectionWait(connection.id));
      return false;
    }
    const carried =
      state.recoveredAtMs !== null && now - state.recoveredAtMs < 60_000;
    state.delayMs = carried
      ? Math.min(300_000, state.delayMs * 2)
      : initialDelay;
    state.generation++;
    state.state = 'paused';
    state.sinceMs = state.lastFailureMs = now;
    state.failureClass = escalated ? 'provider-rejected' : failure.failureClass;
    state.httpStatus = failure.httpStatus;
    state.providerErrorCode = failure.providerErrorCode;
    state.nextCheckAtMs =
      failure.failureClass === 'unauthorized'
        ? null
        : now + Math.max(state.delayMs, failure.retryAfterMs ?? 0);
    state.revisionId = revision.id;
    state.task = request.task;
    state.operation = operation;
    state.trigger =
      !escalated && failure.failureClass === 'provider-rejected'
        ? (basis ?? null)
        : null;
    if (state.trigger)
      writeBudget(tx, {
        ...budgetFor(tx.db, state.trigger, request),
        recoveryBinding: state.binding,
        recoveryGeneration: null,
      });
    // Keep only the streak whose endpoint-level failure is being diagnosed.
    state.streaks = escalated
      ? { [operation]: state.streaks?.[operation] ?? [] }
      : null;
    writeRuntime(tx, state);
    this.schedule(tx, state);
    return true;
  }

  schedule(tx: DatabaseTransaction, row: Runtime) {
    if (row.nextCheckAtMs === null) return;
    this.jobs.replaceDeadline(
      tx,
      {
        type: probeType,
        key: probeKey(row.endpointId),
        payload: { endpointId: row.endpointId, generation: row.generation },
      },
      row.nextCheckAtMs,
    );
  }

  #wakeEndpoint(tx: DatabaseTransaction, endpointId: string) {
    const connection = connectionForEndpoint(tx.db, endpointId);
    if (!connection) return;
    this.jobs.unblock(tx, connectionWait(connection.id));
    this.retries.wake(tx, connection.id);
  }
  #retire(tx: DatabaseTransaction, row: Runtime) {
    this.jobs.retireUnclaimed(tx, probeKey(row.endpointId));
    this.#wakeEndpoint(tx, row.endpointId);
    tx.db
      .update(aiTimeoutDiagnostics)
      .set({ state: 'completed', result: 'retired' })
      .where(
        and(
          eq(aiTimeoutDiagnostics.binding, row.binding),
          sql`${aiTimeoutDiagnostics.state} <> 'completed'`,
        ),
      )
      .run();
    tx.db
      .delete(aiEndpointRuntime)
      .where(eq(aiEndpointRuntime.endpointId, row.endpointId))
      .run();
  }

  changed(tx: DatabaseTransaction, before: Connection, after: Connection) {
    const row = runtime(tx.db, before.endpointId);
    if (!row || row.binding === String(after.activeBinding)) {
      if (after.state === 'disconnected' && row) {
        this.jobs.unblock(tx, connectionWait(before.id));
        this.#retire(tx, row);
      }
      return;
    }
    // A provider that refused the last key has to accept this one first.
    if (row.failureClass === 'unauthorized' && this.#accepted(tx, row))
      this.#tryAgain(tx, row, after);
    else this.#retire(tx, row);
  }
  /**
   * The owner asked to try now, and the provider answers. Test it before
   * sending real work. A delay the provider asked for still has to pass, and
   * a provider that limits requests is left alone until its test is due.
   */
  rechecked(tx: DatabaseTransaction, connection: Connection) {
    const row = activeRuntime(tx.db, connection);
    if (row?.state !== 'paused' || !this.#accepted(tx, row)) return;
    if (row.failureClass === 'unauthorized')
      return this.#tryAgain(tx, row, connection);
    const { nextCheckAtMs, lastFailureMs, delayMs } = row;
    const now = this.now();
    if (
      row.failureClass === 'rate-limited' ||
      nextCheckAtMs === null ||
      lastFailureMs === null ||
      nextCheckAtMs <= now ||
      nextCheckAtMs > lastFailureMs + delayMs
    )
      return;
    const sooner = { ...row, nextCheckAtMs: now };
    writeRuntime(tx, sooner);
    // The pending test keeps a delay of its own after one that failed.
    this.jobs.retireUnclaimed(tx, probeKey(row.endpointId));
    this.schedule(tx, sooner);
  }
  #accepted(tx: DatabaseTransaction, { endpointId }: Runtime) {
    const endpoint = tx.db.get<{ status: string }>(
      sql`SELECT status FROM ai_endpoints WHERE id = ${endpointId}`,
    );
    return endpoint?.status === 'valid';
  }
  #tryAgain(tx: DatabaseTransaction, row: Runtime, connection: Connection) {
    const pending = {
      ...row,
      binding: String(connection.activeBinding),
      generation: row.generation + 1,
      state: 'paused' as const,
      nextCheckAtMs: this.now() + initialDelay,
    };
    writeRuntime(tx, pending);
    this.schedule(tx, pending);
  }

  probeTarget(db: ReadDatabase, probe: NonNullable<CallRequest['probe']>) {
    if (probe.diagnostic) {
      const round = this.#diagnostic(db, probe.diagnostic);
      if (
        !round ||
        round.state === 'completed' ||
        round.generation !== probe.generation
      )
        return;
      const revision = revisionById(db, round.revision);
      if (!revision) return;
      const target = savedModel(db, revision);
      if (
        target?.endpoint.id !== probe.endpointId ||
        target.connection.id !== round.destination
      )
        return;
      const active = activeRuntime(db, target.connection);
      if (
        (active?.generation ?? 0) !== round.generation ||
        bindingOf(target) !== round.binding ||
        (active && active.state !== 'ready')
      )
        return;
      const row =
        active ??
        newRow(
          {
            target,
            binding: round.binding,
            generation: round.generation,
            basis: undefined,
            repeat: false,
          },
          round.task as Task,
          revision,
        );
      return { row, revision, target };
    }
    const row = runtime(db, probe.endpointId);
    if (!row || row.generation !== probe.generation || row.state === 'ready')
      return;
    // Test with the model that failed while a step still uses it.
    const candidates = recipes
      .map((recipe) => apiModel(resolveCheck(db, recipe).selected))
      .filter(
        (target) =>
          target?.endpoint.id === row.endpointId &&
          activeRuntime(db, target.connection),
      );
    const target =
      candidates.find((item) => item?.revision.id === row.revisionId) ??
      candidates[0];
    return target && { row, revision: target.revision, target };
  }

  /** The test this request asks for, if it is still wanted and its time came. */
  dueProbe(
    db: ReadDatabase,
    probe: NonNullable<CallRequest['probe']>,
    now: number,
  ) {
    const target = this.probeTarget(db, probe);
    if (!target) return;
    if (probe.diagnostic) {
      const round = this.#diagnostic(db, probe.diagnostic);
      return round?.state === 'pending' && round.dueAt <= now
        ? target
        : undefined;
    }
    const { nextCheckAtMs } = target.row;
    return nextCheckAtMs !== null && nextCheckAtMs <= now ? target : undefined;
  }

  beginProbe(
    tx: DatabaseTransaction,
    { row }: NonNullable<ReturnType<EndpointHealth['dueProbe']>>,
    now: number,
    { id, probe }: Pick<CallRequest, 'id' | 'probe'>,
  ) {
    if (probe?.diagnostic) {
      tx.db
        .update(aiTimeoutDiagnostics)
        .set({ state: 'admitted', callId: id })
        .where(eq(aiTimeoutDiagnostics.id, probe.diagnostic))
        .run();
      return;
    }
    row.state = 'checking';
    row.nextCheckAtMs = now + probeTimeout + cancellationHorizon;
    writeRuntime(tx, row);
    this.schedule(tx, row);
  }

  finishProbe(
    tx: DatabaseTransaction,
    probe: NonNullable<CallRequest['probe']>,
    revisionId: string,
    now: number,
    usable: boolean,
    failure?: FailureDiagnostics,
  ) {
    if (probe.diagnostic) {
      const target = this.probeTarget(tx.db, probe);
      const unavailable =
        (failure &&
          endpointFailure(failure) &&
          failure.failureClass !== 'provider-rejected') ||
        failure?.inferenceFailure === 'timeout';
      this.#endDiagnostic(
        tx,
        probe.diagnostic,
        !target
          ? 'retired'
          : usable
            ? 'usable'
            : unavailable
              ? 'provider-unavailable'
              : 'inconclusive',
      );
      if (target && unavailable && failure) {
        const { row } = target;
        row.state = 'paused';
        row.generation++;
        row.failureClass = failure.failureClass;
        row.httpStatus = failure.httpStatus;
        row.providerErrorCode = failure.providerErrorCode;
        row.sinceMs = row.lastFailureMs = now;
        row.nextCheckAtMs =
          failure.failureClass === 'unauthorized'
            ? null
            : now + Math.max(initialDelay, failure.retryAfterMs ?? 0);
        writeRuntime(tx, row);
        this.schedule(tx, row);
      }
      return;
    }
    const target = this.probeTarget(tx.db, probe);
    if (
      !target ||
      target.revision.id !== revisionId ||
      target.row.state !== 'checking'
    )
      return;
    const { row } = target;
    if (!usable) {
      row.delayMs = Math.min(300_000, row.delayMs * 2);
      row.lastFailureMs = now;
      // The stop says what the latest test met, not what first caused it.
      row.failureClass = stopClass(failure);
      row.httpStatus = failure?.httpStatus ?? null;
      row.providerErrorCode = failure?.providerErrorCode ?? null;
      row.nextCheckAtMs =
        row.failureClass === 'unauthorized'
          ? null
          : now + Math.max(row.delayMs, failure?.retryAfterMs ?? 0);
      row.state = 'paused';
      writeRuntime(tx, row);
      this.schedule(tx, row);
      return;
    }
    row.generation++;
    if (row.trigger) {
      const previous = budget(tx.db, row.trigger.id);
      if (previous && previous.revisionId === revisionId)
        writeBudget(tx, {
          ...previous,
          recoveryBinding: row.binding,
          recoveryGeneration: row.generation,
        });
    }
    for (const basis of row.streaks?.[row.operation] ?? []) {
      const previous = budget(tx.db, basis.id);
      if (!previous || previous.stop !== 'request-rejected') continue;
      writeBudget(tx, {
        ...previous,
        stop: null,
        recoveryBinding: row.binding,
        recoveryGeneration: row.generation,
      });
      this.jobs.unblock(tx, inputWait(basis.logicalKey));
      this.retries.reopen(tx, basis);
    }
    writeRuntime(tx, {
      ...row,
      state: 'ready',
      failureClass: null,
      sinceMs: null,
      nextCheckAtMs: null,
      trigger: null,
      streaks: null,
      recoveredAtMs: now,
    });
    this.#wakeEndpoint(tx, row.endpointId);
    this.jobs.retireUnclaimed(tx, probeKey(row.endpointId));
  }

  #diagnostic(db: ReadDatabase, id: string) {
    return db
      .select()
      .from(aiTimeoutDiagnostics)
      .where(eq(aiTimeoutDiagnostics.id, id))
      .get();
  }

  #endDiagnostic(
    tx: DatabaseTransaction,
    id: string,
    result: NonNullable<(typeof aiTimeoutDiagnostics.$inferSelect)['result']>,
  ) {
    const round = this.#diagnostic(tx.db, id);
    if (!round || round.state === 'completed') return;
    tx.db
      .update(aiTimeoutDiagnostics)
      .set({ state: 'completed', result })
      .where(eq(aiTimeoutDiagnostics.id, id))
      .run();
    this.retries.wake(tx, round.destination);
  }

  #scheduleDiagnostic(tx: DatabaseTransaction, id: string, at: number) {
    this.jobs.enqueueAt(
      tx,
      { type: diagnosticType, key: diagnosticKey(id), payload: { id } },
      at,
    );
  }

  diagnose(
    tx: DatabaseTransaction,
    admission: Admission,
    request: CallRequest,
    at: number,
  ) {
    const operation = request.inference.kind;
    const pending = tx.db
      .select({ id: aiTimeoutDiagnostics.id })
      .from(aiTimeoutDiagnostics)
      .where(
        and(
          eq(aiTimeoutDiagnostics.binding, admission.binding),
          eq(aiTimeoutDiagnostics.operation, operation),
          eq(aiTimeoutDiagnostics.generation, admission.generation),
          sql`${aiTimeoutDiagnostics.state} <> 'completed'`,
        ),
      )
      .get();
    if (pending) return pending.id;
    const id = randomUUID();
    tx.db
      .insert(aiTimeoutDiagnostics)
      .values({
        id,
        destination: admission.target.connection.id,
        dueAt: at,
        binding: admission.binding,
        generation: admission.generation,
        revision: request.revisionId,
        operation,
        task: request.task,
        state: 'pending',
      })
      .run();
    this.#scheduleDiagnostic(tx, id, at);
    return id;
  }

  register(
    run: (
      ctx: JobContext,
      request: CallRequest,
      guards: DomainGuards,
    ) => Promise<void | Disposition>,
  ) {
    this.jobs.defineJobType({
      type: diagnosticType,
      payload: z.strictObject({ id: z.uuid() }),
      keyFor: ({ id }) => diagnosticKey(id),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: initialDelay },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: async (ctx, { id }) => {
        const round = ctx.read((db) => this.#diagnostic(db, id));
        const keep = () => true;
        const guards = {
          accessIntact: keep,
          inputsUnchanged: keep,
          notSuperseded: keep,
        };
        if (!round || round.state === 'completed') {
          ctx.commitIfCurrent(guards, () => {});
          return;
        }
        if (off(ctx)) return blocked(aiOff);
        const probe = {
          endpointId: ctx.read((db) => {
            const revision = revisionById(db, round.revision);
            return (revision && savedModel(db, revision)?.endpoint.id) ?? '';
          }),
          generation: round.generation,
          diagnostic: id,
        };
        if (
          round.state === 'admitted' ||
          !ctx.read((db) => this.probeTarget(db, probe))
        ) {
          ctx.commitIfCurrent(guards, (tx) =>
            this.#endDiagnostic(
              tx,
              id,
              round.state === 'admitted' ? 'interrupted' : 'retired',
            ),
          );
          return;
        }
        const result = await run(
          ctx,
          {
            id: randomUUID(),
            job: ctx.job,
            task: round.task as Task,
            revisionId: round.revision,
            probe,
            inference: probeInference,
          },
          guards,
        );
        if (result) return result;
        if (off(ctx)) return blocked(aiOff);
        ctx.commitIfCurrent(guards, (tx) =>
          this.#endDiagnostic(tx, id, 'interrupted'),
        );
      },
    });
    this.jobs.defineJobType({
      type: probeType,
      payload: z.strictObject({
        endpointId: z.string().min(1),
        generation: z.int().positive(),
      }),
      keyFor: ({ endpointId }) => probeKey(endpointId),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: initialDelay },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: async (ctx, probe) => {
        const captured = ctx.read((db) => runtime(db, probe.endpointId));
        const current = (db: ReadDatabase) => {
          const row = runtime(db, probe.endpointId);
          return row?.generation === probe.generation && row.state !== 'ready';
        };
        const guards = {
          accessIntact: current,
          notSuperseded: current,
          inputsUnchanged: current,
        };
        if (
          !captured ||
          captured.generation !== probe.generation ||
          captured.state === 'ready'
        ) {
          ctx.commitIfCurrent(guards, () => {});
          return;
        }
        if (
          captured.nextCheckAtMs !== null &&
          captured.nextCheckAtMs > this.now()
        )
          return defer(captured.nextCheckAtMs);
        if (off(ctx)) return blocked(aiOff);
        const target = ctx.read((db) => this.probeTarget(db, probe));
        if (!target) {
          ctx.commitIfCurrent(guards, (tx) => this.#retire(tx, captured));
          return;
        }
        // Never park the probe on the reason only it can wake.
        if (this.unsettled(target.target.connection.id))
          return defer(this.now() + initialDelay);
        const disposition = await run(
          ctx,
          {
            id: randomUUID(),
            job: ctx.job,
            task: captured.task,
            revisionId: target.revision.id,
            probe,
            inference: probeInference,
          },
          guards,
        );
        if (disposition) return disposition;
        const waiting = ctx.read((db) => runtime(db, probe.endpointId));
        if (
          waiting?.generation === probe.generation &&
          waiting.nextCheckAtMs !== null
        )
          return defer(
            Math.max(waiting.nextCheckAtMs, this.now() + initialDelay),
          );
        ctx.commitIfCurrent(guards, () => {});
      },
    });
  }

  recover(tx: DatabaseTransaction) {
    for (const round of tx.db
      .select()
      .from(aiTimeoutDiagnostics)
      .where(sql`${aiTimeoutDiagnostics.state} <> 'completed'`)
      .all()) {
      if (round.state === 'admitted')
        this.#endDiagnostic(tx, round.id, 'interrupted');
      else if (!this.jobs.hasObligation(tx, diagnosticKey(round.id)))
        this.#scheduleDiagnostic(tx, round.id, round.dueAt);
    }
    const paused = tx.db
      .select()
      .from(aiEndpointRuntime)
      .where(sql`${aiEndpointRuntime.state} <> 'ready'`)
      .all();
    for (const row of paused)
      if (!this.jobs.hasObligation(tx, probeKey(row.endpointId)))
        this.schedule(tx, row);
  }
}

const probeInference: Inference = {
  kind: 'language',
  prompt: 'Return exactly {"ok":true} as JSON.',
  jsonSchema: {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    required: ['ok'],
    additionalProperties: false,
  },
  outputLimit: 256,
};
