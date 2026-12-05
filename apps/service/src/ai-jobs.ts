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
} from '@accomplice/ai';
import {
  continueWith,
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
import { z } from 'zod';
import {
  AiRuntime,
  effectiveCallBasis,
  terminalBudget,
  type Admission,
} from './ai-runtime.js';
import { AiSettlements, type SettlementTransition } from './ai-settlements.js';

type Job = JobContext['job'];
type AiGuards = DomainGuards & {
  dispatchBlock?(db: ReadDatabase): string | undefined;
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
  basis?: BasisReference;
  probe?: { endpointId: string; generation: number };
};
export type CallRequest = DispatchIdentity & { inference: Inference };
type Missing = { id: string; version: number };
export type CallInspection = {
  revision: Revision;
  endpointVersion: number;
  nativeSchema: boolean | null;
  credential?: { id: string; version: number; secretRef: string };
};
type Observed = {
  endpointVersion: number;
  credentialVersion: number | null;
  keyPresent: boolean;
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
  | { status: 'dispatch' }
  | { status: 'inspect'; value: CallInspection };
export type CallResult =
  | Unusable
  | {
      status: 'response';
      finishedAtMs: number;
      body: string | number[][] | null;
      tokens: Tokens;
      charge?: Charge;
      diagnostics?: OutputDiagnostics;
    }
  | {
      status: 'failure';
      finishedAtMs: number;
      retryAfterMs?: number;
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
  readonly #requests = new Map<
    string,
    {
      guards: AiGuards;
      request: CallRequest;
      admission: Admission | undefined;
    }
  >();
  readonly runtime: AiRuntime;
  readonly settlements: AiSettlements;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    readonly workNow = Date.now,
    settlementChanged?: (transition: SettlementTransition) => void,
  ) {
    this.runtime = new AiRuntime(jobs, workNow);
    this.settlements = new AiSettlements(
      database,
      jobs,
      this.runtime,
      workNow,
      settlementChanged,
    );
  }
  async dispatch(
    request: CallRequest,
    signal: AbortSignal,
    guards: AiGuards,
    call: CallPort,
    settle?: (
      tx: DatabaseTransaction,
      result: CallResult,
      admission: Admission,
    ) => void,
  ): Promise<CallResult> {
    const state = {
      request,
      guards,
      admission: undefined as Admission | undefined,
    };
    this.#requests.set(request.id, state);
    try {
      let result: CallResult;
      try {
        result = await call(request, signal);
      } catch (error) {
        if (!state.admission) throw error;
        // The broker did not return a definitive outcome after admission.
        result = { status: 'stopped' };
      }
      const admission = state.admission;
      if (!admission) return result;
      const committed = await this.settlements.settle(
        request.id,
        admission,
        signal,
        settle && (result.status === 'response' || result.status === 'failure')
          ? (tx) => settle(tx, result, admission)
          : undefined,
      );
      return committed ? result : { status: 'stopped' };
    } finally {
      this.#requests.delete(request.id);
    }
  }
  block(
    db: ReadDatabase,
    target: Admission['target'],
    request: Pick<DispatchIdentity, 'basis' | 'job' | 'revisionId'>,
  ) {
    const unsettled = this.settlements.block(
      db,
      this.runtime.binding(db, target),
    );
    if (unsettled) return unsettled;
    // Only begin can attach the waiter in the owning call's transaction.
    if (request.basis && this.settlements.basisOwner(db, request.basis.id))
      return;
    return this.runtime.block(db, target, request.basis, {
      key: request.job.key,
      revisionId: request.revisionId,
    });
  }
  inspect(request: DispatchIdentity): CallObservation {
    return this.database.readCommitted((db) => {
      const current = request.probe
        ? this.runtime.probeTarget(db, request.probe)
        : currentTarget(db, request);
      if (!current) return { status: 'recheck' };
      if (current.target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (current.target.kind === 'local') return { status: 'stopped' };
      if (current.revision.id !== request.revisionId)
        return { status: 'recheck' };
      const reason = !request.probe && this.block(db, current.target, request);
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

      const probe =
        request.probe && this.runtime.probeTarget(tx.db, request.probe);
      const current = request.probe ? probe : currentTarget(tx.db, request);
      if (!current) return { status: 'recheck' };
      const { target, revision } = current;
      if (revision.id !== request.revisionId) return { status: 'recheck' };
      if (target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (target.kind === 'local') return { status: 'stopped' };
      if (
        target.endpoint.version !== observed.endpointVersion ||
        (target.credential?.version ?? null) !== observed.credentialVersion
      )
        return { status: 'recheck' };
      const reason = !probe && this.block(tx.db, target, state.request);
      if (reason) return { status: 'blocked', reason };
      if (!probe) {
        const activeBasis =
          state.request.basis &&
          this.settlements.basisOwner(tx.db, state.request.basis.id);
        if (activeBasis)
          return {
            status: 'blocked',
            reason: this.settlements.park(tx, activeBasis),
          };
        const owners = this.settlements.headroomOwners(
          tx.db,
          this.runtime.binding(tx.db, target),
          state.request.inference.kind,
        );
        if (
          owners[0] &&
          this.runtime.streakFull(
            tx.db,
            target,
            state.request.inference.kind,
            owners.length,
          )
        )
          return {
            status: 'blocked',
            reason: this.settlements.park(tx, owners[0]),
          };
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
      if (probe && !this.runtime.beginProbe(tx, probe, this.workNow()))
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
      this.settlements.begin(tx, state.request, admission);
      this.database.afterCommit(tx, () => {
        state.admission = admission;
      });
      return { status: 'dispatch' };
    });
  }
}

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
    dispatch.settlements.register();
  }

  async #runProbe(ctx: JobContext, request: CallRequest, guards: DomainGuards) {
    const revision = ctx.read((db) => revisionById(db, request.revisionId));
    if (revision?.target.kind !== 'remote') return;
    const destination = this.#destination(revision.target.endpointId);
    await ctx.call(destination, (signal) =>
      this.dispatch.dispatch(
        request,
        signal,
        guards,
        this.call,
        (tx, result) => {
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
                      typeof result.body === 'string' ? result.body : 'null',
                    ),
                  ).success;
              } catch {
                /* Never persist provider text. */
              }
            }
          }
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
              result.status === 'failure' ? result.diagnostics : undefined,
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
        },
      ),
    );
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
      const resolved = ctx.read((db) =>
        selectRevision(db, ctx.job, task, spaceId),
      );
      if (!resolved.revision)
        return { kind: 'blocked', reason: blockedReason } as const;
      const revision = resolved.revision;
      if (embeddingTarget && revision.id !== embeddingTarget.revisionId)
        return this.#refreshSelection(ctx, guards, payload);
      if (revision.target.kind !== 'remote')
        return { kind: 'blocked', reason: blockedReason } as const;
      const basis = ctx.read((db) =>
        effectiveCallBasis(
          db,
          ctx.job,
          task,
          revision,
          inference,
          spaceId,
          guards.inputFingerprint,
        ),
      );
      const runtimeBlock = ctx.read((db) => {
        const target = dispatchTarget(db, revision);
        if (target.kind === 'remote')
          return this.dispatch.block(db, target, {
            job: ctx.job,
            basis,
            revisionId: revision.id,
          });
      });
      if (runtimeBlock === terminalBudget) {
        return this.#finishBudgetStop(
          ctx,
          guards,
          task,
          revision.id,
          payload,
          spaceId,
        );
      }
      if (runtimeBlock)
        return { kind: 'blocked', reason: runtimeBlock } as const;
      const destination = this.#destination(revision.target.endpointId);
      const response = await ctx.call(destination, async (signal) => {
        let parsed: { value: T } | undefined;
        let invalidReason: InvalidOutputReason | undefined;
        let settledReason: string | undefined;
        const request = {
          id: randomUUID(),
          job: ctx.job,
          task,
          revisionId: revision.id,
          basis,
          ...(spaceId && { spaceId }),
          inference:
            inference.kind === 'language' && invalid > 0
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
          (tx, result, admission) => {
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
            const call = {
              id: request.id,
              jobId: ctx.job.id,
              attemptId: ctx.job.attemptId,
              task,
              revision,
            };
            const settled = this.dispatch.runtime.settle(
              tx,
              admission,
              request,
              revision,
              this.dispatch.workNow(),
              {
                usable: !!parsed,
                failure:
                  result.status === 'failure' ? result.diagnostics : undefined,
                invalid: invalidReason,
                obsolete:
                  signal.aborted || !this.jobs.ownsAttempt(tx, request.job),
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
                    : parsed
                      ? 'success'
                      : 'invalid-output',
              settled?.failure ??
                (result.status === 'failure' ? result.diagnostics : undefined),
              invalidReason,
            );
            if (result.status === 'response') {
              finishCall(
                tx.db,
                call,
                result.finishedAtMs,
                parsed ? 'success' : 'invalid-output',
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
                  (current) => this.jobs.unblock(tx, blockedRoute(current)),
                );
                this.readinessChanged?.(tx);
              }
            }
          },
        );
        if (settledReason && result.status !== 'stopped')
          return { status: 'blocked', reason: settledReason } as const;
        if (result.status === 'failure') {
          if (result.rejected)
            return { status: 'blocked', reason: blockedReason } as const;
          if (result.retryAfterMs !== undefined)
            throw new ProviderRetryAfter(result.retryAfterMs);
          throw new Error('AI inference failed');
        }
        if (result.status !== 'response') return result;
        return { status: 'checked' as const, parsed };
      });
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
        if (response.reason === terminalBudget) {
          return this.#finishBudgetStop(
            ctx,
            guards,
            task,
            revision.id,
            payload,
            spaceId,
          );
        }
        if (
          response.reason.startsWith('ai-failed-input:') &&
          !spaceId &&
          ctx.read((db) => {
            const current = resolveTask(db, task).revision;
            return !!current && current.id !== revision.id;
          })
        )
          return this.#refreshSelection(ctx, guards, payload);
        return { kind: 'blocked', reason: response.reason } as const;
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
      if (response.parsed)
        return {
          kind: 'result',
          value: response.parsed.value,
          provenance: provenance(task, revision),
        } as const;
      if (invalid++ >= repairs) throw new Error('AI output validation failed');
    }
    // Every recheck saw a changed capture; let a fresh execution reselect
    // rather than deferring an old target or pin by the clock.
    return this.#refreshSelection(ctx, guards, payload);
  }
  #refreshSelection(ctx: JobContext, guards: DomainGuards, payload: unknown) {
    ctx.commitIfCurrent(guards, () => continueWith(payload));
    return { kind: 'finished' } as const;
  }
  #finishBudgetStop(
    ctx: JobContext,
    guards: DomainGuards,
    task: Task,
    revisionId: string,
    payload: unknown,
    spaceId?: string,
  ) {
    ctx.commitIfCurrent(guards, (tx) => {
      if (
        selectRevision(tx.db, ctx.job, task, spaceId).revision?.id !==
        revisionId
      )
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
