import { randomUUID } from 'node:crypto';
import {
  blockedRoute,
  blockedSpace,
  type BasisReference,
  type FailureDiagnostics,
  type InvalidOutputReason,
  type OutputDiagnostics,
  dispatchTarget,
  findPin,
  finishCall,
  pinExecution,
  provenance,
  reconcileMissing,
  rejectGeneration,
  resolveTask,
  revisionById,
  selectRevision,
  startCall,
  type Charge,
  type Revision,
  type Task,
  type Tokens,
  type Reason,
  type Recipe,
  type Binding,
  type RuntimeCheck,
  aiSubscriptionCalls,
  rejectCallPlacement,
  snapshot,
  subscription,
  subscriptionRecipes,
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
  modelInputWait,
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
import { eq } from 'drizzle-orm';
import {
  currentSubscription,
  holdExpiredTeamPermission,
  subscriptionOwnerBlock,
  teamTrialRank,
  subscriptionInputWait,
  possiblySent,
  recordPreSendFailure,
  recordTeamDispatch,
  recordTeamMismatch,
  markSubscriptionTrial,
  teamSplitBudgetId,
  teamSplitInputWait,
  stopTeamSplitPlacement,
  reserveSubscription,
  settleSubscription,
} from './ai-subscription.js';
import { z } from 'zod';
import {
  AiRuntime,
  callBasis,
  rejectionCapacityWait,
  type Admission,
} from './ai-runtime.js';
import { teamDestination } from './ai-check-retry.js';

type Job = JobContext['job'];
type StatusEvidence = ReadonlyArray<{
  materialRef: string;
  observedVersion: number;
  accessEpoch: number;
}>;
type AiGuards = DomainGuards & {
  dispatchBlock?(db: ReadDatabase): string | undefined;
  onTeamSplitStopped?(tx: DatabaseTransaction): void;
  statusEvidence?: StatusEvidence;
};
export type Inference =
  | {
      kind: 'language';
      prompt: string;
      jsonSchema: Record<string, unknown>;
      outputLimit?: number;
    }
  | { kind: 'embedding'; inputs: string[] };
export type DispatchIdentity = {
  id: string;
  job: Job;
  task: Task;
  revisionId: string;
  spaceId?: string;
  basis?: BasisReference & { input?: string };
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
type Missing = { id: string; version: number };
export type CallInspection = {
  revision: Revision;
  endpointVersion: number;
  nativeSchema: boolean | null;
  credential?: { id: string; version: number; secretRef: string };
  subscription?: {
    binding: Binding;
    generation: number;
    check: RuntimeCheck;
    recipe: Recipe;
  };
};
type Observed = {
  endpointVersion: number;
  credentialVersion: number | null;
  keyPresent: boolean;
  subscription?: { binding: number; generation: number; check: RuntimeCheck };
};
export type BeginCall = { request: DispatchIdentity; observed: Observed };
type Unusable =
  | { status: 'withdrawn'; missing?: Missing }
  | { status: 'recheck' }
  | { status: 'credential-unavailable'; credential?: Missing }
  | { status: 'restricted' }
  | { status: 'blocked'; reason: string }
  | { status: 'stopped' };
export type CallObservation =
  | Unusable
  | { status: 'dispatch'; subscriptionExpiresAt?: number | null }
  | { status: 'inspect'; value: CallInspection };
type TeamHandoff = 'confirmed' | 'not-sent' | 'indeterminate';
export type CallResult =
  | Unusable
  | {
      status: 'response';
      finishedAtMs: number;
      body: string | number[][] | null;
      tokens: Tokens;
      charge?: Charge;
      continuation?: boolean;
      listPriceEligible?: boolean;
      diagnostics?: OutputDiagnostics;
      subscriptionGeneration?: number;
      teamHandoff?: TeamHandoff;
    }
  | {
      status: 'failure';
      finishedAtMs: number;
      retryAfterMs?: number;
      subscriptionGeneration?: number;
      teamHandoff?: TeamHandoff;
      subscriptionFailure?:
        | 'quota'
        | 'timeout'
        | 'input-too-long'
        | 'ambiguous'
        | 'identity-or-billing'
        | 'pre-send'
        | 'withdrawn-before-send';
      diagnostics?: FailureDiagnostics;
      rejected?: {
        reason: Reason;
        endpointVersion: number;
        credentialVersion: number | null;
      };
    };
export type CallPort = (
  request: CallRequest,
  signal: AbortSignal,
) => Promise<CallResult>;

function currentTarget(
  db: Parameters<typeof dispatchTarget>[0],
  request: DispatchIdentity,
) {
  const resolution = selectRevision(
    db,
    request.job,
    request.task,
    request.spaceId,
  );
  if (!resolution.revision || resolution.revision.id !== request.revisionId)
    return;
  return {
    resolution,
    revision: resolution.revision,
    target: dispatchTarget(db, resolution.revision),
  };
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
      teamGeneration: number | undefined;
      basisWait: string | undefined;
    }
  >();
  readonly runtime: AiRuntime;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    readonly workNow = Date.now,
    private readonly teamRecoveryNeeded?: () => void,
  ) {
    this.runtime = new AiRuntime(jobs, workNow);
    this.runtime.retries.teamTrialInterrupted = (tx) =>
      this.database.afterCommit(tx, () => this.teamRecoveryNeeded?.());
  }

  #retryStorageWrites() {
    if (this.#storageTimer) return;
    this.#storageTimer = setTimeout(() => {
      this.#storageTimer = undefined;
      for (const [endpoint, pending] of this.#failedSettlements) {
        while (pending.length) {
          try {
            pending[0]!();
            pending.shift();
          } catch {
            break;
          }
        }
        if (!pending.length) {
          this.#failedSettlements.delete(endpoint);
          this.runtime.storageRecovered(endpoint);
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
    const endpoint = admission.target.endpoint.id;
    this.#queueStorageWrite(endpoint, () => {
      this.database.transaction((tx) => {
        const revision = revisionById(tx.db, request.revisionId);
        if (!revision) return;
        finishCall(
          tx.db,
          {
            id: request.id,
            task: request.task,
            revision,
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
    return { status: 'blocked', reason: 'ai-endpoint-paused:' + endpoint };
  }

  #queueStorageWrite(destination: string, write: () => void) {
    this.runtime.failClosed(destination);
    const pending = this.#failedSettlements.get(destination) ?? [];
    pending.push(write);
    this.#failedSettlements.set(destination, pending);
    this.#retryStorageWrites();
  }

  #parkFailedTeamSettlement(
    request: DispatchIdentity,
    generation: number,
    usage:
      | { tokens: Tokens; charge?: Charge; diagnostics?: OutputDiagnostics }
      | undefined,
  ): CallResult {
    this.#queueStorageWrite(teamDestination, () =>
      this.database.transaction((tx) => {
        const revision = revisionById(tx.db, request.revisionId);
        if (!revision) return;
        finishCall(
          tx.db,
          {
            id: request.id,
            task: request.task,
            revision,
            jobId: request.job.id,
            attemptId: request.job.attemptId,
          },
          this.workNow(),
          'indeterminate',
          usage?.tokens,
          usage?.charge,
          usage?.diagnostics,
        );
        settleSubscription(tx, request.id, Date.now(), 'ambiguous', undefined, {
          handoff: usage ? 'confirmed' : 'indeterminate',
        });
        this.runtime.retries.finish(tx, request, {
          kind: 'unanswered',
          reason: 'storage',
        });
        recordPreSendFailure(tx, generation, Date.now());
        this.database.afterCommit(tx, () => this.teamRecoveryNeeded?.());
      }),
    );
    return { status: 'blocked', reason: blockedRoute(request.task) };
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
      teamGeneration: undefined as number | undefined,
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
        if (state.teamGeneration !== undefined) {
          return this.#parkFailedTeamSettlement(
            identity,
            state.teamGeneration,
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
          this.runtime.failClosed(state.admission.target.endpoint.id);
        if (request.probe) this.runtime.failClosed(request.probe.endpointId);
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
            this.runtime.failClosed(state.admission.target.endpoint.id);
        }
      }
    }
  }
  inspect(request: DispatchIdentity): CallObservation {
    return this.database.readCommitted((db) => {
      const current = request.probe
        ? this.runtime.probeTarget(db, request.probe)
        : currentTarget(db, request);
      if (!current) return { status: 'recheck' };
      if (current.target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (current.target.kind === 'local') return { status: 'stopped' };
      const held = request.basis && subscriptionInputWait(db, request.basis);
      if (held) return { status: 'blocked', reason: held };
      if (current.target.kind === 'subscription') {
        if (this.runtime.storageSince(teamDestination) !== undefined)
          return { status: 'blocked', reason: blockedRoute(request.task) };
        const retry =
          request.basis && this.runtime.retries.block(db, request.basis);
        if (retry) return { status: 'blocked', reason: retry };
        if (current.revision.id !== request.revisionId)
          return { status: 'recheck' };
        const stopped =
          request.recipe === 'grouping-split' &&
          request.basis &&
          teamSplitInputWait(db, request.basis);
        if (stopped) return { status: 'blocked', reason: stopped };
        if (possiblySent(db, this.#requests))
          return { status: 'blocked', reason: blockedRoute(request.task) };
        const ready =
          request.task !== 'embedding' &&
          request.recipe &&
          currentSubscription(
            db,
            request.task,
            current.revision,
            request.recipe,
            Date.now(),
            true,
          );
        return ready
          ? {
              status: 'inspect',
              value: {
                revision: current.revision,
                endpointVersion: 0,
                nativeSchema: null,
                subscription: ready,
              },
            }
          : { status: 'blocked', reason: blockedRoute(request.task) };
      }
      if (current.revision.id !== request.revisionId)
        return { status: 'recheck' };
      const reason =
        !request.probe &&
        this.runtime.block(db, current.target, request.basis, {
          key: request.job.key,
          revisionId: request.revisionId,
        });
      if (reason) return { status: 'blocked', reason };
      const { endpoint, credential, nativeSchema } = current.target;
      return {
        status: 'inspect',
        value: {
          revision: current.revision,
          endpointVersion: endpoint.version,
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
      if (!state || state.admission || state.teamGeneration !== undefined)
        return { status: 'stopped' };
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

      const probe =
        request.probe && this.runtime.probeTarget(tx.db, request.probe);
      const current = request.probe ? probe : currentTarget(tx.db, request);
      if (!current) return { status: 'recheck' };
      const { target, revision } = current;
      if (revision.id !== request.revisionId) return { status: 'recheck' };
      if (target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (target.kind === 'local') return { status: 'stopped' };
      const basis = state.request.basis;
      const held = basis && subscriptionInputWait(tx.db, basis);
      if (held) return { status: 'blocked', reason: held };
      if (target.kind === 'subscription') {
        if (this.runtime.storageSince(teamDestination) !== undefined)
          return { status: 'blocked', reason: blockedRoute(request.task) };
        const retry = basis && this.runtime.retries.block(tx.db, basis);
        if (retry) return { status: 'blocked', reason: retry };
        if (possiblySent(tx.db, this.#requests))
          return { status: 'blocked', reason: blockedRoute(request.task) };
        const task = request.task;
        const recipe = state.request.recipe;
        const seen = observed.subscription;
        if (
          task === 'embedding' ||
          !recipe ||
          !seen ||
          !basis?.input ||
          state.request.inference.kind !== 'language'
        )
          return { status: 'blocked', reason: blockedRoute(task) };
        const ready = currentSubscription(
          tx.db,
          task,
          revision,
          recipe,
          Date.now(),
          true,
        );
        if (
          !ready ||
          ready.generation !== seen.generation ||
          ready.binding.revision !== seen.binding ||
          JSON.stringify(ready.check) !== JSON.stringify(seen.check)
        )
          return { status: 'blocked', reason: blockedRoute(task) };
        const team = subscription(tx.db);
        if (team.availability?.stage === 'trial') {
          const rank = teamTrialRank(
            team,
            state.request.owner?.address ?? basis.logicalKey,
            this.runtime.retries.basis(tx.db, basis)?.phase ?? 0,
          );
          // Prefer eligible unaffected work already in preparation. Do not
          // wait for an unseen or unauthorized carrier or preempt a trial.
          const fresh =
            rank > 0 &&
            [...this.#requests.values()].find((other) => {
              if (
                other === state ||
                other.teamGeneration !== undefined ||
                !other.request.recipe ||
                other.request.task === 'embedding' ||
                !other.request.basis ||
                !this.jobs.ownsAttempt(tx, other.request.job)
              )
                return false;
              const retry = this.runtime.retries.basis(
                tx.db,
                other.request.basis,
              );
              if (
                this.runtime.retries.block(tx.db, other.request.basis) ||
                teamTrialRank(
                  team,
                  other.request.owner?.address ??
                    other.request.basis.logicalKey,
                  retry?.phase ?? 0,
                ) >= rank
              )
                return false;
              const target = currentTarget(tx.db, other.request);
              return (
                target?.target.kind === 'subscription' &&
                !!currentSubscription(
                  tx.db,
                  other.request.task,
                  target.revision,
                  other.request.recipe,
                  Date.now(),
                  true,
                ) &&
                other.guards.accessIntact(tx.db) &&
                other.guards.notSuperseded(tx.db) &&
                other.guards.inputsUnchanged(tx.db) &&
                !other.guards.dispatchBlock?.(tx.db)
              );
            });
          if (fresh) {
            this.runtime.retries.parkBeforeSend(
              tx,
              state.request,
              teamDestination,
              String(ready.binding.revision),
              ready.generation,
              'session',
            );
            const reason = 'ai-input-in-flight:' + fresh.request.id;
            fresh.basisWait = reason;
            return { status: 'blocked', reason };
          }
        }
        const row = snapshot(tx.db).routes.find(
          (route) => route.task === task,
        )!;
        const budgetId =
          recipe === 'grouping-split'
            ? teamSplitBudgetId(basis.input)
            : basis.id;
        const wait = reserveSubscription(
          tx,
          {
            id: request.id,
            recipe,
            basis: budgetId,
            input: basis.input,
            binding: ready.binding.revision,
            generation: ready.generation,
            status: 'possible',
          },
          { id: budgetId, logicalKey: basis.logicalKey },
          request.job.key,
          { task, revisionId: revision.id, routeVersion: row.version },
        );
        if (wait) return { status: 'blocked', reason: wait };
        this.runtime.retries.start(
          tx,
          state.request,
          teamDestination,
          String(ready.binding.revision),
          ready.generation,
        );
        markSubscriptionTrial(tx, request.id);
        this.database.afterCommit(tx, () => {
          state.teamGeneration = ready.generation;
        });
        const now = Date.now();
        pinExecution(tx.db, request.job, task, revision.id, now);
        startCall(
          tx.db,
          {
            id: request.id,
            jobId: request.job.id,
            attemptId: request.job.attemptId,
            task,
            revision,
          },
          now,
        );
        return { status: 'dispatch', subscriptionExpiresAt: ready.expiresAt };
      }
      if (
        target.endpoint.version !== observed.endpointVersion ||
        (target.credential?.version ?? null) !== observed.credentialVersion
      )
        return { status: 'recheck' };
      const reason =
        !probe &&
        this.runtime.block(tx.db, target, state.request.basis, {
          key: request.job.key,
          revisionId: request.revisionId,
        });
      if (reason) return { status: 'blocked', reason };
      if (!probe) {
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
            other.admission?.target.endpoint.id === target.endpoint.id &&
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
      if (!target.endpoint.allowInsecureLoopback && !observed.keyPresent) {
        const missing = target.credential && {
          id: target.credential.id,
          version: target.credential.version,
        };
        if ('resolution' in current && !current.resolution.pinned && missing) {
          reconcileMissing(tx, missing.id, missing.version, now, (task) =>
            this.jobs.unblock(tx, blockedRoute(task)),
          );
          this.readinessChanged?.(tx);
        }
        return { status: 'withdrawn', ...(missing && { missing }) };
      }
      if (probe && !this.runtime.beginProbe(tx, probe, this.workNow(), request))
        return { status: 'recheck' };
      const admission = this.runtime.reserve(tx, state.request, target);
      if (!probe)
        pinExecution(tx.db, request.job, request.task, revision.id, now);
      startCall(
        tx.db,
        {
          id: request.id,
          ...(probe
            ? { attemptKind: 'probe' as const, jobId: null }
            : { jobId: request.job.id }),
          attemptId: request.job.attemptId,
          task: request.task,
          revision,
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
const teamTiming = { waitMs: 180_000, headroomMs: 115_000, guardMs: 110_000 };

const staleWithdrawal = Symbol('stale-withdrawal');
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
        undefined,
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
    if (revision?.target.kind !== 'remote') return;
    const destination = this.#destination(revision.target.endpointId);
    return ctx
      .call(
        destination,
        (signal) =>
          this.dispatch.dispatch(
            request,
            signal,
            guards,
            this.call,
            (result) => {
              if (result.status !== 'response' && result.status !== 'failure')
                return result;
              let valid = false;
              if (
                result.status === 'response' &&
                !result.diagnostics?.invalidOutputReason
              ) {
                if (request.inference.kind === 'embedding')
                  valid = Array.isArray(result.body);
                else {
                  try {
                    valid = z
                      .strictObject({ ok: z.literal(true) })
                      .safeParse(
                        JSON.parse(
                          typeof result.body === 'string'
                            ? result.body
                            : 'null',
                        ),
                      ).success;
                  } catch {
                    /* Never persist provider text. */
                  }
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
    task: Exclude<Task, 'embedding'>,
    input: string,
    schema: z.ZodType<T>,
    guards: AiGuards,
    payload: unknown,
    validate: (value: T) => boolean = () => true,
    outputLimit?: number,
    recipe: Recipe = subscriptionRecipes[task][0]!,
  ) {
    const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' });
    delete jsonSchema.$schema;
    return this.#run(
      ctx,
      task,
      {
        kind: 'language',
        prompt: input,
        jsonSchema,
        ...(outputLimit !== undefined && { outputLimit }),
      },
      (body) => {
        if (typeof body !== 'string') return;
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
      undefined,
      recipe,
    );
  }
  embed(
    ctx: JobContext,
    inputs: string[],
    guards: AiGuards,
    payload: unknown,
    target?: { spaceId: string; revisionId: string },
  ) {
    return this.#run(
      ctx,
      'embedding',
      { kind: 'embedding', inputs },
      (body) => (Array.isArray(body) ? { value: body } : undefined),
      guards,
      payload,
      0,
      target,
    );
  }
  async #run<T>(
    ctx: JobContext,
    task: Task,
    inference: Inference,
    parse: (body: string | number[][] | null) => { value: T } | undefined,
    guards: AiGuards,
    payload: unknown,
    repairs: number,
    embeddingTarget?: { spaceId: string; revisionId: string },
    recipe?: Recipe,
  ) {
    const spaceId = embeddingTarget?.spaceId;
    const blockedReason = spaceId ? blockedSpace(spaceId) : blockedRoute(task);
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
      const resolved = ctx.read((db) => {
        const selected = selectRevision(db, ctx.job, task, spaceId);
        if (selected.revision || spaceId || task === 'embedding')
          return selected;
        const entry = snapshot(db);
        const route = entry.routes.find((item) => item.task === task);
        const revision = entry.revisions.find(
          (item) =>
            item.id ===
            entry.profiles.find((p) => p.id === route?.profileId)
              ?.currentRevisionId,
        );
        return revision?.target.kind === 'subscription' &&
          entry.team.previouslyEnabled.some(
            (prior) =>
              prior.task === task &&
              prior.revisionId === revision.id &&
              prior.routeVersion === route?.version,
          )
          ? { ...selected, revision }
          : selected;
      });
      if (!resolved.revision)
        return { kind: 'blocked', reason: blockedReason } as const;
      const revision = resolved.revision;
      if (embeddingTarget && revision.id !== embeddingTarget.revisionId)
        return this.#refreshSelection(ctx, guards, payload);
      if (revision.target.kind === 'local')
        return { kind: 'blocked', reason: blockedReason } as const;
      const team = revision.target.kind === 'subscription';
      const teamSplit = team && recipe === 'grouping-split';
      if (team && (task === 'embedding' || !recipe || !ctx.protectPublication))
        return { kind: 'blocked', reason: blockedReason } as const;
      if (
        team &&
        resolved.pinned &&
        ctx.read((db) => {
          const state = snapshot(db);
          const route = state.routes.find((r) => r.task === task);
          return (
            state.profiles.find((p) => p.id === route?.profileId)
              ?.currentRevisionId !== revision.id
          );
        })
      )
        return this.#refreshSelection(ctx, guards, payload, true);
      const basis = callBasis(
        ctx.job,
        task,
        revision.id,
        inference,
        spaceId,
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
        if (task === 'grouping-judge' || task === 'embedding') return;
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
        ...(owner && { owner }),
        ...(recipe && { recipe }),
        ...(spaceId && { spaceId }),
      };
      this.database.transaction((tx) => {
        if (
          this.jobs.ownsAttempt(tx, ctx.job) &&
          guards.accessIntact(tx.db) &&
          guards.notSuperseded(tx.db) &&
          guards.inputsUnchanged(tx.db)
        ) {
          const target = dispatchTarget(tx.db, revision);
          if (target.kind === 'subscription')
            holdExpiredTeamPermission(tx, Date.now());
          if (target.kind === 'remote' || target.kind === 'subscription')
            this.dispatch.runtime.retries.observeExecution(
              tx,
              identity,
              target.kind === 'remote' ? target.endpoint.id : teamDestination,
            );
        }
      });
      const parkProvider = (reason: string) => {
        if (
          !reason.startsWith('ai-endpoint-paused:') &&
          !(team && reason === blockedReason)
        )
          return reason;
        return this.database.transaction((tx) => {
          if (
            !this.jobs.ownsAttempt(tx, ctx.job) ||
            !guards.accessIntact(tx.db) ||
            !guards.notSuperseded(tx.db) ||
            !guards.inputsUnchanged(tx.db)
          )
            return reason;
          if (team) {
            const state = subscription(tx.db);
            const ownerBlock = subscriptionOwnerBlock(state, Date.now());
            if (!state.binding || (!state.availability && !ownerBlock))
              return reason;
            const parked = this.dispatch.runtime.retries.parkBeforeSend(
              tx,
              identity,
              teamDestination,
              String(state.binding.revision),
              state.generation,
              ownerBlock ?? state.availability?.reason ?? 'session',
            );
            // A deliberate disable still wakes through the route on Enable.
            // The retry row remains only as status and slot evidence meanwhile.
            return state.disabled && !state.pause ? reason : (parked ?? reason);
          }
          return (
            this.dispatch.runtime.parkPaused(tx, identity, revision) ?? reason
          );
        });
      };
      const runtimeBlock = ctx.read((db) => {
        const held = subscriptionInputWait(db, basis);
        if (held) return held;
        const target = dispatchTarget(db, revision);
        if (target.kind === 'subscription') {
          const state = subscription(db);
          if (
            state.pause ||
            subscriptionOwnerBlock(state, Date.now()) ||
            state.availability?.stage === 'inspect'
          )
            return blockedReason;
          return this.dispatch.runtime.retries.block(db, basis);
        }
        if (target.kind === 'remote')
          return this.dispatch.runtime.block(db, target, basis, {
            key: ctx.job.key,
            revisionId: revision.id,
          });
      });
      if (runtimeBlock)
        return { kind: 'blocked', reason: parkProvider(runtimeBlock) } as const;
      const destination = this.#destination(
        revision.target.kind === 'remote'
          ? revision.target.endpointId
          : 'subscription:claude-team',
      );
      const repairing =
        invalid > 0 ||
        ctx.read(
          (db) =>
            this.dispatch.runtime.retries.basis(db, basis)?.mode === 'repair',
        );
      const response = await ctx
        .call(
          destination,
          async (signal) => {
            let parsed: { value: T } | undefined;
            let invalidReason: InvalidOutputReason | undefined;
            let settledReason: string | undefined;
            const request = {
              ...identity,
              inference:
                inference.kind === 'language' && repairing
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
                      typeof result.body === 'string' && !result.body.trim()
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
                  };
                  const accepted = !!parsed;
                  const wasTrial =
                    team &&
                    subscription(tx.db).availability?.trialCall === request.id;
                  if (team) {
                    const reserved = tx.db
                      .select()
                      .from(aiSubscriptionCalls)
                      .where(eq(aiSubscriptionCalls.id, request.id))
                      .get();
                    if (
                      !reserved &&
                      !(
                        result.status === 'failure' &&
                        [
                          'pre-send',
                          'withdrawn-before-send',
                          'identity-or-billing',
                          'input-too-long',
                        ].includes(result.subscriptionFailure ?? '')
                      )
                    )
                      throw new Error(
                        'Subscription response without admission',
                      );
                    if (
                      !reserved &&
                      result.status === 'failure' &&
                      result.subscriptionGeneration !== undefined &&
                      result.subscriptionFailure === 'pre-send'
                    )
                      recordPreSendFailure(
                        tx,
                        result.subscriptionGeneration,
                        Date.now(),
                      );
                    if (
                      !reserved &&
                      result.status === 'failure' &&
                      result.subscriptionFailure === 'identity-or-billing' &&
                      result.subscriptionGeneration !== undefined
                    )
                      recordTeamMismatch(
                        tx,
                        result.subscriptionGeneration,
                        Date.now(),
                      );
                    if (
                      result.status !== 'failure' ||
                      result.subscriptionFailure !== 'identity-or-billing'
                    )
                      holdExpiredTeamPermission(tx, Date.now());
                    const configured = snapshot(tx.db);
                    const selection = configured.routes.find(
                      (item) => item.task === task,
                    );
                    const workCurrent =
                      guards.accessIntact(tx.db) &&
                      guards.notSuperseded(tx.db) &&
                      guards.inputsUnchanged(tx.db) &&
                      configured.profiles.find(
                        (profile) => profile.id === selection?.profileId,
                      )?.currentRevisionId === revision.id;
                    const ownerBlock = subscriptionOwnerBlock(
                      subscription(tx.db),
                      Date.now(),
                    );
                    const current =
                      result.status === 'response' &&
                      reserved?.status === 'possible' &&
                      subscription(tx.db).generation === reserved.generation &&
                      task !== 'embedding' &&
                      recipe &&
                      currentSubscription(
                        tx.db,
                        task,
                        revision,
                        recipe,
                        Date.now(),
                      ) &&
                      !signal.aborted &&
                      this.jobs.ownsAttempt(tx, request.job) &&
                      this.database.read(
                        (db) =>
                          guards.accessIntact(db) &&
                          guards.notSuperseded(db) &&
                          guards.inputsUnchanged(db),
                      );
                    if (reserved)
                      settleSubscription(
                        tx,
                        request.id,
                        Date.now(),
                        result.status === 'response'
                          ? current || !ownerBlock
                            ? 'settled'
                            : 'ambiguous'
                          : result.subscriptionFailure === 'input-too-long'
                            ? 'withdrawn-before-send'
                            : result.subscriptionFailure === 'timeout'
                              ? 'ambiguous'
                              : (result.subscriptionFailure ?? 'ambiguous'),
                        current &&
                          invalidReason &&
                          (teamSplit ||
                            !['empty', 'schema-mismatch'].includes(
                              invalidReason,
                            ))
                          ? invalidReason
                          : undefined,
                        {
                          handoff:
                            result.teamHandoff ??
                            (result.status === 'response'
                              ? 'confirmed'
                              : result.subscriptionFailure ===
                                    'withdrawn-before-send' ||
                                  result.subscriptionFailure === 'pre-send'
                                ? 'not-sent'
                                : 'indeterminate'),
                          continuation:
                            result.status === 'response'
                              ? (result.continuation ?? null)
                              : null,
                        },
                      );
                    const retries = this.dispatch.runtime.retries;
                    if (
                      workCurrent &&
                      reserved &&
                      !signal.aborted &&
                      (result.status === 'response' ||
                        ((result.subscriptionFailure === 'ambiguous' ||
                          result.subscriptionFailure === 'timeout') &&
                          result.teamHandoff !== 'not-sent'))
                    )
                      recordTeamDispatch(
                        tx,
                        reserved.generation,
                        request.owner?.address ?? basis.logicalKey,
                        Date.now(),
                        result.status === 'response',
                      );
                    if (!workCurrent)
                      retries.finish(tx, request, { kind: 'retired' });
                    else if (
                      reserved?.status === 'possible' &&
                      result.teamHandoff !== 'not-sent' &&
                      (ownerBlock ||
                        (result.status === 'failure' &&
                          result.subscriptionFailure === 'identity-or-billing'))
                    ) {
                      retries.finish(tx, request, {
                        kind: 'unanswered',
                        reason: ownerBlock ?? 'team-review',
                      });
                      const teamState = subscription(tx.db);
                      settledReason =
                        teamState.disabled && !teamState.pause
                          ? blockedReason
                          : modelInputWait(basis.logicalKey);
                    } else if (result.status === 'failure') {
                      const kind = result.subscriptionFailure;
                      if (
                        kind === 'input-too-long' &&
                        !reserved &&
                        result.subscriptionGeneration !== undefined
                      ) {
                        retries.start(
                          tx,
                          request,
                          teamDestination,
                          String(subscription(tx.db).binding?.revision),
                          result.subscriptionGeneration,
                        );
                        retries.finish(tx, request, {
                          kind: 'stopped',
                          reason: 'input-too-long',
                        });
                        settledReason = modelInputWait(basis.logicalKey);
                      } else if (
                        reserved &&
                        ['ambiguous', 'timeout', 'quota'].includes(
                          kind ?? '',
                        ) &&
                        result.teamHandoff !== 'not-sent'
                      ) {
                        retries.finish(tx, request, {
                          kind: 'unanswered',
                          reason:
                            kind === 'quota'
                              ? 'quota'
                              : kind === 'timeout'
                                ? 'timeout'
                                : 'connection',
                        });
                        settledReason = modelInputWait(basis.logicalKey);
                      } else if (reserved) retries.unused(tx, request);
                    } else if (current) {
                      const unusable = invalidReason;
                      if (
                        unusable &&
                        (teamSplit ||
                          unusable === 'refusal' ||
                          unusable === 'truncated' ||
                          invalid > 0)
                      )
                        retries.finish(tx, request, {
                          kind: 'stopped',
                          reason:
                            unusable === 'refusal' || unusable === 'truncated'
                              ? unusable
                              : 'unreadable',
                        });
                      else
                        retries.finish(
                          tx,
                          request,
                          unusable
                            ? { kind: 'repair', reason: 'unreadable' }
                            : { kind: 'ready' },
                        );
                    }
                    if (!current) {
                      parsed = undefined;
                      settledReason ??= blockedReason;
                    } else if (
                      invalidReason &&
                      (teamSplit ||
                        !['empty', 'schema-mismatch'].includes(invalidReason))
                    ) {
                      if (teamSplit) guards.onTeamSplitStopped?.(tx);
                      settledReason = modelInputWait(basis.logicalKey);
                    }
                  }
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
                  // Team settlement can park without a remote admission.
                  settledReason ??= settled?.reason;
                  if (team) {
                    const availability = subscription(tx.db).availability;
                    if (availability?.stage === 'inspect')
                      this.#logOutcome(tx, request, 'team-session-wait');
                    else if (
                      !availability &&
                      result.status === 'response' &&
                      wasTrial
                    ) {
                      this.dispatch.runtime.retries.wake(tx, teamDestination);
                      for (const selection of subscription(tx.db).grant
                        ?.selections ?? [])
                        this.jobs.unblock(tx, blockedRoute(selection.task));
                    }
                  }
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
                      result.listPriceEligible === true,
                    );
                  } else {
                    finishCall(
                      tx.db,
                      call,
                      result.finishedAtMs,
                      result.subscriptionFailure === 'ambiguous' ||
                        result.subscriptionFailure === 'timeout' ||
                        result.subscriptionFailure === 'identity-or-billing'
                        ? 'indeterminate'
                        : 'failed',
                      undefined,
                      undefined,
                      {
                        ...result.diagnostics,
                        ...settled?.failure,
                        ...(result.subscriptionFailure && {
                          providerErrorCode:
                            'claude-team-' + result.subscriptionFailure,
                        }),
                        ...(settled?.repeat && {
                          failureDetail: 'repeat-after-healthy-probe',
                        }),
                      },
                    );
                    if (
                      result.rejected &&
                      !signal.aborted &&
                      this.jobs.ownsAttempt(tx, request.job)
                    ) {
                      rejectGeneration(
                        tx,
                        revision.id,
                        result.rejected.endpointVersion,
                        result.rejected.credentialVersion,
                        {
                          status: 'invalid',
                          reason: result.rejected.reason,
                          checkedAt: result.finishedAtMs,
                        },
                        (current) =>
                          this.jobs.unblock(tx, blockedRoute(current)),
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
              generation: result.subscriptionGeneration,
              callId: request.id,
            };
          },
          team ? teamTiming : apiTiming,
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
        // current route, even when its overall readiness stayed 'ready'.
        const changed = ctx.read((db) => {
          const current = selectRevision(db, ctx.job, task, spaceId).revision;
          if (!current) return false;
          if (current.id !== revision.id) return true;
          const target = dispatchTarget(db, current);
          return (
            response.credential &&
            target.kind === 'remote' &&
            (target.credential?.id !== response.credential.id ||
              target.credential.version !== response.credential.version)
          );
        });
        if (changed) {
          rechecks++;
          continue;
        }
        return { kind: 'blocked', reason: blockedReason } as const;
      }
      if (response.status === 'blocked') {
        if (
          response.reason.startsWith('ai-failed-input:') &&
          !spaceId &&
          ctx.read((db) => {
            const retry = this.dispatch.runtime.retries.basis(db, basis);
            if (retry && retry.state !== 'stopped') return false;
            const current = resolveTask(db, task).revision;
            return !!current && current.id !== revision.id;
          })
        )
          return this.#refreshSelection(ctx, guards, payload);
        return {
          kind: 'blocked',
          reason: parkProvider(response.reason),
        } as const;
      }
      if (response.status === 'stopped') throw new Error('AI claim stopped');
      if (response.status === 'restricted') {
        if (this.#finishRestricted(ctx, guards))
          return { kind: 'finished' } as const;
        rechecks++;
        continue;
      }
      if (response.status === 'withdrawn') {
        const previous = ctx.read((db) => findPin(db, ctx.job));
        if (!previous)
          return { kind: 'blocked', reason: blockedReason } as const;
        try {
          ctx.commitIfCurrent(guards, (tx) => {
            const pinned = revisionById(tx.db, previous.revisionId);
            if (!pinned) throw new Error('Missing pinned revision');
            const target = dispatchTarget(tx.db, pinned);
            if (target.kind !== 'withdrawn') {
              const missing = response.missing;
              if (
                target.kind !== 'remote' ||
                !missing ||
                target.credential?.id !== missing.id ||
                target.credential.version !== missing.version
              )
                throw staleWithdrawal;
              reconcileMissing(
                tx,
                missing.id,
                missing.version,
                Date.now(),
                (current) => this.jobs.unblock(tx, blockedRoute(current)),
              );
              this.readinessChanged?.(tx);
            }
            tx.recordChange({
              kind: 'ai.job.handoff',
              subjectKind: 'ai-task',
              subjectId: task,
              data: { task, revisionId: pinned.id },
            });
            return continueWith(payload);
          });
          return { kind: 'finished' } as const;
        } catch (error) {
          if (error !== staleWithdrawal) throw error;
          rechecks++;
          continue;
        }
      }
      if (response.parsed) {
        if (
          team &&
          task !== 'embedding' &&
          recipe &&
          response.generation !== undefined
        ) {
          const generation = response.generation;
          ctx.protectPublication?.((db) => {
            const current = currentSubscription(
              db,
              task,
              revision,
              recipe,
              Date.now(),
            );
            return current?.generation === generation
              ? undefined
              : blockedReason;
          });
        } else if (team)
          return { kind: 'blocked', reason: blockedReason } as const;
        return {
          kind: 'result',
          value: response.parsed.value,
          ...(teamSplit && {
            rejectPlacement(tx: DatabaseTransaction) {
              rejectCallPlacement(tx.db, response.callId);
              stopTeamSplitPlacement(tx, basis.input);
              guards.onTeamSplitStopped?.(tx);
            },
          }),
          provenance: provenance(task, revision),
        } as const;
      }
      if (invalid++ >= repairs) throw new Error('AI output validation failed');
    }
    // Every recheck saw a changed capture; let a fresh execution reselect
    // rather than deferring an old target or pin by the clock.
    return this.#refreshSelection(ctx, guards, payload);
  }
  #refreshSelection(
    ctx: JobContext,
    guards: DomainGuards,
    payload: unknown,
    teamRouteChanged = false,
  ) {
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (
        teamRouteChanged &&
        !stale &&
        this.dispatch.runtime.retries.continueRoute(tx, ctx.job, payload)
      )
        return;
      return continueWith(payload);
    });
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
