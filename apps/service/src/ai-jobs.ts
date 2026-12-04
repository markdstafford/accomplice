import { randomUUID } from 'node:crypto';
import {
  blockedRoute,
  blockedSpace,
  dispatchTarget,
  findPin,
  finishCall,
  pinExecution,
  provenance,
  reconcileMissing,
  rejectGeneration,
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
  type Jobs,
} from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';

type Job = JobContext['job'];
type AiGuards = DomainGuards & {
  dispatchBlock?(db: ReadDatabase): string | undefined;
};
type Inference =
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
    }
  | {
      status: 'failure';
      finishedAtMs: number;
      retryAfterMs?: number;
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
  readonly #guards = new Map<string, AiGuards>();
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
  ) {}
  async dispatch(
    request: CallRequest,
    signal: AbortSignal,
    guards: AiGuards,
    call: CallPort,
  ) {
    this.#guards.set(request.id, guards);
    try {
      return await call(request, signal);
    } finally {
      this.#guards.delete(request.id);
    }
  }
  inspect(request: DispatchIdentity): CallObservation {
    return this.database.readCommitted((db) => {
      const current = currentTarget(db, request);
      if (!current) return { status: 'recheck' };
      if (current.target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (current.target.kind === 'local') return { status: 'stopped' };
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
      const guards = this.#guards.get(request.id);
      if (!guards) return { status: 'stopped' };
      if (
        !this.database.read(
          (db) =>
            guards.accessIntact(db) &&
            guards.notSuperseded(db) &&
            (!(
              request.spaceId ||
              request.task === 'grouping-judge' ||
              request.task === 'topic-assignment'
            ) ||
              guards.inputsUnchanged(db)),
        )
      )
        return { status: 'restricted' };

      const blockedReason = this.database.read((db) =>
        guards.dispatchBlock?.(db),
      );
      if (blockedReason) return { status: 'blocked', reason: blockedReason };

      const current = currentTarget(tx.db, request);
      if (!current) return { status: 'recheck' };
      const { resolution, target, revision } = current;
      if (target.kind === 'withdrawn') return { status: 'withdrawn' };
      if (target.kind === 'local') return { status: 'stopped' };
      if (
        target.endpoint.version !== observed.endpointVersion ||
        (target.credential?.version ?? null) !== observed.credentialVersion
      )
        return { status: 'recheck' };
      const now = Date.now();
      if (!target.endpoint.allowInsecureLoopback && !observed.keyPresent) {
        const missing = target.credential && {
          id: target.credential.id,
          version: target.credential.version,
        };
        if (!resolution.pinned && missing) {
          reconcileMissing(tx, missing.id, missing.version, now, (task) =>
            this.jobs.unblock(tx, blockedRoute(task)),
          );
          this.readinessChanged?.(tx);
        }
        return { status: 'withdrawn', ...(missing && { missing }) };
      }
      pinExecution(tx.db, request.job, request.task, revision.id, now);
      startCall(
        tx.db,
        {
          id: request.id,
          jobId: request.job.id,
          attemptId: request.job.attemptId,
          task: request.task,
          revision,
        },
        now,
      );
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
  ) {}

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
      const destination = 'ai:' + revision.target.endpointId;
      this.jobs.ensureDestination(destination, {
        burst: 2,
        ratePerSecond: 2,
        maxInFlight: 2,
      });
      const response = await ctx.call(destination, async (signal) => {
        const request = {
          id: randomUUID(),
          job: ctx.job,
          task,
          revisionId: revision.id,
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
        );
        if (result.status !== 'response' && result.status !== 'failure')
          return result;
        const parsed =
          result.status === 'response' ? parse(result.body) : undefined;
        this.database.transaction((tx) => {
          const call = {
            id: request.id,
            jobId: ctx.job.id,
            attemptId: ctx.job.attemptId,
            task,
            revision,
          };
          if (result.status === 'response')
            finishCall(
              tx.db,
              call,
              result.finishedAtMs,
              parsed ? 'success' : 'invalid-output',
              result.tokens,
              result.charge,
            );
          else {
            finishCall(tx.db, call, result.finishedAtMs, 'failed');
            if (result.rejected)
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
        });
        if (result.status === 'failure') {
          if (result.retryAfterMs !== undefined)
            throw new ProviderRetryAfter(Math.round(result.retryAfterMs));
          throw new Error('AI inference failed');
        }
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
      if (response.status === 'blocked')
        return { kind: 'blocked', reason: response.reason } as const;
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
