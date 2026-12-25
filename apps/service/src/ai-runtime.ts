import { createHash, randomUUID } from 'node:crypto';
import {
  aiEndpointRuntime,
  aiInputBudgets,
  dispatchTarget,
  resolveTask,
  revisionById,
  embeddingRevisionUsable,
  snapshot,
  spaceMembership,
  tasks,
  type BasisReference,
  type Credential,
  type Endpoint,
  type FailureDiagnostics,
  type InvalidOutputReason,
  type Revision,
  type Task,
} from '@accomplice/ai';
import { and, eq, sql } from 'drizzle-orm';
import {
  defer,
  modelInputKey,
  modelInputWait,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import type { CallRequest, DispatchIdentity, Inference } from './ai-jobs.js';
import { legacyModelSpendUncertain } from './ai-recover-dead.js';
import { AiCheckRetries } from './ai-check-retry.js';
import { aiTimeoutDiagnostics } from './schema/ai-check-retry.js';

type Remote = Extract<ReturnType<typeof dispatchTarget>, { kind: 'remote' }>;
type Runtime = typeof aiEndpointRuntime.$inferSelect;
type Budget = typeof aiInputBudgets.$inferSelect;
type Operation = Runtime['operation'];
export type Admission = {
  target: Remote;
  binding: string;
  generation: number;
  basis: BasisReference | undefined;
  repeat: boolean;
  mode?: 'initial' | 'repair' | 'next-day';
  diagnostic?: string;
  sentAt?: number;
};
const probeType = 'ai.endpoint.probe';
const probeKey = (id: string) => probeType + ':' + id;
const diagnosticType = 'ai.timeout.diagnostic';
const diagnosticKey = (id: string) => diagnosticType + ':' + id;
const endpointWait = (id: string) => 'ai-endpoint-paused:' + id;
export const rejectionCapacityWait = (id: string, operation: Operation) =>
  'ai-rejection-capacity:' + id + ':' + operation;
const inputWait = modelInputWait;
const initialDelay = 15_000;
const probeTimeout = 10_000;
const cancellationHorizon = 5_000;
const hash = (input: unknown) =>
  createHash('sha256').update(JSON.stringify(input)).digest('base64url');

export function callBasis(
  job: JobContext['job'],
  task: Task,
  revisionId: string,
  inference: Inference,
  spaceId?: string,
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
    // Route/model digests belong to the API budget and publication identity,
    // not to a cross-route Team possible-send hold. Split validation also
    // depends on the exact captured window and witnesses.
    input: hash([task, logicalKey, splitBasis ?? null, inference]),
    id: hash([
      task,
      logicalKey,
      spaceId ?? null,
      revisionId,
      fingerprint ?? null,
      inference,
    ]),
  };
}

function runtime(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(aiEndpointRuntime)
    .where(eq(aiEndpointRuntime.endpointId, id))
    .get();
}
function activeRuntime(db: ReadDatabase, target: Remote) {
  const row = runtime(db, target.endpoint.id);
  return row?.endpointVersion === target.endpoint.version &&
    row.credentialVersion === (target.credential?.version ?? null)
    ? row
    : undefined;
}
function bindingOf(target: Remote, row?: Runtime) {
  return (
    row?.binding ??
    hash([
      target.endpoint.id,
      target.endpoint.version,
      target.credential?.version ?? null,
    ])
  );
}
function writeRuntime(tx: DatabaseTransaction, row: Runtime) {
  tx.db
    .insert(aiEndpointRuntime)
    .values(row)
    .onConflictDoUpdate({ target: aiEndpointRuntime.endpointId, set: row })
    .run();
}
function budget(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(aiInputBudgets)
    .where(eq(aiInputBudgets.id, id))
    .get();
}
function writeBudget(tx: DatabaseTransaction, row: Budget) {
  if (!row.reservations && !row.stop && !row.recoveryBinding) {
    tx.db.delete(aiInputBudgets).where(eq(aiInputBudgets.id, row.id)).run();
    return;
  }
  tx.db
    .insert(aiInputBudgets)
    .values(row)
    .onConflictDoUpdate({ target: aiInputBudgets.id, set: row })
    .run();
}
const endpointFailure = (result: FailureDiagnostics) =>
  result.inferenceFailure !== 'timeout' &&
  result.failureClass !== 'configuration' &&
  result.failureClass !== 'request-rejected';

function newRow(admission: Admission, task: Task, revision: Revision): Runtime {
  return {
    endpointId: admission.target.endpoint.id,
    endpointVersion: admission.target.endpoint.version,
    credentialVersion: admission.target.credential?.version ?? null,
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
    operation: task === 'embedding' ? 'embedding' : 'language',
    delayMs: initialDelay,
    trigger: null,
    streaks: null,
  };
}

export class AiRuntime {
  readonly #unsettled = new Map<string, number>();
  readonly retries: AiCheckRetries;
  constructor(
    private readonly jobs: Jobs,
    private readonly now = Date.now,
  ) {
    this.retries = new AiCheckRetries(jobs, now, (id) =>
      this.#unsettled.has(id),
    );
  }

  failClosed(endpointId: string) {
    if (!this.#unsettled.has(endpointId))
      this.#unsettled.set(endpointId, this.now());
  }

  storageDestinations() {
    return [...this.#unsettled.keys()];
  }

  storageSince(endpointId: string) {
    return this.#unsettled.get(endpointId);
  }

  parkPaused(
    tx: DatabaseTransaction,
    request: DispatchIdentity,
    revision: Revision,
  ) {
    const target = dispatchTarget(tx.db, revision);
    if (target.kind !== 'remote') return;
    const active = activeRuntime(tx.db, target);
    if (!active || active.state === 'ready') return;
    const failure = active.failureClass;
    return this.retries.parkBeforeSend(
      tx,
      request,
      target.endpoint.id,
      active.binding,
      active.generation,
      failure === 'unauthorized'
        ? 'key'
        : failure === 'quota' || failure === 'rate-limited'
          ? failure
          : failure === 'provider-rejected'
            ? 'rejected'
            : 'connection',
    );
  }

  storageRecovered(endpointId: string) {
    this.#unsettled.delete(endpointId);
  }

  recoverSettlement(
    tx: DatabaseTransaction,
    request: DispatchIdentity,
    admission: Admission,
    revision: Revision,
  ) {
    const now = this.now();
    const endpointId = admission.target.endpoint.id;
    const prior = admission.basis && budget(tx.db, admission.basis.id);
    if (prior && admission.mode !== 'next-day')
      writeBudget(tx, {
        ...prior,
        reservations: Math.max(0, prior.reservations - 1),
      });
    this.retries.finish(tx, request, { kind: 'unanswered', reason: 'storage' });
    const target = dispatchTarget(tx.db, revision);
    if (target.kind !== 'remote') {
      this.jobs.unblock(tx, endpointWait(endpointId));
      return;
    }
    const active = activeRuntime(tx.db, target);
    if (bindingOf(target, active) !== admission.binding) {
      this.jobs.unblock(tx, endpointWait(endpointId));
      return;
    }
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

  routeChanged(
    tx: DatabaseTransaction,
    task: Task,
    retiredRevision: string,
    replacement?: Revision,
    routeOnly = false,
  ) {
    const target =
      routeOnly &&
      replacement?.target.kind === 'remote' &&
      dispatchTarget(tx.db, replacement);
    const runtime =
      target && target.kind === 'remote'
        ? activeRuntime(tx.db, target)
        : undefined;
    const pinned = replacement
      ? this.retries.changeRoute(
          tx,
          task,
          retiredRevision,
          routeOnly,
          routeOnly && replacement.target.kind === 'remote'
            ? {
                revision: replacement.id,
                destination: replacement.target.endpointId,
                binding:
                  target && target.kind === 'remote'
                    ? bindingOf(target, runtime)
                    : replacement.id,
                generation: runtime?.generation ?? 0,
              }
            : undefined,
        )
      : undefined;
    const stopped = tx.db
      .select({ logicalKey: aiInputBudgets.logicalKey })
      .from(aiInputBudgets)
      .where(
        and(
          eq(aiInputBudgets.task, task),
          eq(aiInputBudgets.revisionId, retiredRevision),
        ),
      )
      .all();
    for (const key of new Set(stopped.map(({ logicalKey }) => logicalKey)))
      if (!pinned?.has(key))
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
          WHERE ${inputWait('')} || r.logical_key = jobs.blocked_reason
        )
    `);
    for (const { reason } of held) this.jobs.wakeChangedModelRoute(tx, reason);
  }

  streakFull(
    db: ReadDatabase,
    target: Remote,
    operation: Operation,
    inFlight: number,
  ) {
    const count = activeRuntime(db, target)?.streaks?.[operation]?.length ?? 0;
    return count >= 3 && count + inFlight >= 5
      ? rejectionCapacityWait(target.endpoint.id, operation)
      : undefined;
  }

  block(
    db: ReadDatabase,
    target: Remote,
    basis?: BasisReference & { input?: string },
    history?: { key: string; revisionId: string },
  ) {
    const row = activeRuntime(db, target);
    if (
      (row && row.state !== 'ready') ||
      this.#unsettled.has(target.endpoint.id)
    )
      return endpointWait(target.endpoint.id);
    if (basis) {
      const waiting = this.retries.block(db, basis);
      if (waiting) return waiting;
      const retry = this.retries.basis(db, basis);
      const prior = budget(db, basis.id);
      if (
        prior?.stop ||
        ((prior?.reservations ?? 0) >= 2 && retry?.mode !== 'next-day') ||
        (!prior &&
          history &&
          legacyModelSpendUncertain(db, history.key, history.revisionId))
      )
        return inputWait(basis.logicalKey);
    }
  }

  reserve(tx: DatabaseTransaction, request: CallRequest, target: Remote) {
    const row = activeRuntime(tx.db, target);
    const binding = bindingOf(target, row);
    const generation = row?.generation ?? 0;
    const basis = request.basis;
    const retry = this.retries.start(
      tx,
      request,
      target.endpoint.id,
      binding,
      generation,
    );
    let repeat = false;
    if (basis) {
      const prior = budget(tx.db, basis.id);
      repeat =
        prior?.recoveryBinding === binding &&
        prior.recoveryGeneration !== null &&
        prior.recoveryGeneration <= generation;
      writeBudget(tx, {
        ...basis,
        task: request.task,
        revisionId: request.revisionId,
        jobKey: request.job.key,
        spaceId: request.spaceId ?? null,
        reservations:
          (prior?.reservations ?? 0) + (retry?.mode === 'next-day' ? 0 : 1),
        stop: null,
        recoveryBinding: prior?.recoveryBinding === binding ? binding : null,
        recoveryGeneration:
          prior?.recoveryBinding === binding ? prior.recoveryGeneration : null,
      });
    }
    return {
      target,
      binding,
      generation,
      basis,
      repeat,
      ...(retry && {
        mode: retry.mode,
        sentAt: retry.sentAt,
        ...(retry.diagnostic && { diagnostic: retry.diagnostic }),
      }),
    } satisfies Admission;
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
    },
  ) {
    const { target, basis } = admission;
    let failure = outcome.failure;
    let repeat = false;
    const endpointId = target.endpoint.id;
    const active = dispatchTarget(tx.db, revision);
    const row =
      active.kind === 'remote' ? activeRuntime(tx.db, active) : undefined;
    const sameBinding =
      active.kind === 'remote' && bindingOf(active, row) === admission.binding;
    const current =
      sameBinding && (row?.generation ?? 0) === admission.generation;
    const prior = basis && budget(tx.db, basis.id);
    const operation = request.inference.kind;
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
      return { failure, repeat, reason };
    }
    if (outcome.usable) {
      this.retries.finish(tx, request, { kind: 'ready' });
      if (current && admission.sentAt !== undefined) {
        const matched = tx.db
          .update(aiTimeoutDiagnostics)
          .set({ state: 'completed', result: 'usable' })
          .where(
            and(
              eq(aiTimeoutDiagnostics.binding, admission.binding),
              eq(aiTimeoutDiagnostics.generation, admission.generation),
              eq(aiTimeoutDiagnostics.operation, operation),
              eq(aiTimeoutDiagnostics.state, 'pending'),
              sql`${aiTimeoutDiagnostics.dueAt} < ${admission.sentAt}`,
            ),
          )
          .returning({ id: aiTimeoutDiagnostics.id })
          .all();
        for (const { id } of matched)
          this.jobs.retireUnclaimed(tx, diagnosticKey(id));
        if (matched.length) this.retries.wake(tx, endpointId);
      }
    } else if (unanswered) {
      const timeout = failure?.inferenceFailure === 'timeout';
      this.retries.finish(tx, request, {
        kind: 'unanswered',
        reason: timeout ? 'timeout' : 'connection',
        ...(timeout &&
          current &&
          !admission.diagnostic && {
            diagnostic: this.#diagnose(tx, admission, request, now),
          }),
      });
      if (basis) reason = inputWait(basis.logicalKey);
    } else if (tooLong || failure?.failureClass === 'request-rejected') {
      this.retries.finish(tx, request, {
        kind: 'stopped',
        reason: tooLong ? 'input-too-long' : 'rejected',
      });
      if (basis) reason = inputWait(basis.logicalKey);
    } else if (outcome.invalid) {
      const reasonCode =
        outcome.invalid === 'refusal' || outcome.invalid === 'truncated'
          ? outcome.invalid
          : 'unreadable';
      const kind =
        outcome.invalid === 'truncated' || admission.mode === 'next-day'
          ? 'stopped'
          : operation === 'language' &&
              reasonCode === 'unreadable' &&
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
        reason:
          failure.failureClass === 'unauthorized'
            ? 'key'
            : failure.failureClass === 'quota' ||
                failure.failureClass === 'rate-limited'
              ? failure.failureClass
              : 'rejected',
      });
    } else this.retries.finish(tx, request, { kind: 'retired' });
    if (!current || (row && row.state !== 'ready')) {
      if (!outcome.usable && sameBinding && row && row.state !== 'ready')
        reason = endpointWait(endpointId);
      return { failure, repeat, reason };
    }
    if (outcome.usable) {
      if (row?.streaks) {
        writeRuntime(tx, { ...row, streaks: null });
        if (Object.values(row.streaks).some((streak) => streak.length >= 3))
          this.jobs.unblock(tx, endpointWait(endpointId));
      }
      return { failure, repeat, reason };
    }
    if (!failure) return { failure, repeat, reason };
    const state = row ?? newRow(admission, request.task, revision);
    const streak = state.streaks?.[operation] ?? [];
    const grow =
      failure.failureClass === 'request-rejected' &&
      !tooLong &&
      basis &&
      !admission.repeat &&
      !streak.some(({ id }) => id === basis.id);
    if (grow)
      state.streaks = { ...state.streaks, [operation]: [...streak, basis] };
    const escalated = !!grow && streak.length === 4;
    if (!endpointFailure(failure) && !escalated) {
      if (grow) writeRuntime(tx, state);
      else if (streak.length >= 3)
        this.jobs.unblock(tx, endpointWait(endpointId));
      return { failure, repeat, reason };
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
    if (state.trigger && prior)
      writeBudget(tx, {
        ...prior,
        recoveryBinding: state.binding,
        recoveryGeneration: null,
      });
    // Keep only the streak whose endpoint-level failure is being diagnosed.
    state.streaks = escalated
      ? { [operation]: state.streaks?.[operation] }
      : null;
    writeRuntime(tx, state);
    this.schedule(tx, state);
    reason = endpointWait(endpointId);
    return { failure, repeat, reason };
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

  #retire(tx: DatabaseTransaction, row: Runtime) {
    this.jobs.retireUnclaimed(tx, probeKey(row.endpointId));
    if (row.state !== 'ready')
      this.jobs.unblock(tx, endpointWait(row.endpointId));
    this.retries.wake(tx, row.endpointId);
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

  configurationChanged(
    tx: DatabaseTransaction,
    endpoint: Endpoint,
    credential: Credential | undefined,
    cosmetic: boolean,
  ) {
    const row = runtime(tx.db, endpoint.id);
    if (!row) return;
    if (!cosmetic) {
      if (
        row.failureClass === 'unauthorized' &&
        credential?.keyPresent &&
        endpoint.status === 'valid'
      ) {
        const pending = {
          ...row,
          endpointVersion: endpoint.version,
          credentialVersion: credential.version,
          binding: hash([endpoint.id, endpoint.version, credential.version]),
          generation: row.generation + 1,
          state: 'paused' as const,
          nextCheckAtMs: this.now() + initialDelay,
        };
        writeRuntime(tx, pending);
        this.schedule(tx, pending);
        return;
      }
      this.#retire(tx, row);
      return;
    }
    writeRuntime(tx, {
      ...row,
      endpointVersion: endpoint.version,
      credentialVersion: credential?.version ?? null,
    });
  }

  probeTarget(db: ReadDatabase, probe: NonNullable<CallRequest['probe']>) {
    if (probe.diagnostic) {
      const round = this.#diagnostic(db, probe.diagnostic);
      if (
        !round ||
        round.state === 'completed' ||
        round.destination !== probe.endpointId ||
        round.generation !== probe.generation
      )
        return;
      const revision = revisionById(db, round.revision);
      if (!revision) return;
      const target = dispatchTarget(db, revision);
      if (target.kind !== 'remote') return;
      const active = activeRuntime(db, target);
      if (
        (active?.generation ?? 0) !== round.generation ||
        bindingOf(target, active) !== round.binding ||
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
    const triggered = revisionById(db, row.revisionId);
    const currentRevisions = snapshot(db).revisions;
    const membership =
      row.operation === 'embedding' && triggered
        ? spaceMembership(db, triggered.id)
        : undefined;
    const activeTrigger =
      triggered &&
      (currentRevisions.some(({ id }) => id === triggered.id) ||
        (membership &&
          ['serving', 'building'].includes(membership.status) &&
          embeddingRevisionUsable(db, triggered)))
        ? triggered
        : undefined;
    const candidates = [
      activeTrigger,
      ...tasks
        .filter(
          (task) => (task === 'embedding') === (row.operation === 'embedding'),
        )
        .map((task) => resolveTask(db, task).revision),
    ];
    for (const revision of candidates) {
      if (!revision || revision.endpointId !== row.endpointId) continue;
      const target = dispatchTarget(db, revision);
      if (target.kind === 'remote' && activeRuntime(db, target))
        return { row, revision, target };
    }
  }

  beginProbe(
    tx: DatabaseTransaction,
    target: NonNullable<ReturnType<AiRuntime['probeTarget']>>,
    now: number,
    request?: Pick<CallRequest, 'id' | 'probe'>,
  ) {
    if (request?.probe?.diagnostic) {
      const { diagnostic } = request.probe;
      const round = this.#diagnostic(tx.db, diagnostic);
      if (round?.state !== 'pending' || round.dueAt > now) return false;
      tx.db
        .update(aiTimeoutDiagnostics)
        .set({ state: 'admitted', callId: request.id })
        .where(eq(aiTimeoutDiagnostics.id, diagnostic))
        .run();
      return true;
    }
    const { row } = target;
    if (row.nextCheckAtMs === null || row.nextCheckAtMs > now) return false;
    row.state = 'checking';
    row.nextCheckAtMs = now + probeTimeout + cancellationHorizon;
    writeRuntime(tx, row);
    this.schedule(tx, row);
    return true;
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
      if (failure?.failureClass === 'unauthorized') {
        row.failureClass = 'unauthorized';
        row.nextCheckAtMs = null;
      } else
        row.nextCheckAtMs =
          now + Math.max(row.delayMs, failure?.retryAfterMs ?? 0);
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
    this.jobs.unblock(tx, endpointWait(row.endpointId));
    this.retries.wake(tx, row.endpointId);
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

  #diagnose(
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
        destination: admission.target.endpoint.id,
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
    ) => Promise<void | ReturnType<typeof defer>>,
  ) {
    this.retries.register();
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
        const probe = {
          endpointId: round.destination,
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
            inference: probeInference(round.operation),
          },
          guards,
        );
        if (result) return result;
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
        const target = ctx.read((db) => this.probeTarget(db, probe));
        if (!target) {
          ctx.commitIfCurrent(guards, (tx) => this.#retire(tx, captured));
          return;
        }
        // Never park the probe on the reason only it can wake.
        if (this.#unsettled.has(probe.endpointId))
          return defer(this.now() + initialDelay);
        const disposition = await run(
          ctx,
          {
            id: randomUUID(),
            job: ctx.job,
            task: captured.task,
            revisionId: target.revision.id,
            probe,
            inference: probeInference(captured.operation),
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
    this.jobs.registerRecovery((tx) => {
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
      // The fail-closed set does not survive a restart, and a guard can park
      // work without a committed pause. Without a pause no probe will wake
      // these waits, so release them once here.
      const pausedWaits = new Set(
        paused.map((row) => endpointWait(row.endpointId)),
      );
      const endpointWaits = tx.db.all<{ reason: string }>(sql`
        SELECT DISTINCT blocked_reason AS reason FROM jobs
        WHERE state = 'blocked' AND blocked_reason LIKE ${endpointWait('') + '%'}
      `);
      for (const { reason } of endpointWaits)
        if (!pausedWaits.has(reason)) this.jobs.unblock(tx, reason);
      const duplicateWaits = tx.db.all<{ reason: string }>(sql`
        SELECT DISTINCT blocked_reason AS reason FROM jobs
        WHERE state = 'blocked' AND blocked_reason LIKE 'ai-input-in-flight:%'
      `);
      for (const { reason } of duplicateWaits) this.jobs.retireWake(tx, reason);
      const capacityWaits = tx.db.all<{ reason: string }>(sql`
        SELECT DISTINCT blocked_reason AS reason FROM jobs
        WHERE state = 'blocked' AND blocked_reason LIKE 'ai-rejection-capacity:%'
      `);
      for (const { reason } of capacityWaits) this.jobs.unblock(tx, reason);
    });
  }
}

function probeInference(operation: Operation): Inference {
  return operation === 'embedding'
    ? { kind: 'embedding', inputs: ['Accomplice connectivity check.'] }
    : {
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
}
