import { randomUUID } from 'node:crypto';
import {
  blockedCheck,
  checkSteps,
  type BasisReference,
  type FailureDiagnostics,
  type InvalidOutputReason,
  type OutputDiagnostics,
  finishCall,
  languageSettingsRow,
  omit,
  provenance,
  reconcileMissing,
  rejectModel,
  resolveCheck,
  revisionById,
  startCall,
  connectionForEndpoint,
  type Charge,
  type ReadinessKey,
  type Task,
  type Tokens,
  type Reason,
  type Recipe,
  type SelectedModel,
  type UsageCall,
} from '@accomplice/ai';
import {
  blocked,
  continueWith,
  defer,
  DestinationWaitElapsed,
  ProviderRetryAfter,
  type DomainGuards,
  type JobContext,
  type JobEvent,
  type Jobs,
} from '@accomplice/jobs';
import { WriterGateContention } from '@accomplice/store';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  currentConversationBinding,
  currentConversationRow,
} from '@accomplice/conversations';
import { z } from 'zod';
import { sendTarget, type SendTarget } from './ai-send-target.js';
import { connectionWait, type Admission } from './ai-connection-health.js';
import { dailyLimitWait, type Timer } from './ai-daily-limit.js';
import { aiOff, rejectionCapacityWait } from './ai-endpoint-health.js';
import { inputWait } from './ai-input-budget.js';
import { AiRuntime, callBasis } from './ai-runtime.js';
import { openSend, type Delivery } from './ai-send-ledger.js';

type Job = JobContext['job'];
type StatusEvidence = ReadonlyArray<{
  materialRef: string;
  observedVersion: number;
  accessEpoch: number;
}>;
type AiGuards = DomainGuards & {
  dispatchBlock?(db: ReadDatabase): string | undefined;
  statusEvidence?: StatusEvidence;
};
export type Inference = {
  kind: 'language';
  prompt: string;
  jsonSchema: Record<string, unknown>;
  outputLimit?: number;
};
export type DispatchIdentity = {
  id: string;
  job: Job;
  task: Task;
  revisionId: string;
  basis?: BasisReference & { input?: string };
  /** The language step. A connection test has none. */
  recipe?: Recipe;
  /** An offline run by the owner. It has no job to go back to. */
  maintenance?: { input: string };
  owner?: {
    viewer: string;
    source: string;
    address?: string;
    evidence?: StatusEvidence;
  };
  probe?: { endpointId: string; generation: number; diagnostic?: string };
};
export type CallRequest = DispatchIdentity & { inference: Inference };
type CredentialVersion = { id: string; version: number };
/** What the caller prepared with. A change before sending starts it again. */
type Observed = {
  binding: number;
  generation: number;
  keyPresent: boolean;
  /** Larger than this connection accepts. */
  tooLarge?: true;
};
export type BeginCall = { request: DispatchIdentity; observed: Observed };
type Unusable =
  | { status: 'recheck' }
  | { status: 'order-changed' }
  | { status: 'credential-unavailable'; credential?: CredentialVersion }
  | { status: 'restricted' }
  | { status: 'blocked'; reason: string }
  | { status: 'stopped' };
export type CallObservation =
  Unusable | { status: 'dispatch' } | { status: 'inspect'; value: SendTarget };
export type CallResult =
  | Unusable
  /** A permit was granted and not used. */
  | { status: 'withdrawn'; unavailable?: boolean }
  | {
      status: 'response';
      finishedAtMs: number;
      body: string | null;
      tokens: Tokens;
      charge?: Charge;
      diagnostics?: OutputDiagnostics;
      delivery: Delivery;
      listPriceEligible?: true;
    }
  | {
      status: 'failure';
      finishedAtMs: number;
      delivery: Delivery;
      /** The account or billing path was not the approved one. */
      review?: true;
      retryAfterMs?: number;
      diagnostics?: FailureDiagnostics;
      rejected?: { reason: Reason };
    };
export type CallPort = (
  request: CallRequest,
  signal: AbortSignal,
) => Promise<CallResult>;

/** The model this request may use now, or why it has to wait or start again. */
function approved(
  db: ReadDatabase,
  request: DispatchIdentity,
): SelectedModel | Unusable {
  if (!request.recipe) return { status: 'stopped' };
  const { selected, status, blocked } = resolveCheck(db, request.recipe);
  if (status !== 'ready' || !selected)
    return { status: 'blocked', reason: blocked };
  return selected.revision.id === request.revisionId
    ? selected
    : { status: 'recheck' };
}
/** The usage record this request makes. */
function usageOf(
  { id, job, task, probe, maintenance }: DispatchIdentity,
  { revision, endpoint }: Pick<SelectedModel, 'revision' | 'endpoint'>,
): UsageCall {
  return {
    id,
    attemptId: job.attemptId,
    task,
    revision,
    endpoint,
    ...(probe
      ? { attemptKind: 'probe', jobId: null }
      : maintenance
        ? { attemptKind: 'maintenance', jobId: null }
        : { jobId: job.id }),
  };
}
type Reply = Extract<CallResult, { status: 'response' | 'failure' }>;

/** A refused gate has not entered SQLite. Keep the reply inside this call's
 * original lifetime and retry only its settlement, not admission or send. */
async function settleWhenWritable<T>(signal: AbortSignal, write: () => T) {
  let delay = 10;
  for (;;) {
    try {
      return write();
    } catch (error) {
      if (!(error instanceof WriterGateContention) || signal.aborted)
        throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (signal.aborted) throw error;
      delay = Math.min(delay * 2, 40);
    }
  }
}

export class AiDispatchWriter {
  readonly #failedSettlements = new Map<string, (() => void)[]>();
  #storageTimer: ReturnType<typeof setTimeout> | undefined;
  #storageDelay = 1000;
  readonly #requests = new Map<
    string,
    {
      guards: AiGuards;
      request: CallRequest;
      admission: Admission | undefined;
      basisWait: string | undefined;
    }
  >();
  readonly runtime: AiRuntime;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    readonly unblock: (tx: DatabaseTransaction) => (key: ReadinessKey) => void,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    readonly workNow = Date.now,
    connectionsChanged?: (tx: DatabaseTransaction) => void,
    timer?: Timer,
  ) {
    this.runtime = new AiRuntime(
      jobs,
      database,
      workNow,
      (id) => this.#requests.has(id),
      connectionsChanged,
      timer,
    );
  }

  #retryStorageWrites() {
    if (this.#storageTimer) return;
    this.#storageTimer = setTimeout(() => {
      this.#storageTimer = undefined;
      for (const [connection, pending] of this.#failedSettlements) {
        while (pending.length) {
          try {
            pending[0]!();
            pending.shift();
          } catch {
            break;
          }
        }
        if (!pending.length) {
          this.#failedSettlements.delete(connection);
          this.runtime.storageRecovered(connection);
        }
      }
      this.#storageDelay = this.#failedSettlements.size
        ? Math.min(30_000, this.#storageDelay * 2)
        : 1000;
      if (this.#failedSettlements.size) this.#retryStorageWrites();
    }, this.#storageDelay);
    this.#storageTimer.unref();
  }

  #parkFailedSettlement(
    request: DispatchIdentity,
    admission: Admission,
    usage:
      | { tokens?: Tokens; charge?: Charge; diagnostics?: OutputDiagnostics }
      | undefined,
  ): CallResult {
    const { connection } = admission.target;
    this.#queueStorageWrite(connection.id, () => {
      this.database.transaction((tx) => {
        const revision = revisionById(tx.db, request.revisionId);
        if (!revision) return;
        finishCall(
          tx.db,
          usageOf(request, admission.target),
          this.workNow(),
          'indeterminate',
          usage?.tokens,
          usage?.charge,
          usage?.diagnostics,
        );
        this.runtime.recoverSettlement(tx, request, admission, revision);
      });
    });
    return { status: 'blocked', reason: connectionWait(connection.id) };
  }

  #queueStorageWrite(connection: string, write: () => void) {
    this.runtime.failClosed(connection);
    const pending = this.#failedSettlements.get(connection) ?? [];
    pending.push(write);
    this.#failedSettlements.set(connection, pending);
    this.#retryStorageWrites();
  }

  async dispatch(
    request: CallRequest,
    signal: AbortSignal,
    guards: AiGuards,
    call: CallPort,
    settle: (result: Reply, admission: Admission) => void,
  ): Promise<CallResult> {
    const state = {
      request,
      guards,
      admission: undefined as Admission | undefined,
      basisWait: undefined as string | undefined,
    };
    this.#requests.set(request.id, state);
    try {
      const result = await call(request, signal);
      const { admission } = state;
      // Without a permit there is nothing to settle.
      if (!admission) return result;
      try {
        return await settleWhenWritable(signal, () => {
          if (result.status === 'response' || result.status === 'failure') {
            settle(result, admission);
            return result;
          }
          this.database.transaction((tx) => {
            const withdrawn = result.status === 'withdrawn';
            if (withdrawn)
              this.runtime.withdrawn(
                tx,
                request,
                admission,
                !!result.unavailable,
              );
            else this.runtime.interrupted(tx, request, admission);
            finishCall(
              tx.db,
              usageOf(request, admission.target),
              this.workNow(),
              withdrawn ? 'failed' : 'indeterminate',
            );
          });
          return result.status === 'withdrawn' ? { status: 'recheck' } : result;
        });
      } catch (error) {
        const identity = omit(request, 'inference');
        if (!request.probe && request.basis) {
          return this.#parkFailedSettlement(
            identity,
            admission,
            result.status === 'response'
              ? {
                  tokens: result.tokens,
                  ...(result.charge && { charge: result.charge }),
                  ...(result.diagnostics && {
                    diagnostics: result.diagnostics,
                  }),
                }
              : undefined,
          );
        }
        this.runtime.failClosed(admission.target.connection.id);
        throw error;
      }
    } finally {
      this.#requests.delete(request.id);
      if (state.basisWait || (state.admission && !request.probe)) {
        try {
          await settleWhenWritable(signal, () =>
            this.database.transaction((tx) => {
              if (state.basisWait) this.jobs.retireWake(tx, state.basisWait);
              if (state.admission && !request.probe)
                this.jobs.unblock(
                  tx,
                  rejectionCapacityWait(
                    state.admission.target.connection.id,
                    request.inference.kind,
                  ),
                );
            }),
          );
        } catch (error) {
          if (state.admission && !(error instanceof WriterGateContention))
            this.runtime.failClosed(state.admission.target.connection.id);
        }
      }
    }
  }
  /** Save everything one answer or failure proved, in the caller's turn. */
  settle(
    tx: DatabaseTransaction,
    admission: Admission,
    request: CallRequest,
    result: Reply,
    outcome: {
      usable: boolean;
      invalid: InvalidOutputReason | undefined;
      obsolete: boolean;
      /** The caller still wants this result. */
      current: boolean;
    },
  ) {
    const { revision, connection } = admission.target;
    const failed = result.status === 'failure' ? result : undefined;
    // Close the send first, so that its question is free again. A review that
    // the owner can see holds it.
    this.runtime.closeSend(tx, request.id, result.delivery);
    const settled = this.runtime.settle(
      tx,
      admission,
      request,
      revision,
      this.workNow(),
      { ...outcome, failure: failed?.diagnostics, review: failed?.review },
    );
    const usage = usageOf(request, admission.target);
    if (result.status === 'response') {
      finishCall(
        tx.db,
        usage,
        result.finishedAtMs,
        outcome.usable ? 'success' : 'invalid-output',
        result.tokens,
        result.charge,
        {
          ...result.diagnostics,
          invalidOutputReason: outcome.invalid ?? null,
        },
        result.listPriceEligible,
      );
      return settled;
    }
    finishCall(
      tx.db,
      usage,
      result.finishedAtMs,
      'failed',
      undefined,
      undefined,
      {
        ...result.diagnostics,
        ...settled.failure,
        ...(settled.repeat && {
          failureDetail: 'repeat-after-healthy-probe',
        }),
      },
    );
    if (
      result.rejected &&
      outcome.current &&
      (request.maintenance || this.jobs.ownsAttempt(tx, request.job))
    ) {
      rejectModel(
        tx,
        revision.id,
        connection.activeBinding!,
        {
          status: 'invalid',
          reason: result.rejected.reason,
          checkedAt: result.finishedAtMs,
        },
        this.unblock(tx),
      );
      this.readinessChanged?.(tx);
    }
    return settled;
  }

  #target(
    db: ReadDatabase,
    request: DispatchIdentity,
  ): SelectedModel | Unusable {
    if (!request.probe) return approved(db, request);
    if (!languageSettingsRow(db).enabled)
      return { status: 'blocked', reason: aiOff };
    const probe = this.runtime.endpoints.probeTarget(db, request.probe);
    return probe?.revision.id === request.revisionId
      ? probe.target
      : { status: 'recheck' };
  }

  inspect(request: DispatchIdentity): CallObservation {
    return this.database.readCommitted((db) => {
      const target = this.#target(db, request);
      if ('status' in target) return target;
      const reason =
        !request.probe &&
        this.runtime.block(db, target, request.basis, {
          key: request.job.key,
          revisionId: request.revisionId,
        });
      if (reason) return { status: 'blocked', reason };
      // Preparing is slow and may start a program. `begin` decides again.
      if (
        (!request.probe ||
          this.runtime.endpoints.dueProbe(db, request.probe, this.workNow())) &&
        !this.runtime.daily.hasRoom(db)
      )
        return { status: 'blocked', reason: dailyLimitWait };
      return { status: 'inspect', value: sendTarget(db, target) };
    });
  }
  begin({ request, observed }: BeginCall): CallObservation {
    return this.database.transaction((tx) => {
      if (!request.maintenance && !this.jobs.ownsAttempt(tx, request.job))
        return { status: 'stopped' };
      const state = this.#requests.get(request.id);
      if (!state || state.admission) return { status: 'stopped' };
      const { guards } = state;
      if (
        !this.database.read(
          (db) =>
            guards.accessIntact(db) &&
            guards.notSuperseded(db) &&
            guards.inputsUnchanged(db),
        )
      )
        return { status: 'restricted' };

      const blockedReason = this.database.read((db) =>
        guards.dispatchBlock?.(db),
      );
      if (blockedReason) return { status: 'blocked', reason: blockedReason };

      const target = this.#target(tx.db, request);
      if ('status' in target) return target;
      const { connection, credential } = target;
      if (
        connection.activeBinding !== observed.binding ||
        connection.generation !== observed.generation
      )
        return { status: 'recheck' };
      const reason =
        !request.probe &&
        this.runtime.block(tx.db, target, state.request.basis, {
          key: request.job.key,
          revisionId: request.revisionId,
        });
      if (reason) return { status: 'blocked', reason };
      if (!request.probe) {
        const activeBasis =
          state.request.basis &&
          [...this.#requests.values()].find(
            (other) =>
              other !== state &&
              other.admission?.basis?.id === state.request.basis?.id,
          );
        if (activeBasis && activeBasis.admission) {
          const wait = 'ai-input-in-flight:' + activeBasis.request.id;
          activeBasis.basisWait = wait;
          return { status: 'blocked', reason: wait };
        }
        const inFlight = [...this.#requests.values()].filter(
          (other) =>
            other !== state &&
            other.admission?.target.connection.id === connection.id,
        ).length;
        const full = this.runtime.full(tx.db, target, inFlight);
        if (full) return { status: 'blocked', reason: full };
      }
      const now = this.workNow();
      if (!observed.keyPresent) {
        if (credential) {
          reconcileMissing(
            tx,
            credential.id,
            credential.version,
            now,
            this.unblock(tx),
          );
          this.readinessChanged?.(tx);
        }
        return request.recipe
          ? { status: 'blocked', reason: blockedCheck(request.recipe) }
          : { status: 'recheck' };
      }
      if (observed.tooLarge) {
        const { basis } = state.request;
        this.runtime.retries.tooLong(tx, state.request, connection);
        return {
          status: 'blocked',
          reason: inputWait(basis?.logicalKey ?? request.id),
        };
      }
      const { endpoints, daily } = this.runtime;
      const probe =
        request.probe && endpoints.dueProbe(tx.db, request.probe, now);
      if (request.probe && !probe) return { status: 'recheck' };
      // The last question: everything below spends the place it finds.
      if (!daily.hasRoom(tx.db, now))
        return { status: 'blocked', reason: dailyLimitWait };
      if (
        !request.probe &&
        !request.maintenance &&
        !this.jobs.modelTurn(tx.db, request.job, 'ai:' + connection.id)
      )
        return { status: 'order-changed' };
      if (probe) endpoints.beginProbe(tx, probe, now, request);
      const admission = this.runtime.reserve(tx, state.request, target);
      const { basis } = state.request;
      openSend(tx, {
        id: request.id,
        connectionId: connection.id,
        binding: connection.activeBinding!,
        generation: admission.generation,
        basis: basis?.id ?? request.id,
        input: basis?.input ?? request.maintenance?.input ?? request.id,
        recipe: request.recipe ?? 'probe',
      });
      startCall(tx.db, usageOf(request, target), now);
      this.database.afterCommit(tx, () => {
        state.admission = admission;
        this.jobs.modelSent(request.job);
      });
      return { status: 'dispatch' };
    });
  }
}

/** Room for the longest answer that any connection may take. */
const timing = { waitMs: 180_000, headroomMs: 115_000, guardMs: 110_000 };

const staleAuthorization = Symbol('stale-authorization');
export class AiJobs {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly call: CallPort,
    private readonly dispatch: AiDispatchWriter,
    private readonly log?: (event: JobEvent) => void,
  ) {
    dispatch.runtime.register(
      (ctx, request, guards) => this.#runProbe(ctx, request, guards),
      log,
    );
  }

  noteLocalSearch(
    tx: DatabaseTransaction,
    job: Job,
    revisionId: string,
    inputVersion: string,
    evidence: StatusEvidence,
  ) {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return;
    this.dispatch.runtime.retries.noteLocalSearch(tx, {
      id: job.attemptId,
      job,
      revisionId,
      task: 'embedding',
      basis: callBasis(
        job,
        'embedding',
        revisionId,
        { kind: 'embedding', inputs: [] },
        inputVersion,
      ),
      owner: { viewer: binding.viewer, source: binding.sourceId, evidence },
    });
  }

  finishSearch(tx: DatabaseTransaction, job: Job) {
    this.dispatch.runtime.retries.retireCarrier(tx, job.key, job.id);
  }

  searchExhausted(
    tx: DatabaseTransaction,
    key: string,
    job: { id: number; lastTriggerSeq: number },
  ) {
    this.dispatch.runtime.retries.executionExhausted(tx, key, job);
  }

  async #runProbe(ctx: JobContext, request: CallRequest, guards: DomainGuards) {
    const revision = ctx.read((db) => revisionById(db, request.revisionId));
    if (!revision || !request.probe) return;
    const connection = ctx.read((db) =>
      connectionForEndpoint(db, request.probe!.endpointId),
    );
    if (!connection) return;
    const destination = this.#destination(connection.id);
    return ctx
      .call(
        destination,
        (signal) =>
          this.dispatch.dispatch(
            request,
            signal,
            guards,
            this.call,
            (result, admission) => {
              let valid = false;
              if (
                result.status === 'response' &&
                !result.diagnostics?.invalidOutputReason
              ) {
                try {
                  valid = z
                    .strictObject({ ok: z.literal(true) })
                    .safeParse(JSON.parse(result.body ?? 'null')).success;
                } catch {
                  /* Never persist provider text. */
                }
              }
              this.database.transaction((tx) => {
                finishCall(
                  tx.db,
                  usageOf(request, {
                    revision,
                    endpoint: admission.target.endpoint,
                  }),
                  result.finishedAtMs,
                  result.status === 'failure'
                    ? 'failed'
                    : valid
                      ? 'success'
                      : 'invalid-output',
                  result.status === 'response' ? result.tokens : undefined,
                  result.status === 'response' ? result.charge : undefined,
                  result.status === 'response'
                    ? {
                        ...result.diagnostics,
                        invalidOutputReason: valid
                          ? null
                          : (result.diagnostics?.invalidOutputReason ??
                            'schema-mismatch'),
                      }
                    : result.diagnostics,
                );
                this.dispatch.runtime.closeSend(
                  tx,
                  request.id,
                  result.delivery,
                );
                if (!signal.aborted && this.jobs.ownsAttempt(tx, request.job))
                  this.dispatch.runtime.endpoints.finishProbe(
                    tx,
                    request.probe!,
                    revision.id,
                    this.dispatch.workNow(),
                    valid,
                    result.status === 'failure'
                      ? result.diagnostics
                      : undefined,
                  );
                this.#logOutcome(
                  tx,
                  request,
                  valid ? 'success' : 'probe-failed',
                  result.status === 'failure' ? result.diagnostics : undefined,
                  result.status === 'response'
                    ? (result.diagnostics?.invalidOutputReason ?? undefined)
                    : undefined,
                );
              });
            },
          ),
        timing,
      )
      .then((result) =>
        result.status === 'blocked' &&
        [aiOff, dailyLimitWait].includes(result.reason)
          ? blocked(result.reason)
          : undefined,
      )
      .catch((error) => {
        if (!(error instanceof DestinationWaitElapsed)) throw error;
        return defer(error.until);
      });
  }

  #logOutcome(
    tx: DatabaseTransaction,
    request: DispatchIdentity,
    outcome: string,
    failure?: FailureDiagnostics,
    invalid?: InvalidOutputReason | 'invalid-citations',
  ) {
    if (!this.log) return;
    this.database.afterCommit(tx, () =>
      this.log?.({
        event: 'worker',
        type: request.probe ? 'ai.endpoint.probe' : 'ai.inference',
        jobId: request.job.id,
        attemptId: request.job.attemptId,
        outcome,
        modelCall: {
          id: request.id,
          ...failure,
          ...(invalid && { invalidOutputReason: invalid }),
        },
      }),
    );
  }

  #destination(connectionId: string) {
    return aiDestination(this.jobs, connectionId);
  }

  generateStructured<T>(
    ctx: JobContext,
    recipe: Recipe,
    input: string,
    schema: z.ZodType<T>,
    guards: AiGuards,
    payload: unknown,
    validate: (value: T) => boolean = () => true,
    outputLimit?: number,
  ) {
    const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' });
    delete jsonSchema.$schema;
    return this.#run(
      ctx,
      recipe,
      {
        kind: 'language',
        prompt: input,
        jsonSchema,
        ...(outputLimit !== undefined && { outputLimit }),
      },
      (body) => {
        if (body === null) return;
        try {
          const result = schema.safeParse(JSON.parse(body));
          if (result.success)
            return validate(result.data)
              ? { value: result.data }
              : { citations: false as const };
        } catch {
          /* Invalid JSON never leaves this boundary. */
        }
      },
      guards,
      payload,
      1,
    );
  }
  async #run<T>(
    ctx: JobContext,
    recipe: Recipe,
    inference: Inference,
    parse: (
      body: string | null,
    ) => { value: T } | { citations: false } | undefined,
    guards: AiGuards,
    payload: unknown,
    repairs: number,
  ) {
    const { task } = checkSteps[recipe];
    let invalid = 0;
    // Bounded rechecks cover edits while queued for admission or reading Keychain.
    for (let rechecks = 0; rechecks < 8;) {
      const admission = ctx.read((db) => {
        if (!guards.accessIntact(db) || !guards.notSuperseded(db))
          return { restricted: true } as const;
        return { reason: guards.dispatchBlock?.(db) };
      });
      if (admission.restricted) {
        if (this.#finishRestricted(ctx, guards))
          return { kind: 'finished' } as const;
        rechecks++;
        continue;
      }
      if (admission.reason)
        return { kind: 'blocked', reason: admission.reason } as const;
      const choice = ctx.read((db) => resolveCheck(db, recipe));
      const { selected, blocked: blockedReason } = choice;
      if (!selected) return { kind: 'blocked', reason: blockedReason } as const;
      const { revision, connection } = selected;
      const basis = callBasis(
        ctx.job,
        task,
        revision.id,
        inference,
        guards.inputFingerprint,
        recipe === 'grouping-split' ? guards.inputFingerprint : undefined,
      );
      // Conversation producers pass the actual captured address, not a job
      // key or an inferred title. Ownerless work must provide its own proof.
      const owner = ctx.read((db) => {
        const binding = currentConversationBinding(db);
        if (binding && guards.statusEvidence?.length)
          return {
            viewer: binding.viewer,
            source: binding.sourceId,
            evidence: guards.statusEvidence,
          };
        if (
          typeof payload !== 'object' ||
          !payload ||
          !('address' in payload) ||
          typeof payload.address !== 'string'
        )
          return;
        if (task === 'grouping-judge') return;
        if (binding && currentConversationRow(db, binding, payload.address))
          return {
            viewer: binding.viewer,
            source: binding.sourceId,
            address: payload.address,
          };
      });
      const identity: DispatchIdentity = {
        id: randomUUID(),
        job: ctx.job,
        task,
        revisionId: revision.id,
        basis,
        recipe,
        ...(owner && { owner }),
      };
      const whileCurrent = (
        write: (tx: DatabaseTransaction) => string | undefined | void,
      ) =>
        this.database.transaction((tx) =>
          this.jobs.ownsAttempt(tx, ctx.job) &&
          guards.accessIntact(tx.db) &&
          guards.notSuperseded(tx.db) &&
          guards.inputsUnchanged(tx.db)
            ? write(tx)
            : undefined,
        );
      const { retries } = this.dispatch.runtime;
      if (choice.status !== 'ready') {
        // Say that this check waits for the switch. Turning AI on wakes it.
        if (choice.status === 'off')
          whileCurrent((tx) => retries.parkOff(tx, identity, connection));
        return { kind: 'blocked', reason: blockedReason } as const;
      }
      whileCurrent((tx) =>
        retries.observeExecution(tx, identity, connection.id),
      );
      const parkProvider = (reason: string) =>
        reason === connectionWait(connection.id) ||
        reason === inputWait(basis.logicalKey)
          ? (whileCurrent((tx) =>
              this.dispatch.runtime.park(tx, identity, connection.id, reason),
            ) ?? reason)
          : reason;
      const parkDay = () => {
        whileCurrent((tx) => retries.waitForDay(tx, basis));
        return dailyLimitWait;
      };
      const runtimeBlock = ctx.read((db) =>
        this.dispatch.runtime.block(db, selected, basis, {
          key: ctx.job.key,
          revisionId: revision.id,
        }),
      );
      if (runtimeBlock)
        return { kind: 'blocked', reason: parkProvider(runtimeBlock) } as const;
      // Don't take a place in the provider's queue only to wait for the day.
      if (!ctx.read((db) => this.dispatch.runtime.daily.hasRoom(db)))
        return { kind: 'blocked', reason: parkDay() } as const;
      const destination = this.#destination(connection.id);
      const repairing =
        invalid > 0 ||
        ctx.read((db) => retries.basis(db, basis)?.mode === 'repair');
      const response = await ctx
        .call(
          destination,
          async (signal) => {
            let parsed: { value: T } | undefined;
            let invalidReason: InvalidOutputReason | undefined;
            let invalidCitations = false;
            let settledReason: string | undefined;
            const request: CallRequest = {
              ...identity,
              inference: repairing
                ? {
                    ...inference,
                    prompt:
                      inference.prompt +
                      '\nReturn only a complete JSON value matching the requested schema.',
                  }
                : inference,
            };
            const result = await this.dispatch.dispatch(
              request,
              signal,
              guards,
              this.call,
              (result, admission) => {
                if (result.status === 'response') {
                  invalidReason =
                    result.diagnostics?.invalidOutputReason ?? undefined;
                  if (!invalidReason) {
                    const answer = parse(result.body);
                    if (answer && 'value' in answer) parsed = answer;
                    else invalidCitations = answer?.citations === false;
                  }
                  if (!parsed && !invalidReason)
                    invalidReason =
                      result.body !== null && !result.body.trim()
                        ? 'empty'
                        : 'schema-mismatch';
                }
                this.database.transaction((tx) => {
                  const settled = this.dispatch.settle(
                    tx,
                    admission,
                    request,
                    result,
                    {
                      usable: !!parsed,
                      invalid: invalidReason,
                      obsolete:
                        !guards.accessIntact(tx.db) ||
                        !guards.notSuperseded(tx.db),
                      current: !signal.aborted,
                    },
                  );
                  settledReason = settled.reason;
                  this.#logOutcome(
                    tx,
                    request,
                    settledReason === connectionWait(connection.id)
                      ? 'endpoint-paused'
                      : settledReason?.startsWith('ai-failed-input:')
                        ? 'input-stopped'
                        : result.status === 'failure'
                          ? 'failed'
                          : parsed
                            ? 'success'
                            : 'invalid-output',
                    settled.failure,
                    invalidCitations ? 'invalid-citations' : invalidReason,
                  );
                });
              },
            );
            if (settledReason)
              return { status: 'blocked', reason: settledReason } as const;
            if (result.status === 'failure') {
              if (result.rejected)
                return { status: 'blocked', reason: blockedReason } as const;
              if (result.retryAfterMs !== undefined)
                throw new ProviderRetryAfter(result.retryAfterMs);
              throw new Error('AI inference failed');
            }
            // The writer has already turned a withdrawn permit into a recheck.
            if (result.status === 'withdrawn')
              return { status: 'recheck' } as const;
            if (result.status !== 'response') return result;
            return {
              status: 'checked' as const,
              parsed,
            };
          },
          timing,
        )
        .catch((error) => {
          if (!(error instanceof DestinationWaitElapsed)) throw error;
          return { status: 'capacity-deferred', until: error.until } as const;
        });
      if (response.status === 'order-changed')
        return defer(this.dispatch.workNow() + 250);
      if (response.status === 'capacity-deferred')
        return { kind: 'deferred', until: response.until } as const;
      if (response.status === 'recheck') {
        rechecks++;
        continue;
      }
      if (response.status === 'credential-unavailable') {
        // An observation of an obsolete Keychain generation cannot park the
        // current choice, even when its overall readiness stayed 'ready'.
        const changed = ctx.read((db) => {
          const current = resolveCheck(db, recipe).selected;
          return (
            !!current &&
            (current.revision.id !== revision.id ||
              (response.credential &&
                (current.credential?.id !== response.credential.id ||
                  current.credential.version !== response.credential.version)))
          );
        });
        if (changed) {
          rechecks++;
          continue;
        }
        return { kind: 'blocked', reason: blockedReason } as const;
      }
      if (response.status === 'blocked')
        return {
          kind: 'blocked',
          reason:
            response.reason === dailyLimitWait
              ? parkDay()
              : parkProvider(response.reason),
        } as const;
      if (response.status === 'stopped') throw new Error('AI claim stopped');
      if (response.status === 'restricted') {
        if (this.#finishRestricted(ctx, guards))
          return { kind: 'finished' } as const;
        rechecks++;
        continue;
      }
      if (response.parsed) {
        // An answer from a connection the owner has since replaced is dropped.
        // The edit that replaced it wakes this step.
        ctx.protectPublication?.((db) => {
          const current = resolveCheck(db, recipe).selected;
          if (
            current?.revision.id !== revision.id ||
            current.connection.activeBinding !== connection.activeBinding
          )
            return blockedReason;
          return current.connection.pause
            ? connectionWait(connection.id)
            : undefined;
        });
        return {
          kind: 'result',
          value: response.parsed.value,
          provenance: provenance(task, selected),
        } as const;
      }
      if (invalid++ >= repairs) throw new Error('AI output validation failed');
    }
    // Every recheck saw a changed capture. Let a fresh execution choose again
    // rather than deferring an old choice by the clock.
    ctx.commitIfCurrent(guards, () => continueWith(payload));
    return { kind: 'finished' } as const;
  }
  #finishRestricted(ctx: JobContext, guards: DomainGuards): boolean {
    try {
      // Recheck rather than terminally completing a now-authorized job.
      ctx.commitIfCurrent(guards, (_tx, { stale }) => {
        if (!stale) throw staleAuthorization;
      });
      return true;
    } catch (error) {
      if (error !== staleAuthorization) throw error;
      return false;
    }
  }
}

export function aiDestination(jobs: Jobs, connectionId: string) {
  const destination = 'ai:' + connectionId;
  jobs.ensureDestination(destination, {
    burst: 2,
    ratePerSecond: 2,
    maxInFlight: 2,
  });
  return destination;
}
