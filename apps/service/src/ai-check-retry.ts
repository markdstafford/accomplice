import { and, eq, sql } from 'drizzle-orm';
import {
  aiInputBudgets,
  aiSubscriptionCalls,
  subscription,
  type Task,
} from '@accomplice/ai';
import { modelInputKey, modelInputWait, type Jobs } from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import type { CallRequest } from './ai-jobs.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import { aiCheckKind } from './ai-check-kind.js';
import { retireTeamTrial, subscriptionOwnerBlock } from './ai-subscription.js';

const hour = 3_600_000;
export const nextDayDelayMs = 24 * hour;
const leaseCheckMs = 10_000;
export const teamDestination = 'subscription:claude-team';
const drainType = 'ai.retry.drain';
const logicalKeyFor = (key: string) =>
  modelInputKey(
    key.replace(
      /^attention\.unstructured\.background:/,
      'attention.unstructured:',
    ),
  );
const drainKey = (destination: string) => drainType + ':' + destination;
type Row = typeof aiCheckRetry.$inferSelect;
export type RetryCarrier = Pick<
  Row,
  'jobKey' | 'jobId' | 'viewer' | 'source' | 'address' | 'ownerProof'
>;
type Carrier = {
  id: number;
  trigger: number;
  state: string;
  key: string;
  lastError: string | null;
};

function carrier(db: ReadDatabase, id: number) {
  return db.get<Carrier>(sql`SELECT id, last_trigger_seq AS trigger, key, state,
    last_error AS lastError FROM jobs WHERE id = ${id}`);
}
export type RetryReason = NonNullable<Row['reason']>;
type Basis = { logicalKey: string; id: string; input?: string };
type RouteDestination = Pick<
  Row,
  'revision' | 'destination' | 'binding' | 'generation'
>;

// Named aliases for status/retention reads; the primary-key join is always
// r.job_id = j.id. Never read a historical Jobs payload.
export const retryCanRebind = sql`(r.state = 'waiting' AND (r.phase > 0 OR r.sent_at > 0 OR r.mode = 'next-day')
  AND j.last_error = 'lease-expired' AND j.last_trigger_seq = r.trigger)`;
export const retryCoalesced = sql`(j.state = 'done' AND coalesce(j.last_error = 'coalesced', 0)
  AND EXISTS (SELECT 1 FROM jobs newer WHERE newer.key = r.job_key
    AND newer.id > r.job_id AND newer.state IN ('pending', 'blocked', 'running')))`;
export const retryExecutionExhausted = sql`(j.state = 'dead' AND j.last_trigger_seq = r.trigger
  AND j.last_error NOT IN ('invalid-job-payload', 'unknown-job-type', 'job-key-conflict')
  AND NOT ${retryCanRebind} AND r.state NOT IN ('sending', 'stopped'))`;

// A released carrier may be pending, claimed, or parked on this exact
// model dependency. A source-held job does not take a place in the batch.
const releasableCarrier = sql`EXISTS (
  SELECT 1 FROM jobs j WHERE j.id = ${aiCheckRetry.jobId}
    AND (
      j.state IN ('running', 'pending')
      OR (j.state = 'blocked' AND j.blocked_reason = 'ai-failed-input:' || ${aiCheckRetry.logicalKey})
      OR (j.state = 'dead' AND j.last_error = 'lease-expired'
        AND j.last_trigger_seq = ${aiCheckRetry.trigger}
        AND (${aiCheckRetry.phase} > 0 OR ${aiCheckRetry.sentAt} > 0 OR ${aiCheckRetry.mode} = 'next-day'))
      OR (j.state = 'done' AND j.last_error = 'coalesced'
        AND EXISTS (SELECT 1 FROM jobs newer WHERE newer.key = ${aiCheckRetry.jobKey}
          AND newer.id > j.id AND newer.state IN ('pending', 'running', 'blocked')))
    )
)`;

const hasSavedSend = (row: Row) =>
  row.phase > 0 || row.sentAt > 0 || row.mode === 'next-day';

/** Phase 0 is the initial unanswered send; phase 1 is the prompt retry. */
export function unansweredDeadline(phase: number, sentAt: number) {
  return sentAt + (phase === 0 ? 0 : hour * Math.min(2 ** (phase - 1), 24));
}

export class AiCheckRetries {
  rebindReply?: (
    tx: DatabaseTransaction,
    key: string,
    retiredJob: number,
  ) => number | undefined;
  transferReply?: (
    tx: DatabaseTransaction,
    key: string,
    oldJobId: number,
    newJobId: number,
  ) => void;
  releaseReply?: (tx: DatabaseTransaction, key: string, job: number) => void;
  teamTrialInterrupted?: (tx: DatabaseTransaction) => void;
  rebindProducer?: (
    tx: DatabaseTransaction,
    row: RetryCarrier,
  ) => number | undefined;
  constructor(
    private readonly jobs: Jobs,
    private readonly now: () => number,
    private readonly storageBlocked: (destination: string) => boolean = () =>
      false,
  ) {}

  #row(db: ReadDatabase, key: string) {
    return db
      .select()
      .from(aiCheckRetry)
      .where(eq(aiCheckRetry.logicalKey, key))
      .get();
  }

  #save(tx: DatabaseTransaction, row: Row) {
    tx.db
      .insert(aiCheckRetry)
      .values(row)
      .onConflictDoUpdate({
        target: aiCheckRetry.logicalKey,
        set: row,
      })
      .run();
  }

  #delete(tx: DatabaseTransaction, key: string) {
    tx.db.delete(aiCheckRetry).where(eq(aiCheckRetry.logicalKey, key)).run();
  }

  #schedule(tx: DatabaseTransaction, destination: string, at: number) {
    this.jobs.enqueueAt(
      tx,
      {
        type: drainType,
        key: drainKey(destination),
        payload: { destination },
      },
      at,
    );
  }

  basis(db: ReadDatabase, basis: Basis | undefined) {
    if (!basis?.input) return;
    const row = this.#row(db, basis.logicalKey);
    if (!row || row.input !== basis.input) return;
    // Preserve an unanswered phase across a route move, not answered policy.
    if (
      row.basis === basis.id ||
      ((row.phase > 0 || row.mode === 'next-day') && row.state !== 'stopped')
    )
      return row;
  }

  block(db: ReadDatabase, basis: Basis) {
    const row = this.basis(db, basis);
    if (
      row?.state === 'stopped' ||
      row?.state === 'waiting' ||
      this.#row(db, basis.logicalKey)?.state === 'sending'
    )
      return modelInputWait(basis.logicalKey);
  }

  start(
    tx: DatabaseTransaction,
    request: CallRequest,
    destination: string,
    binding: string,
    generation: number,
  ) {
    const { basis } = request;
    if (!basis?.input) return;
    const previous = this.basis(tx.db, basis);
    const now = this.now();
    const row: Row = {
      logicalKey: basis.logicalKey,
      input: basis.input,
      basis: basis.id,
      revision: request.revisionId,
      task: request.task,
      checkKind: aiCheckKind(request.task, request.recipe),
      viewer: request.owner?.viewer ?? null,
      source: request.owner?.source ?? null,
      address: request.owner?.address ?? null,
      ownerProof: request.owner?.evidence ?? null,
      destination,
      binding,
      generation,
      jobId: request.job.id,
      jobKey: request.job.key,
      trigger: request.job.lastTriggerSeq,
      callId: request.id,
      attempt: request.job.attemptId,
      sentAt: now,
      changedAt: now,
      dueAt: null,
      batch: previous?.batch === true && previous.destination === destination,
      diagnostic: previous?.binding === binding ? previous.diagnostic : null,
      phase: previous?.phase ?? 0,
      mode: previous?.mode ?? 'initial',
      state: 'sending',
      reason: null,
    };
    this.#save(tx, row);
    this.#schedule(tx, destination, now + leaseCheckMs);
    if (previous && previous.destination !== destination)
      this.#schedule(tx, previous.destination, now);
    return row;
  }

  #beforeSend(
    request: Omit<CallRequest, 'inference'>,
    basis: Basis & { input: string },
    destination: string,
    binding: string,
    generation: number,
    reason: RetryReason,
    state: 'inline' | 'waiting',
  ): Row {
    const now = this.now();
    return {
      logicalKey: basis.logicalKey,
      input: basis.input,
      basis: basis.id,
      revision: request.revisionId,
      task: request.task,
      checkKind: aiCheckKind(request.task, request.recipe),
      viewer: request.owner?.viewer ?? null,
      source: request.owner?.source ?? null,
      address: request.owner?.address ?? null,
      ownerProof: request.owner?.evidence ?? null,
      destination,
      binding,
      generation,
      jobId: request.job.id,
      jobKey: request.job.key,
      trigger: request.job.lastTriggerSeq,
      callId: null,
      attempt: null,
      sentAt: 0,
      changedAt: now,
      dueAt: state === 'waiting' ? now : null,
      batch: false,
      diagnostic: null,
      phase: 0,
      mode: 'initial',
      state,
      reason,
    };
  }

  observeExecution(
    tx: DatabaseTransaction,
    request: Omit<CallRequest, 'inference'>,
    destination: string,
  ) {
    const { basis } = request;
    if (!basis?.input) return;
    const previous = this.#row(tx.db, basis.logicalKey);
    if (previous?.state === 'sending') return;
    const saved = this.basis(tx.db, basis);
    if (saved) {
      const priorJob = carrier(tx.db, saved.jobId);
      if (priorJob?.state === 'done' && priorJob.lastError !== 'coalesced') {
        this.retireCarrier(tx, saved.jobKey, saved.jobId);
      } else {
        if (priorJob?.state === 'dead')
          this.executionExhausted(tx, saved.jobKey, {
            id: priorJob.id,
            lastTriggerSeq: priorJob.trigger,
          });
        const current = this.#row(tx.db, basis.logicalKey) ?? saved;
        if (
          current.jobId === request.job.id &&
          saved.trigger === request.job.lastTriggerSeq
        ) {
          // A source/setup wake may have returned a parked handler to the
          // model dependency after its saved time already passed.
          if (
            current.state === 'waiting' &&
            current.dueAt !== null &&
            current.dueAt <= this.now()
          )
            this.wake(tx, current.destination);
          return;
        }
        // This carrier has checked current access and reproduced the exact basis.
        this.#save(tx, {
          ...current,
          jobId: request.job.id,
          jobKey: request.job.key,
          trigger: request.job.lastTriggerSeq,
        });
        this.wake(tx, current.destination);
        return;
      }
    }
    this.#save(
      tx,
      this.#beforeSend(
        request,
        { ...basis, input: basis.input },
        destination,
        request.revisionId,
        0,
        'attempts-used-up',
        'inline',
      ),
    );
    if (previous?.batch) this.wake(tx, previous.destination);
  }

  parkBeforeSend(
    tx: DatabaseTransaction,
    request: Omit<CallRequest, 'inference'>,
    destination: string,
    binding: string,
    generation: number,
    reason: RetryReason,
  ) {
    const basis = request.basis;
    if (!basis?.input) return;
    const previous = this.#row(tx.db, basis.logicalKey);
    if (previous?.state === 'sending') return;
    const admitted = this.basis(tx.db, basis);
    if (
      admitted &&
      !(admitted.state === 'inline' && admitted.reason === 'attempts-used-up')
    ) {
      if (admitted.state === 'released') {
        this.#save(tx, {
          ...admitted,
          state: 'waiting',
          batch: false,
          changedAt: this.now(),
        });
        this.wake(tx, admitted.destination);
      }
      return modelInputWait(basis.logicalKey);
    }
    this.#save(
      tx,
      this.#beforeSend(
        request,
        { ...basis, input: basis.input },
        destination,
        binding,
        generation,
        reason,
        'waiting',
      ),
    );
    if (previous?.batch) this.wake(tx, previous.destination);
    this.wake(tx, destination);
    return modelInputWait(basis.logicalKey);
  }

  #active(tx: DatabaseTransaction, request: Pick<CallRequest, 'basis' | 'id'>) {
    const row = request.basis && this.#row(tx.db, request.basis.logicalKey);
    if (row?.state === 'sending' && row.callId === request.id) return row;
  }

  noteLocalSearch(
    tx: DatabaseTransaction,
    request: Omit<CallRequest, 'inference'>,
  ) {
    if (request.owner?.evidence?.length)
      this.observeExecution(tx, request, 'local-embedding');
  }

  executionExhausted(
    tx: DatabaseTransaction,
    key: string,
    job: { id: number; lastTriggerSeq: number },
  ) {
    const row = this.#row(tx.db, logicalKeyFor(key));
    if (
      !row ||
      row.jobId !== job.id ||
      row.trigger !== job.lastTriggerSeq ||
      row.state === 'sending' ||
      row.state === 'stopped' ||
      (row.state === 'waiting' &&
        hasSavedSend(row) &&
        this.jobs.wasLeaseExhausted(tx.db, row.jobId, row.trigger))
    )
      return false;
    if (carrier(tx.db, job.id)?.state !== 'dead') return false;
    this.#save(tx, {
      ...row,
      state: 'stopped',
      reason: 'attempts-used-up',
      dueAt: null,
      batch: false,
      changedAt: this.now(),
    });
    this.wake(tx, row.destination);
    return true;
  }

  finish(
    tx: DatabaseTransaction,
    request: Pick<CallRequest, 'basis' | 'id'>,
    outcome:
      | { kind: 'ready' | 'retired' }
      | {
          kind: 'unanswered' | 'next-day' | 'repair' | 'stopped' | 'provider';
          reason: RetryReason;
          diagnostic?: string;
        },
  ) {
    const row = this.#active(tx, request);
    if (!row) return;
    this.#schedule(tx, row.destination, this.now());
    if (!('reason' in outcome)) {
      this.#delete(tx, row.logicalKey);
      this.jobs.unblock(tx, modelInputWait(row.logicalKey));
      return;
    }
    const now = this.now();
    const dueAt =
      outcome.kind === 'unanswered'
        ? unansweredDeadline(row.phase, row.sentAt)
        : outcome.kind === 'next-day'
          ? now + nextDayDelayMs
          : outcome.kind === 'provider'
            ? now
            : null;
    this.#save(tx, {
      ...row,
      callId: null,
      attempt: null,
      changedAt: now,
      dueAt,
      batch: outcome.kind === 'repair' && row.batch,
      diagnostic: outcome.diagnostic ?? row.diagnostic,
      phase:
        outcome.kind === 'unanswered'
          ? Math.min(row.phase + 1, 6)
          : outcome.kind === 'provider'
            ? row.phase
            : 0,
      mode:
        outcome.kind === 'next-day'
          ? 'next-day'
          : outcome.kind === 'repair'
            ? 'repair'
            : row.mode,
      state:
        outcome.kind === 'repair'
          ? 'inline'
          : outcome.kind === 'stopped'
            ? 'stopped'
            : 'waiting',
      reason: outcome.reason,
    });
  }

  reopen(tx: DatabaseTransaction, basis: Basis) {
    const row = this.#row(tx.db, basis.logicalKey);
    if (row?.basis === basis.id && row.state === 'stopped')
      this.#delete(tx, basis.logicalKey);
  }

  unused(tx: DatabaseTransaction, request: CallRequest) {
    const row = this.#active(tx, request);
    if (!row) return;
    if (row.phase === 0 && row.mode === 'initial')
      this.#delete(tx, row.logicalKey);
    else
      this.#save(tx, {
        ...row,
        state: 'waiting',
        batch: false,
        callId: null,
        attempt: null,
        dueAt: row.sentAt,
        reason: 'interrupted',
      });
    this.wake(tx, row.destination);
  }

  retireCarrier(
    tx: DatabaseTransaction,
    key: string,
    jobId: number,
    logicalKey = logicalKeyFor(key),
  ) {
    const row = this.#row(tx.db, logicalKey);
    if (row?.jobId !== jobId) return;
    this.#delete(tx, logicalKey);
    // The same logical key can carry another material version later.
    this.jobs.unblock(tx, modelInputWait(logicalKey));
    this.wake(tx, row.destination);
  }

  changeRoute(
    tx: DatabaseTransaction,
    task: Task,
    previousRevision: string,
    routeOnly: boolean,
    replacement?: RouteDestination,
  ) {
    const rows = tx.db
      .select()
      .from(aiCheckRetry)
      .where(
        and(
          eq(aiCheckRetry.revision, previousRevision),
          eq(aiCheckRetry.task, task),
        ),
      )
      .all();
    const pinned = new Set<string>();
    for (const row of rows) {
      if (
        routeOnly &&
        replacement &&
        row.destination === teamDestination &&
        (row.state === 'waiting' || row.state === 'released')
      ) {
        // Team's grant no longer covers this task. Keep the deadline and
        // phase, but take a new place in the API endpoint's recovery batch.
        this.#save(tx, {
          ...row,
          ...replacement,
          state: 'waiting',
          batch: false,
          diagnostic: null,
          reason:
            row.reason === 'team-review' ||
            row.reason === 'team-permission' ||
            row.reason === 'session'
              ? 'connection'
              : row.reason,
          changedAt: this.now(),
        });
        this.wake(tx, row.destination);
        this.wake(tx, replacement.destination);
        pinned.add(row.logicalKey);
        continue;
      }
      if (row.state === 'sending' || (routeOnly && row.state !== 'stopped')) {
        // A continuing carrier owns its pin. The replacement route may only
        // be selected after a guarded withdrawal or producer rebind.
        pinned.add(row.logicalKey);
        continue;
      }
      if (row.batch) this.wake(tx, row.destination);
      this.#delete(tx, row.logicalKey);
      if (row.state === 'stopped')
        this.jobs.wakeChangedModelRoute(tx, modelInputWait(row.logicalKey));
      else {
        // A material edit may withdraw an endpoint. Wake the existing
        // claimant without changing the trigger sequence or erasing its pin.
        pinned.add(row.logicalKey);
        this.jobs.unblock(tx, modelInputWait(row.logicalKey));
      }
    }
    return pinned;
  }

  continueRoute(
    tx: DatabaseTransaction,
    job: CallRequest['job'],
    payload: unknown,
  ) {
    const row = this.#row(tx.db, logicalKeyFor(job.key));
    if (
      row?.jobId !== job.id ||
      row.trigger !== job.lastTriggerSeq ||
      row.destination === teamDestination ||
      (row.state !== 'waiting' && row.state !== 'released')
    )
      return false;
    const prior = tx.db.get<{ type: string; priority: number }>(sql`
      SELECT type, base_priority AS priority FROM jobs WHERE id = ${job.id}
    `);
    if (!prior) return false;
    // Keep any newer handler's payload and park. Otherwise enqueue from the
    // current guarded capture, never from the old job's stored payload.
    const waiting = tx.db.get<Pick<Carrier, 'id' | 'trigger'>>(sql`
      SELECT id, last_trigger_seq AS trigger FROM jobs
      WHERE key = ${job.key} AND execution_mode = 'handler' AND state IN ('pending', 'blocked')
    `);
    const next =
      waiting ??
      carrier(
        tx.db,
        this.jobs.enqueue(tx, {
          ...prior,
          key: job.key,
          payload,
        }),
      )!;
    this.transferReply?.(tx, job.key, job.id, next.id);
    this.#save(tx, { ...row, jobId: next.id, trigger: next.trigger });
    this.wake(tx, row.destination);
    return true;
  }

  stoppedCarrier(db: ReadDatabase, key: string, jobId: number) {
    const row = this.#row(db, logicalKeyFor(key));
    return row?.jobId === jobId && row.state === 'stopped';
  }

  ownsInterruptedCarrier(
    db: ReadDatabase,
    key: string,
    jobId: number,
    trigger?: number,
  ) {
    const row = this.#row(db, logicalKeyFor(key));
    return (
      row?.jobId === jobId &&
      (trigger === undefined || row.trigger === trigger) &&
      (row.state === 'sending' ||
        (row.state === 'waiting' && hasSavedSend(row)))
    );
  }

  wake(tx: DatabaseTransaction, destination: string) {
    this.#schedule(tx, destination, this.now());
  }

  #drain(tx: DatabaseTransaction, destination: string, startup = false) {
    const now = this.now();
    if (this.storageBlocked(destination)) {
      this.#schedule(tx, destination, now + leaseCheckMs);
      return;
    }
    const rows = tx.db
      .select()
      .from(aiCheckRetry)
      .where(
        and(
          eq(aiCheckRetry.destination, destination),
          eq(aiCheckRetry.state, 'sending'),
        ),
      )
      .all();
    for (const row of rows) {
      if (
        tx.db.get(sql`
        SELECT 1 FROM jobs WHERE id = ${row.jobId} AND state = 'running'
          AND current_attempt_id = ${row.attempt}
      `)
      )
        continue;
      if (row.callId)
        tx.db
          .run(sql`UPDATE ai_usage SET outcome = 'indeterminate', finished_at_ms = ${now}
          WHERE id = ${row.callId} AND outcome = 'started'`);
      let budgetId = row.basis;
      if (row.destination === teamDestination && row.callId) {
        const team = tx.db
          .update(aiSubscriptionCalls)
          .set({ status: 'settled', handoff: 'indeterminate' })
          .where(
            and(
              eq(aiSubscriptionCalls.id, row.callId),
              eq(aiSubscriptionCalls.status, 'possible'),
            ),
          )
          .returning({ budget: aiSubscriptionCalls.basis })
          .get();
        if (team) budgetId = team.budget;
        if (retireTeamTrial(tx, row.callId, Date.now()))
          this.teamTrialInterrupted?.(tx);
      }
      if (row.mode !== 'next-day')
        tx.db
          .update(aiInputBudgets)
          .set({
            reservations: sql`max(0, ${aiInputBudgets.reservations} - 1)`,
          })
          .where(eq(aiInputBudgets.id, budgetId))
          .run();
      // A carrier that is reclaimed will encounter the same saved slot.
      this.#save(tx, {
        ...row,
        state: 'waiting',
        phase: Math.min(row.phase + 1, 6),
        callId: null,
        attempt: null,
        dueAt: unansweredDeadline(row.phase, row.sentAt),
        batch: false,
        reason: startup ? 'service-stopped' : 'interrupted',
        changedAt: now,
      });
      const job = carrier(tx.db, row.jobId);
      if (job?.state === 'dead' && job.lastError !== 'lease-expired')
        this.executionExhausted(tx, row.jobKey, {
          id: job.id,
          lastTriggerSeq: job.trigger,
        });
      this.releaseReply?.(tx, row.jobKey, row.jobId);
    }
    const team =
      destination === teamDestination ? subscription(tx.db) : undefined;
    const paused = team
      ? !!team.pause ||
        !!subscriptionOwnerBlock(team, Date.now()) ||
        team.availability?.stage === 'inspect'
      : !!tx.db.get(sql`SELECT 1 FROM ai_endpoint_runtime
          WHERE endpoint_id = ${destination} AND state <> 'ready'`);
    tx.db.run(sql`UPDATE ai_check_retry SET batch = 0,
        state = CASE WHEN state = 'released' AND EXISTS (SELECT 1 FROM jobs
          WHERE id = ai_check_retry.job_id AND state = 'blocked') THEN 'waiting' ELSE state END
      WHERE destination = ${destination} AND batch = 1 AND state <> 'sending'
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE id = ai_check_retry.job_id
          AND (state IN ('running', 'pending') OR
            (state = 'blocked' AND blocked_reason = 'ai-failed-input:' || ai_check_retry.logical_key)))`);
    const outstanding = tx.db.get(sql`
      SELECT 1 FROM ai_check_retry WHERE destination = ${destination} AND batch = 1
    `);
    const trial = team?.availability?.stage === 'trial';
    if (!paused && !outstanding && (!trial || !team?.availability?.trialCall)) {
      const due = tx.db
        .select()
        .from(aiCheckRetry)
        .where(
          and(
            eq(aiCheckRetry.destination, destination),
            eq(aiCheckRetry.state, 'waiting'),
            sql`${aiCheckRetry.dueAt} <= ${now}`,
            sql`NOT EXISTS (SELECT 1 FROM ai_timeout_diagnostics
          WHERE id = ${aiCheckRetry.diagnostic} AND state <> 'completed')`,
            releasableCarrier,
          ),
        )
        .orderBy(
          ...(trial
            ? [
                sql`CASE WHEN coalesce(${aiCheckRetry.address}, ${aiCheckRetry.logicalKey}) IN (
                SELECT value FROM json_each(${JSON.stringify(team.availability?.suspects ?? [])})
              ) THEN 2 WHEN ${aiCheckRetry.phase} = 0 THEN 0 ELSE 1 END`,
              ]
            : []),
          aiCheckRetry.dueAt,
          aiCheckRetry.jobId,
        )
        .limit(trial ? 1 : 2)
        .all();
      for (const row of due) {
        let job = carrier(tx.db, row.jobId);
        if (job?.state === 'dead' || job?.lastError === 'coalesced') {
          const reply = row.jobKey.startsWith('attention.asks.check:');
          const lane = row.jobKey.startsWith('attention.unstructured:')
            ? row.jobKey.replace(
                'attention.unstructured:',
                'attention.unstructured.background:',
              )
            : row.jobKey.replace(
                'attention.unstructured.background:',
                'attention.unstructured:',
              );
          const newer = tx.db.get<Carrier>(sql`
            SELECT id, last_trigger_seq AS trigger, key, state, last_error AS lastError
            FROM jobs WHERE key IN (${row.jobKey}, ${lane}) AND id > ${row.jobId}
            ORDER BY id DESC LIMIT 1
          `);
          const successor =
            (job.lastError === 'coalesced' ||
              this.jobs.wasLeaseExhausted(tx.db, row.jobId, row.trigger)) &&
            (reply
              ? this.rebindReply?.(tx, row.jobKey, row.jobId)
              : newer
                ? ['pending', 'running', 'blocked'].includes(newer.state)
                  ? newer.id
                  : undefined
                : this.rebindProducer?.(tx, row));
          const rebound = successor ? carrier(tx.db, successor) : undefined;
          if (!rebound) {
            this.retireCarrier(tx, row.jobKey, row.jobId, row.logicalKey);
            continue;
          }
          job = rebound;
        }
        if (!job) continue;
        this.#save(tx, {
          ...row,
          jobId: job.id,
          jobKey: job.key,
          trigger: job.trigger,
          state: 'released',
          batch: true,
          changedAt: now,
        });
        this.jobs.unblock(tx, modelInputWait(row.logicalKey));
      }
    }
    const next = tx.db.get<{ at: number | null }>(sql`
      SELECT min(due_at) AS at FROM ai_check_retry
        WHERE destination = ${destination} AND state = 'waiting'
          AND NOT EXISTS (SELECT 1 FROM ai_timeout_diagnostics
            WHERE id = ai_check_retry.diagnostic AND state <> 'completed')
          AND ${releasableCarrier}
    `)?.at;
    const active = tx.db.get(sql`
      SELECT 1 FROM ai_check_retry WHERE destination = ${destination} AND state = 'sending'
    `);
    if (!paused && next != null && next > now)
      this.#schedule(tx, destination, next);
    if (active || outstanding || (!paused && next != null && next <= now))
      this.#schedule(tx, destination, now + leaseCheckMs);
  }

  register() {
    this.jobs.defineJobType({
      type: drainType,
      payload: z.strictObject({ destination: z.string().min(1) }),
      keyFor: ({ destination }) => drainKey(destination),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx, { destination }) => {
        const current = () => true;
        ctx.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) => this.#drain(tx, destination),
        );
      },
    });
    this.jobs.registerRecovery((tx) => {
      for (const { destination } of tx.db
        .selectDistinct({ destination: aiCheckRetry.destination })
        .from(aiCheckRetry)
        .where(sql`${aiCheckRetry.state} IN ('sending', 'waiting', 'released')`)
        .all())
        this.#drain(tx, destination, true);
    });
  }
}
