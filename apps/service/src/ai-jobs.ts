import { randomUUID } from 'node:crypto';
import {
  blockedCheck,
  checkSteps,
  type BasisReference,
  type FailureDiagnostics,
  type InvalidOutputReason,
  type OutputDiagnostics,
  finishCall,
  provenance,
  reconcileMissing,
  rejectModel,
  resolveCheck,
  revisionById,
  startCall,
  type Charge,
  type Endpoint,
  type ReadinessKey,
  type Revision,
  type Task,
  type Tokens,
  type Reason,
  type Recipe,
} from '@accomplice/ai';
import {
  continueWith,
  defer,
  DestinationWaitElapsed,
  ProviderRetryAfter,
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
import {
  currentConversationBinding,
  currentConversationRow,
} from '@accomplice/conversations';
import { z } from 'zod';
import {
  AiRuntime,
  apiModel,
  callBasis,
  rejectionCapacityWait,
  type Admission,
  type ApiModel,
} from './ai-runtime.js';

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
export type CallInspection = {
  revision: Revision;
  endpoint: Endpoint;
  binding: number;
  nativeSchema: boolean | null;
  credential?: CredentialVersion & { secretRef: string };
};
/** What the caller prepared with. A change before sending starts it again. */
type Observed = {
  binding: number;
  endpointVersion: number;
  credentialVersion: number | null;
  keyPresent: boolean;
};
export type BeginCall = { request: DispatchIdentity; observed: Observed };
type Unusable =
  | { status: 'recheck' }
  | { status: 'credential-unavailable'; credential?: CredentialVersion }
  | { status: 'restricted' }
  | { status: 'blocked'; reason: string }
  | { status: 'stopped' };
export type CallObservation =
  | Unusable
  | { status: 'dispatch' }
  | { status: 'inspect'; value: CallInspection };
export type CallResult =
  | Unusable
  | {
      status: 'response';
      finishedAtMs: number;
      body: string | null;
      tokens: Tokens;
      charge?: Charge;
      diagnostics?: OutputDiagnostics;
    }
  | {
      status: 'failure';
      finishedAtMs: number;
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
): ApiModel | Unusable {
  if (!request.recipe) return { status: 'stopped' };
  const { selected, status, blocked } = resolveCheck(db, request.recipe);
  const target = apiModel(selected);
  if (status !== 'ready' || !target)
    return { status: 'blocked', reason: blocked };
  return target.revision.id === request.revisionId
    ? target
    : { status: 'recheck' };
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
  ) {
    this.runtime = new AiRuntime(jobs, workNow);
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
    const { connection, endpoint } = admission.target;
    this.#queueStorageWrite(connection.id, () => {
      this.database.transaction((tx) => {
        const revision = revisionById(tx.db, request.revisionId);
        if (!revision) return;
        finishCall(
          tx.db,
          {
            id: request.id,
            task: request.task,
            revision,
            endpoint,
            jobId: request.job.id,
            attemptId: request.job.attemptId,
          },
          this.workNow(),
          'indeterminate',
          usage?.tokens,
          usage?.charge,
          usage?.diagnostics,
        );
        this.runtime.recoverSettlement(tx, request, admission, revision);
      });
    });
    return { status: 'blocked', reason: 'ai-endpoint-paused:' + endpoint.id };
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
    settle?: (result: CallResult, admission?: Admission) => CallResult,
  ) {
    const state = {
      request,
      guards,
      admission: undefined as Admission | undefined,
      basisWait: undefined as string | undefined,
    };
    this.#requests.set(request.id, state);
    try {
      const result = await call(request, signal);
      try {
        return settle ? settle(result, state.admission) : result;
      } catch (error) {
        const identity: DispatchIdentity = {
          id: request.id,
          job: request.job,
          task: request.task,
          revisionId: request.revisionId,
          ...(request.basis && { basis: request.basis }),
        };
        if (state.admission && !request.probe && request.basis) {
          return this.#parkFailedSettlement(
            identity,
            state.admission,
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
        if (state.admission)
          this.runtime.failClosed(state.admission.target.connection.id);
        throw error;
      }
    } finally {
      this.#requests.delete(request.id);
      if (state.basisWait || (state.admission && !request.probe)) {
        try {
          this.database.transaction((tx) => {
            if (state.basisWait) this.jobs.retireWake(tx, state.basisWait);
            if (state.admission && !request.probe)
              this.jobs.unblock(
                tx,
                rejectionCapacityWait(
                  state.admission.target.endpoint.id,
                  request.inference.kind,
                ),
              );
          });
        } catch {
          if (state.admission)
            this.runtime.failClosed(state.admission.target.connection.id);
        }
      }
    }
  }
  #target(db: ReadDatabase, request: DispatchIdentity): ApiModel | Unusable {
    if (!request.probe) return approved(db, request);
    const probe = this.runtime.probeTarget(db, request.probe);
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
      const { revision, connection, endpoint, credential, nativeSchema } =
        target;
      return {
        status: 'inspect',
        value: {
          revision,
          endpoint,
          binding: connection.activeBinding!,
          nativeSchema,
          ...(credential && {
            credential: {
              id: credential.id,
              secretRef: credential.secretRef,
              version: credential.version,
            },
          }),
        },
      };
    });
  }
  begin({ request, observed }: BeginCall): CallObservation {
    return this.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, request.job)) return { status: 'stopped' };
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
      const { revision, connection, endpoint, credential } = target;
      if (
        connection.activeBinding !== observed.binding ||
        endpoint.version !== observed.endpointVersion ||
        (credential?.version ?? null) !== observed.credentialVersion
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
            other.admission?.target.endpoint.id === endpoint.id &&
            other.request.inference.kind === state.request.inference.kind,
        ).length;
        const full = this.runtime.streakFull(
          tx.db,
          target,
          state.request.inference.kind,
          inFlight,
        );
        if (full) return { status: 'blocked', reason: full };
      }
      const now = Date.now();
      if (!endpoint.allowInsecureLoopback && !observed.keyPresent) {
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
      if (request.probe) {
        const probe = this.runtime.probeTarget(tx.db, request.probe);
        if (
          !probe ||
          !this.runtime.beginProbe(tx, probe, this.workNow(), request)
        )
          return { status: 'recheck' };
      }
      const admission = this.runtime.reserve(tx, state.request, target);
      startCall(
        tx.db,
        {
          id: request.id,
          ...(request.probe
            ? { attemptKind: 'probe' as const, jobId: null }
            : { jobId: request.job.id }),
          attemptId: request.job.attemptId,
          task: request.task,
          revision,
          endpoint,
        },
        now,
      );
      this.database.afterCommit(tx, () => {
        state.admission = admission;
      });
      return { status: 'dispatch' };
    });
  }
}

const apiTiming = { waitMs: 150_000, headroomMs: 65_000, guardMs: 60_000 };

const staleAuthorization = Symbol('stale-authorization');
export class AiJobs {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly call: CallPort,
    private readonly dispatch: AiDispatchWriter,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    private readonly log?: (event: JobEvent) => void,
  ) {
    dispatch.runtime.register((ctx, request, guards) =>
      this.#runProbe(ctx, request, guards),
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
    const destination = this.#destination(request.probe.endpointId);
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
              if (result.status !== 'response' && result.status !== 'failure')
                return result;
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
                  {
                    id: request.id,
                    jobId: null,
                    attemptKind: 'probe',
                    attemptId: request.job.attemptId,
                    task: request.task,
                    revision,
                    endpoint: admission?.target.endpoint,
                  },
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
                if (!signal.aborted && this.jobs.ownsAttempt(tx, request.job))
                  this.dispatch.runtime.finishProbe(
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
              return result;
            },
          ),
        apiTiming,
      )
      .then(() => undefined)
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
    invalid?: InvalidOutputReason,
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

  #destination(endpointId: string) {
    const destination = 'ai:' + endpointId;
    this.jobs.ensureDestination(destination, {
      burst: 2,
      ratePerSecond: 2,
      maxInFlight: 2,
    });
    return destination;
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
          if (result.success && validate(result.data))
            return { value: result.data };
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
    parse: (body: string | null) => { value: T } | undefined,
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
      const target = apiModel(selected);
      if (choice.status !== 'ready' || !target) {
        // Say that this check waits for the switch. Turning AI on wakes it.
        if (choice.status === 'off')
          whileCurrent((tx) =>
            retries.parkBeforeSend(
              tx,
              identity,
              connection.id,
              String(connection.activeBinding),
              0,
              'needs-setup',
            ),
          );
        return { kind: 'blocked', reason: blockedReason } as const;
      }
      whileCurrent((tx) =>
        retries.observeExecution(tx, identity, connection.id),
      );
      const parkProvider = (reason: string) =>
        reason.startsWith('ai-endpoint-paused:')
          ? (whileCurrent((tx) =>
              this.dispatch.runtime.parkPaused(tx, identity, revision),
            ) ?? reason)
          : reason;
      const runtimeBlock = ctx.read((db) =>
        this.dispatch.runtime.block(db, target, basis, {
          key: ctx.job.key,
          revisionId: revision.id,
        }),
      );
      if (runtimeBlock)
        return { kind: 'blocked', reason: parkProvider(runtimeBlock) } as const;
      const destination = this.#destination(target.endpoint.id);
      const repairing =
        invalid > 0 ||
        ctx.read((db) => retries.basis(db, basis)?.mode === 'repair');
      const response = await ctx
        .call(
          destination,
          async (signal) => {
            let parsed: { value: T } | undefined;
            let invalidReason: InvalidOutputReason | undefined;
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
                if (result.status !== 'response' && result.status !== 'failure')
                  return result;
                if (result.status === 'response') {
                  invalidReason =
                    result.diagnostics?.invalidOutputReason ?? undefined;
                  if (!invalidReason) parsed = parse(result.body);
                  if (!parsed && !invalidReason)
                    invalidReason =
                      result.body !== null && !result.body.trim()
                        ? 'empty'
                        : 'schema-mismatch';
                }
                this.database.transaction((tx) => {
                  const call = {
                    id: request.id,
                    jobId: ctx.job.id,
                    attemptId: ctx.job.attemptId,
                    task,
                    revision,
                    endpoint: target.endpoint,
                  };
                  const accepted = !!parsed;
                  const settled =
                    admission &&
                    this.dispatch.runtime.settle(
                      tx,
                      admission,
                      request,
                      revision,
                      this.dispatch.workNow(),
                      {
                        usable: !!parsed,
                        failure:
                          result.status === 'failure'
                            ? result.diagnostics
                            : undefined,
                        invalid: invalidReason,
                        obsolete:
                          !guards.accessIntact(tx.db) ||
                          !guards.notSuperseded(tx.db),
                      },
                    );
                  settledReason = settled?.reason;
                  this.#logOutcome(
                    tx,
                    request,
                    settledReason?.startsWith('ai-endpoint-paused:')
                      ? 'endpoint-paused'
                      : settledReason?.startsWith('ai-failed-input:')
                        ? 'input-stopped'
                        : result.status === 'failure'
                          ? 'failed'
                          : accepted
                            ? 'success'
                            : 'invalid-output',
                    settled?.failure ??
                      (result.status === 'failure'
                        ? result.diagnostics
                        : undefined),
                    invalidReason,
                  );
                  if (result.status === 'response') {
                    finishCall(
                      tx.db,
                      call,
                      result.finishedAtMs,
                      accepted ? 'success' : 'invalid-output',
                      result.tokens,
                      result.charge,
                      {
                        ...result.diagnostics,
                        invalidOutputReason: invalidReason ?? null,
                      },
                    );
                  } else {
                    finishCall(
                      tx.db,
                      call,
                      result.finishedAtMs,
                      'failed',
                      undefined,
                      undefined,
                      {
                        ...result.diagnostics,
                        ...settled?.failure,
                        ...(settled?.repeat && {
                          failureDetail: 'repeat-after-healthy-probe',
                        }),
                      },
                    );
                    if (
                      result.rejected &&
                      admission &&
                      !signal.aborted &&
                      this.jobs.ownsAttempt(tx, request.job)
                    ) {
                      rejectModel(
                        tx,
                        revision.id,
                        admission.target.connection.activeBinding!,
                        {
                          status: 'invalid',
                          reason: result.rejected.reason,
                          checkedAt: result.finishedAtMs,
                        },
                        this.dispatch.unblock(tx),
                      );
                      this.readinessChanged?.(tx);
                    }
                  }
                });
                return result;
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
            if (result.status !== 'response') return result;
            return {
              status: 'checked' as const,
              parsed,
            };
          },
          apiTiming,
        )
        .catch((error) => {
          if (!(error instanceof DestinationWaitElapsed)) throw error;
          return { status: 'capacity-deferred', until: error.until } as const;
        });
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
          reason: parkProvider(response.reason),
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
          return current?.revision.id === revision.id &&
            current.connection.activeBinding === connection.activeBinding
            ? undefined
            : blockedReason;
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
