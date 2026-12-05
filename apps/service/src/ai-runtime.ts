import { createHash, randomUUID } from 'node:crypto';
import {
  aiEndpointRuntime,
  aiCallIntents,
  aiInputBudgets,
  dispatchTarget,
  effectiveAiRequest,
  equivalentAiRevisions,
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
import { and, eq, lt, sql } from 'drizzle-orm';
import {
  defer,
  continueWith,
  modelInputKey,
  modelInputWait,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import type { CallRequest, Inference } from './ai-jobs.js';
import {
  legacyIndexComplete,
  legacyIndexReady,
  legacyModelSpendUncertain,
} from './ai-recover-dead.js';
import { blocked } from '@accomplice/jobs';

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
  recoveryAllowance: boolean;
};
const probeType = 'ai.endpoint.probe';
const probeKey = (id: string) => probeType + ':' + id;
const recoverType = 'ai.ambiguity.recover';
const releaseType = 'ai.route.release';
const releaseKey = (task: Task, revision: string) =>
  releaseType + ':' + task + ':' + revision;
const recoverKey = (binding: string, operation: Operation) =>
  recoverType + ':' + binding + ':' + operation;
const ambiguityWait = (id: string) => 'ai-ambiguous-input:' + id;
export const terminalBudget = 'ai-terminal-budget';
const endpointWait = (id: string) => 'ai-endpoint-paused:' + id;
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
): BasisReference {
  const key = job.key.replace(
    /^attention\.unstructured\.background:/,
    'attention.unstructured:',
  );
  const logicalKey = modelInputKey(key);
  return {
    logicalKey,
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

export function effectiveCallBasis(
  db: ReadDatabase,
  job: JobContext['job'],
  task: Task,
  revision: Revision,
  inference: Inference,
  spaceId?: string,
  fingerprint?: string,
): BasisReference {
  const candidates = equivalentAiRevisions(db, revision).map(({ id }) =>
    callBasis(job, task, id, inference, spaceId, fingerprint),
  );
  let chosen: BasisReference | undefined;
  let strength = -1;
  for (const candidate of candidates) {
    const prior = budget(db, candidate.id);
    if (!prior) continue;
    const score =
      prior.ambiguity === 'terminal' ? 10 : prior.stop ? 5 : prior.reservations;
    if (score > strength) {
      chosen = candidate;
      strength = score;
    }
  }
  return (
    chosen ??
    candidates[0] ??
    callBasis(job, task, revision.id, inference, spaceId, fingerprint)
  );
}

function configuredRevision(db: ReadDatabase, task: Task) {
  const state = snapshot(db);
  const profileId = state.routes.find(
    (route) => route.task === task,
  )?.profileId;
  return state.revisions.find((revision) => revision.profileId === profileId);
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
  if (
    !row.reservations &&
    !row.stop &&
    !row.recoveryBinding &&
    !row.ambiguity
  ) {
    tx.db.delete(aiInputBudgets).where(eq(aiInputBudgets.id, row.id)).run();
    return;
  }
  tx.db
    .insert(aiInputBudgets)
    .values(row)
    .onConflictDoUpdate({ target: aiInputBudgets.id, set: row })
    .run();
}
function knownFree(failure: FailureDiagnostics | undefined) {
  return (
    !!failure?.noSend ||
    [400, 401, 402, 403, 404, 413, 422, 429].includes(failure?.httpStatus ?? 0)
  );
}
const endpointFailure = (result: FailureDiagnostics) =>
  result.failureClass !== 'configuration' &&
  result.failureClass !== 'request-rejected';

function newRow(
  admission: Pick<Admission, 'target' | 'binding' | 'generation'>,
  task: Task,
  revision: Revision,
): Runtime {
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
  constructor(
    private readonly jobs: Jobs,
    private readonly now = Date.now,
  ) {}

  binding(db: ReadDatabase, target: Remote) {
    return bindingOf(target, activeRuntime(db, target));
  }

  settlementUnconfirmed(
    tx: DatabaseTransaction,
    intent: typeof aiCallIntents.$inferSelect,
  ) {
    const revision = revisionById(tx.db, intent.revisionId);
    if (!revision) return;
    const target = dispatchTarget(tx.db, revision);
    if (target.kind !== 'remote') return;
    const row = activeRuntime(tx.db, target);
    if (
      bindingOf(target, row) !== intent.binding ||
      (row?.generation ?? 0) !== intent.generation
    )
      return;
    const state =
      row ??
      newRow(
        { target, binding: intent.binding, generation: 0 },
        intent.task,
        revision,
      );
    this.#pauseForProof(
      tx,
      state,
      {
        revisionId: intent.revisionId,
        operation: intent.operation,
        task: intent.task,
      },
      'settlement-unconfirmed',
      this.now(),
    );
  }

  #pauseForProof(
    tx: DatabaseTransaction,
    state: Runtime,
    scope: Pick<Runtime, 'revisionId' | 'operation' | 'task'>,
    failureClass: Runtime['failureClass'],
    now: number,
  ) {
    const paused: Runtime = {
      ...state,
      ...scope,
      generation: state.generation + 1,
      state: 'paused',
      failureClass,
      httpStatus: null,
      providerErrorCode: null,
      sinceMs: now,
      lastFailureMs: now,
      nextCheckAtMs: now + initialDelay,
      delayMs: initialDelay,
      trigger: null,
      streaks: null,
    };
    writeRuntime(tx, paused);
    this.schedule(tx, paused);
  }

  interrupted(
    tx: DatabaseTransaction,
    intent: typeof aiCallIntents.$inferSelect,
  ) {
    const prior = intent.basisId && budget(tx.db, intent.basisId);
    if (prior) {
      const row = runtime(tx.db, intent.endpointId);
      this.#recordAmbiguity(
        prior,
        intent.binding,
        intent.operation,
        row?.binding === intent.binding ? row.generation : intent.generation,
      );
      writeBudget(tx, prior);
    }
    this.settlementUnconfirmed(tx, intent);
  }

  routeChanged(tx: DatabaseTransaction, task: Task, retiredRevision: string) {
    const before = revisionById(tx.db, retiredRevision);
    const after = configuredRevision(tx.db, task);
    if (
      !before ||
      !after ||
      effectiveAiRequest(before) === effectiveAiRequest(after)
    )
      return;
    this.jobs.enqueue(tx, {
      type: releaseType,
      key: releaseKey(task, retiredRevision),
      payload: { task, retiredRevision, after: '' },
    });
  }

  streakFull(
    db: ReadDatabase,
    target: Remote,
    operation: Operation,
    inFlight: number,
  ) {
    const count = activeRuntime(db, target)?.streaks?.[operation]?.length ?? 0;
    return count >= 3 && count + inFlight >= 5;
  }

  block(
    db: ReadDatabase,
    target: Remote,
    basis?: BasisReference,
    history?: { key: string; revisionId: string },
  ) {
    const row = activeRuntime(db, target);
    const currentBinding = bindingOf(target, row);
    if (basis) {
      const prior = budget(db, basis.id);
      if (
        prior?.ambiguity === 'terminal' ||
        (prior?.ambiguity === 'spent' && !prior.stop) ||
        (prior?.ambiguity === 'allowed' &&
          prior.ambiguityBinding !== currentBinding) ||
        (!prior?.stop && !prior?.ambiguity && (prior?.reservations ?? 0) >= 2)
      )
        return terminalBudget;
      if (
        prior?.ambiguity === 'waiting' &&
        prior.ambiguityBinding === currentBinding
      )
        return ambiguityWait(prior.id);
      if (row && row.state !== 'ready') return endpointWait(target.endpoint.id);
      if (prior?.ambiguity === 'waiting') return terminalBudget;
      if (
        prior?.stop ||
        (!prior &&
          history &&
          (() => {
            const revision = revisionById(db, history.revisionId);
            return (
              revision &&
              equivalentAiRevisions(db, revision).some(({ id }) =>
                legacyModelSpendUncertain(db, history.key, id),
              )
            );
          })())
      )
        return inputWait(basis.logicalKey);
    } else if (row && row.state !== 'ready')
      return endpointWait(target.endpoint.id);
  }

  reserve(tx: DatabaseTransaction, request: CallRequest, target: Remote) {
    const row = activeRuntime(tx.db, target);
    const binding = bindingOf(target, row);
    const generation = row?.generation ?? 0;
    const basis = request.basis;
    let repeat = false;
    let recoveryAllowance = false;
    if (basis) {
      const prior = budget(tx.db, basis.id);
      recoveryAllowance = prior?.ambiguity === 'allowed';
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
        reservations: (prior?.reservations ?? 0) + 1,
        stop: null,
        recoveryBinding: prior?.recoveryBinding === binding ? binding : null,
        recoveryGeneration:
          prior?.recoveryBinding === binding ? prior.recoveryGeneration : null,
        ambiguousFailures: prior?.ambiguousFailures ?? 0,
        ambiguity: recoveryAllowance ? 'spent' : (prior?.ambiguity ?? null),
        ambiguityBinding: prior?.ambiguityBinding ?? null,
        ambiguityOperation: prior?.ambiguityOperation ?? null,
        ambiguityAfter: prior?.ambiguityAfter ?? null,
      });
    }
    return {
      target,
      binding,
      generation,
      basis,
      repeat,
      recoveryAllowance,
    } satisfies Admission;
  }

  #recordAmbiguity(
    prior: Budget,
    binding: string,
    operation: Operation,
    generation: number,
  ) {
    prior.ambiguousFailures++;
    if (prior.ambiguity === 'spent') prior.ambiguity = 'terminal';
    else if (prior.ambiguousFailures >= 2) {
      prior.ambiguity = 'waiting';
      prior.ambiguityBinding = binding;
      prior.ambiguityOperation = operation;
      prior.ambiguityAfter = generation;
    }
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
    if (prior) {
      if (knownFree(failure)) {
        prior.reservations--;
        if (admission.recoveryAllowance) prior.ambiguity = 'allowed';
      } else if (!outcome.usable && !outcome.invalid) {
        this.#recordAmbiguity(
          prior,
          admission.binding,
          operation,
          row?.generation ?? admission.generation,
        );
        failure ??= {
          failureClass: 'network',
          httpStatus: null,
          providerErrorCode: null,
          retryAfterMs: null,
        };
      }
      if (failure?.failureClass === 'request-rejected')
        prior.stop = 'request-rejected';
      else if (
        outcome.invalid &&
        (outcome.invalid === 'refusal' ||
          outcome.invalid === 'truncated' ||
          prior.reservations >= 2 ||
          operation === 'embedding')
      )
        prior.stop = outcome.invalid;
      writeBudget(tx, prior);
    }
    if (
      prior?.ambiguity === 'waiting' &&
      sameBinding &&
      (row?.state ?? 'ready') === 'ready' &&
      (!current || outcome.obsolete)
    ) {
      // A sibling may settle after a probe already restored readiness. That
      // earlier probe cannot grant an allowance for a stop it never saw.
      this.#pauseForProof(
        tx,
        row ?? newRow(admission, request.task, revision),
        { revisionId: revision.id, operation, task: request.task },
        failure?.failureClass ?? 'network',
        now,
      );
    }
    if (prior?.ambiguity === 'waiting' && !sameBinding) {
      // The old provider binding can no longer supply the required proof.
      prior.ambiguity = 'terminal';
      writeBudget(tx, prior);
    }
    let reason =
      prior?.ambiguity === 'terminal'
        ? terminalBudget
        : prior?.ambiguity === 'waiting'
          ? ambiguityWait(prior.id)
          : prior?.stop && basis
            ? inputWait(basis.logicalKey)
            : undefined;
    if (outcome.obsolete) return { failure, repeat, reason };
    if (!current || (row && row.state !== 'ready')) {
      if (
        !reason &&
        !outcome.usable &&
        sameBinding &&
        row &&
        row.state !== 'ready'
      )
        reason = endpointWait(endpointId);
      return { failure, repeat, reason };
    }
    if (outcome.usable) {
      if (row?.streaks) writeRuntime(tx, { ...row, streaks: null });
      return { failure, repeat, reason };
    }
    if (!failure) return { failure, repeat, reason };
    const state = row ?? newRow(admission, request.task, revision);
    const streak = state.streaks?.[operation] ?? [];
    const grow =
      failure.failureClass === 'request-rejected' &&
      basis &&
      !admission.repeat &&
      !streak.some(({ id }) => id === basis.id);
    if (grow)
      state.streaks = { ...state.streaks, [operation]: [...streak, basis] };
    const escalated = !!grow && streak.length === 4;
    if (!endpointFailure(failure) && !escalated) {
      if (grow) writeRuntime(tx, state);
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
      now + Math.max(state.delayMs, failure.retryAfterMs ?? 0);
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
    if (!reason || reason.startsWith('ai-failed-input:'))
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
    tx.db
      .delete(aiEndpointRuntime)
      .where(eq(aiEndpointRuntime.endpointId, row.endpointId))
      .run();
    for (const operation of ['language', 'embedding'] as const) {
      const scope = {
        binding: row.binding,
        operation,
        generation: Number.MAX_SAFE_INTEGER,
        retired: true,
      };
      if (this.#waitingForProbe(tx.db, scope).get())
        this.jobs.enqueue(tx, {
          type: recoverType,
          key: recoverKey(row.binding, operation),
          payload: scope,
        });
    }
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
  ) {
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
    this.jobs.retireUnclaimed(tx, probeKey(row.endpointId));
    const scope = {
      binding: row.binding,
      operation: row.operation,
      generation: row.generation,
    };
    if (this.#waitingForProbe(tx.db, scope).get())
      this.jobs.enqueue(tx, {
        type: recoverType,
        key: recoverKey(row.binding, row.operation),
        payload: scope,
      });
    // An endpoint can share a destination between language and embeddings.
    // A usable language probe is not proof that embeddings can be billed
    // safely, or vice versa. Give the other operation its own single-flight probe.
    const operation = row.operation === 'language' ? 'embedding' : 'language';
    const next = this.#waitingForProbe(tx.db, {
      binding: row.binding,
      operation,
      generation: Number.MAX_SAFE_INTEGER,
    }).get();
    if (next) {
      const paused: Runtime = {
        ...row,
        state: 'paused',
        operation,
        task: next.task,
        revisionId: next.revisionId,
        failureClass: 'network',
        httpStatus: null,
        providerErrorCode: null,
        sinceMs: now,
        nextCheckAtMs: now + initialDelay,
        delayMs: initialDelay,
        trigger: null,
        streaks: null,
        recoveredAtMs: now,
      };
      writeRuntime(tx, paused);
      this.schedule(tx, paused);
    }
  }

  #waitingForProbe(
    db: ReadDatabase,
    {
      binding,
      operation,
      generation,
    }: { binding: string; operation: Operation; generation: number },
  ) {
    return db
      .select()
      .from(aiInputBudgets)
      .where(
        and(
          eq(aiInputBudgets.ambiguity, 'waiting'),
          eq(aiInputBudgets.ambiguityBinding, binding),
          eq(aiInputBudgets.ambiguityOperation, operation),
          lt(aiInputBudgets.ambiguityAfter, generation),
        ),
      )
      .orderBy(aiInputBudgets.ambiguityAfter, aiInputBudgets.id);
  }

  register(
    run: (
      ctx: JobContext,
      request: CallRequest,
      guards: DomainGuards,
    ) => Promise<void>,
  ) {
    this.jobs.defineJobType({
      type: releaseType,
      keyFor: ({ task, retiredRevision }) => releaseKey(task, retiredRevision),
      payload: z.strictObject({
        task: z.enum(tasks),
        retiredRevision: z.string().min(1),
        after: z.string(),
        ambiguity: z.boolean().optional(),
      }),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx, scope) => {
        if (!ctx.read(legacyIndexComplete)) return blocked(legacyIndexReady);
        const current = (db: ReadDatabase) => {
          const before = revisionById(db, scope.retiredRevision);
          const after = configuredRevision(db, scope.task);
          return (
            !!before &&
            !!after &&
            effectiveAiRequest(before) !== effectiveAiRequest(after)
          );
        };
        ctx.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) => {
            const page = scope.ambiguity
              ? tx.db.all<{ cursor: string }>(sql`
              SELECT id AS cursor FROM ai_input_budgets WHERE revision_id = ${scope.retiredRevision}
                AND task = ${scope.task} AND ambiguity = 'waiting' AND id > ${scope.after}
              ORDER BY id LIMIT 32
            `)
              : tx.db.all<{ cursor: string }>(sql`
              SELECT logical_key AS cursor FROM ai_input_budgets WHERE revision_id = ${scope.retiredRevision}
                AND task = ${scope.task} AND logical_key > ${scope.after} AND stop IS NOT NULL
              UNION
              SELECT logical_key FROM ai_legacy_holds WHERE revision_id = ${scope.retiredRevision}
                AND task = ${scope.task} AND logical_key > ${scope.after}
              ORDER BY cursor LIMIT 32
            `);
            for (const { cursor } of page)
              this.jobs.wakeChangedModelRoute(
                tx,
                scope.ambiguity ? ambiguityWait(cursor) : inputWait(cursor),
              );
            if (page.length === 32)
              return continueWith({ ...scope, after: page.at(-1)!.cursor });
            if (!scope.ambiguity)
              return continueWith({ ...scope, ambiguity: true, after: '' });
          },
        );
      },
    });
    this.jobs.defineJobType({
      type: recoverType,
      keyFor: ({ binding, operation }) => recoverKey(binding, operation),
      payload: z.strictObject({
        binding: z.string().min(1),
        operation: z.enum(['embedding', 'language']),
        generation: z.int().positive(),
        retired: z.boolean().optional(),
      }),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx, scope) => {
        const current = (db: ReadDatabase) => {
          const row = db.get<{ generation: number }>(sql`
            SELECT generation FROM ai_endpoint_runtime WHERE binding = ${scope.binding} LIMIT 1
          `);
          return scope.retired
            ? !row
            : !!row && row.generation >= scope.generation;
        };
        ctx.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) => {
            const page = this.#waitingForProbe(tx.db, scope).limit(32).all();
            for (const prior of page) {
              writeBudget(tx, {
                ...prior,
                ambiguity: scope.retired ? 'terminal' : 'allowed',
              });
              this.jobs.retireWake(tx, ambiguityWait(prior.id));
            }
            if (page.length === 32) return continueWith(scope);
          },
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
        const inference: Inference =
          captured.operation === 'embedding'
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
        await run(
          ctx,
          {
            id: randomUUID(),
            job: ctx.job,
            task: captured.task,
            revisionId: target.revision.id,
            probe,
            inference,
          },
          guards,
        );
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
    });
  }
}
