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

const hour = 3_600_000;
export const nextDayDelayMs = 24 * hour;
const leaseCheckMs = 10_000;
export const teamDestination = 'subscription:claude-team';
const drainType = 'ai.retry.drain';
const drainKey = (destination: string) => drainType + ':' + destination;
type Row = typeof aiCheckRetry.$inferSelect;
export type RetryReason = NonNullable<Row['reason']>;
type Basis = { logicalKey: string; id: string; input?: string };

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
  releaseReply?: (tx: DatabaseTransaction, key: string, job: number) => void;
  rebindGenerated?: (tx: DatabaseTransaction, row: Row) => number | undefined;
  constructor(
    private readonly jobs: Jobs,
    private readonly now: () => number,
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
    if (admitted) {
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
    const now = this.now();
    this.#save(tx, {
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
      dueAt: now,
      batch: false,
      diagnostic: null,
      phase: 0,
      mode: 'initial',
      state: 'waiting',
      reason,
    });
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
    const { basis, owner } = request;
    if (!basis?.input || !owner?.evidence?.length) return;
    const now = this.now();
    this.#save(tx, {
      logicalKey: basis.logicalKey,
      input: basis.input,
      basis: basis.id,
      revision: request.revisionId,
      task: 'embedding',
      checkKind: 'search',
      viewer: owner.viewer,
      source: owner.source,
      address: null,
      ownerProof: owner.evidence,
      destination: 'local-embedding',
      binding: request.revisionId,
      generation: 0,
      jobId: request.job.id,
      jobKey: request.job.key,
      trigger: request.job.lastTriggerSeq,
      callId: null,
      attempt: null,
      sentAt: now,
      changedAt: now,
      dueAt: null,
      batch: false,
      diagnostic: null,
      phase: 0,
      mode: 'initial',
      state: 'inline',
      reason: 'attempts-used-up',
    });
  }

  localSearchExhausted(
    tx: DatabaseTransaction,
    jobId: number,
    trigger: number,
  ) {
    tx.db
      .update(aiCheckRetry)
      .set({ state: 'stopped', changedAt: this.now() })
      .where(
        and(
          eq(aiCheckRetry.destination, 'local-embedding'),
          eq(aiCheckRetry.jobId, jobId),
          eq(aiCheckRetry.trigger, trigger),
        ),
      )
      .run();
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

  retireCarrier(tx: DatabaseTransaction, key: string, jobId: number) {
    const logicalKey = modelInputKey(key);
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

  ownsInterruptedCarrier(
    db: ReadDatabase,
    key: string,
    jobId: number,
    trigger?: number,
  ) {
    const row = this.#row(db, modelInputKey(key));
    return (
      row?.jobId === jobId &&
      (trigger === undefined || row.trigger === trigger) &&
      (row.state === 'sending' || row.reason === 'interrupted')
    );
  }

  wake(tx: DatabaseTransaction, destination: string) {
    this.#schedule(tx, destination, this.now());
  }

  #drain(tx: DatabaseTransaction, destination: string) {
    const now = this.now();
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
        reason: 'interrupted',
        changedAt: now,
      });
      this.releaseReply?.(tx, row.jobKey, row.jobId);
    }
    const team =
      destination === teamDestination ? subscription(tx.db) : undefined;
    const paused = team
      ? !!team.pause || !team.grant || team.availability?.stage === 'inspect'
      : !!tx.db.get(sql`SELECT 1 FROM ai_endpoint_runtime
          WHERE endpoint_id = ${destination} AND state <> 'ready'`);
    tx.db.run(sql`UPDATE ai_check_retry SET batch = 0
      WHERE destination = ${destination} AND batch = 1 AND state <> 'sending'
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE id = ai_check_retry.job_id
          AND state IN ('running', 'pending', 'blocked'))`);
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
            sql`EXISTS (SELECT 1 FROM jobs WHERE id = ${aiCheckRetry.jobId}
          AND (state IN ('running', 'pending', 'blocked') OR
            (state = 'dead' AND last_error = 'lease-expired'
             AND (${aiCheckRetry.jobKey} LIKE 'attention.asks.check:%'
               OR ${aiCheckRetry.checkKind} IN ('summary', 'details')))))`,
          ),
        )
        .orderBy(
          ...(trial
            ? [sql`CASE WHEN ${aiCheckRetry.phase} = 0 THEN 0 ELSE 1 END`]
            : []),
          aiCheckRetry.dueAt,
          aiCheckRetry.jobId,
        )
        .limit(trial ? 1 : 2)
        .all();
      for (const row of due) {
        let jobId = row.jobId;
        if (this.jobs.status(tx.db, row.jobId) === 'dead') {
          const successor =
            this.jobs.wasLeaseExhausted(tx.db, row.jobId, row.trigger) &&
            (row.jobKey.startsWith('attention.asks.check:')
              ? this.rebindReply?.(tx, row.jobKey, row.jobId)
              : this.rebindGenerated?.(tx, row));
          if (!successor) {
            this.#delete(tx, row.logicalKey);
            continue;
          }
          jobId = successor;
        }
        this.#save(tx, {
          ...row,
          jobId,
          state: 'released',
          batch: true,
          changedAt: now,
        });
        this.jobs.unblock(tx, modelInputWait(row.logicalKey));
      }
    }
    const next = tx.db.get<{ at: number | null }>(sql`
      SELECT min(due_at) AS at FROM ai_check_retry r JOIN jobs j ON j.id = r.job_id
        WHERE r.destination = ${destination} AND r.state = 'waiting'
          AND NOT EXISTS (SELECT 1 FROM ai_timeout_diagnostics
            WHERE id = r.diagnostic AND state <> 'completed')
          AND (j.state IN ('running', 'pending', 'blocked') OR
            (j.state = 'dead' AND j.last_error = 'lease-expired'
             AND (r.job_key LIKE 'attention.asks.check:%' OR r.check_kind IN ('summary', 'details'))))
    `)?.at;
    const active = tx.db.get(sql`
      SELECT 1 FROM ai_check_retry WHERE destination = ${destination} AND state = 'sending'
    `);
    if (!paused && next != null && next > now)
      this.#schedule(tx, destination, next);
    if (active) this.#schedule(tx, destination, now + leaseCheckMs);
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
        this.#drain(tx, destination);
    });
  }
}
