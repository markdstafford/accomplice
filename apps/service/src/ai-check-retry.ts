import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import {
  aiInputBudgets,
  claudeKind,
  recipes,
  connectionById,
  languageSettingsRow,
  resolveCheck,
  type Connection,
} from '@accomplice/ai';
import {
  continueWith,
  modelInputKey,
  modelInputWait,
  type Jobs,
} from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import type { CallRequest } from './ai-jobs.js';
import { abandonUsage, unansweredDeadline } from './ai-send-ledger.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import { aiCheckKind } from './ai-check-kind.js';
import { retryGroupingOrder } from './ai-order.js';
import { currentConversationBinding } from '@accomplice/conversations';
import { provenEvidence, visibleConversation } from './ai-check-authority.js';

const hour = 3_600_000;
export const nextDayDelayMs = 24 * hour;
const leaseCheckMs = 10_000;
/** Work whose step has no usable connection waits here. */
export const needsSetup = 'needs-setup';
const drainType = 'ai.retry.drain';
const lengthType = 'ai.retry.claude-length-transition';
const lengthWork = {
  type: lengthType,
  key: lengthType + ':installation',
  payload: {},
};
const lengthPage = 64;
export const logicalKeyFor = (key: string) =>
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

/** The stop still speaks for the newest request for its question. */
export const retryStopCurrent = sql`(r.state = 'stopped' AND (j.state IS NULL
  OR (j.state <> 'done' AND j.last_trigger_seq = r.trigger) OR ${retryCoalesced}))`;

// A released carrier may be pending, claimed, or parked on this exact
// model dependency. A source-held job does not take a place in the batch, and
// neither does a question that may still be with a provider or needs review.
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
) AND NOT EXISTS (
  SELECT 1 FROM ai_subscription_calls c
  WHERE c.input = ${aiCheckRetry.input} AND c.status <> 'settled'
)`;

const limits: RetryReason[] = ['rate-limited', 'quota'];
/**
 * A limit refused its last send. These go last, the one that waited longest
 * first. One that was only parked behind the pause was never sent.
 */
const refused = (row: Row) =>
  row.sentAt > 0 && row.reason !== null && limits.includes(row.reason);
const isRefused = and(
  gt(aiCheckRetry.sentAt, 0),
  inArray(aiCheckRetry.reason, limits),
)!;
/** Its wait comes from the schedule. An answer takes far less than this. */
const scheduled = (row: Row) =>
  refused(row) &&
  row.phase > 0 &&
  row.dueAt !== null &&
  row.dueAt - row.sentAt >= hour;
const isScheduled = and(
  isRefused,
  gt(aiCheckRetry.phase, 0),
  sql`${aiCheckRetry.dueAt} - ${aiCheckRetry.sentAt} >= ${hour}`,
)!;

const hasSavedSend = (row: Row) =>
  row.phase > 0 || row.sentAt > 0 || row.mode === 'next-day';

/** What the retry schedule asks about a connection. */
type RetryGate = {
  /** A result from it is still waiting to be saved. */
  storageBlocked(destination: string): boolean;
  /** Close its sends whose caller is gone. */
  settleUnowned(tx: DatabaseTransaction, destination: string): void;
  /** How many saved checks it can take, and whose go last. */
  capacity(
    db: ReadDatabase,
    connection: Connection,
  ): { rows: number; last: readonly string[] } | undefined;
};

const openGate: RetryGate = {
  storageBlocked: () => false,
  settleUnowned: () => {},
  capacity: () => ({ rows: 2, last: [] }),
};

export class AiCheckRetries {
  rebindReply?: (
    tx: DatabaseTransaction,
    key: string,
    retiredJob: number,
  ) => number | undefined;
  releaseReply?: (tx: DatabaseTransaction, key: string, job: number) => void;
  rebindProducer?: (
    tx: DatabaseTransaction,
    row: RetryCarrier,
  ) => number | undefined;
  constructor(
    private readonly jobs: Jobs,
    private readonly now: () => number,
    private readonly gate: RetryGate = openGate,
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
    // This stop was about the model. With AI on, a check gets this far only
    // once that works again. With AI off, `parkOff` keeps the stop.
    if (row.state === 'stopped' && row.reason === 'settings') return;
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

  /**
   * A limit refused this question before, and `proven` says that its provider
   * has worked since. Then the limit may be about this one check. Without such
   * proof the whole provider may be limited, and the check only waits for it.
   */
  limitedBefore(
    db: ReadDatabase,
    basis: Basis | undefined,
    binding: string,
    works: (send: Row) => boolean,
  ) {
    const row = this.basis(db, basis);
    if (
      !row ||
      row.basis !== basis?.id ||
      row.binding !== binding ||
      !refused(row)
    )
      return;
    if (scheduled(row)) return 'scheduled';
    if (works(row)) return 'proven';
  }

  /**
   * Ask the checks that a limit held back as soon as the connection can. Their
   * schedule starts over, or each release would double the wait of those that
   * are refused again. A check on its way for another reason keeps its place.
   */
  retryLimited(tx: DatabaseTransaction, destination: string) {
    tx.db
      .update(aiCheckRetry)
      .set({ phase: 0, dueAt: sql`${aiCheckRetry.sentAt}` })
      .where(
        and(
          eq(aiCheckRetry.destination, destination),
          eq(aiCheckRetry.state, 'waiting'),
          isScheduled,
        ),
      )
      .run();
    this.wake(tx, destination);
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
      checkKind: aiCheckKind(request.recipe),
      recipe: request.recipe ?? null,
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
      lengthRecheck: false,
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
    state: 'inline' | 'waiting' | 'stopped',
  ): Row {
    const now = this.now();
    return {
      logicalKey: basis.logicalKey,
      input: basis.input,
      basis: basis.id,
      revision: request.revisionId,
      task: request.task,
      checkKind: aiCheckKind(request.recipe),
      recipe: request.recipe ?? null,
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
      lengthRecheck: false,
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
      // A second try that was about to go out waits as well, and stays owed.
      if (admitted.state === 'released' || admitted.state === 'inline') {
        const now = this.now();
        this.#save(tx, {
          ...admitted,
          state: 'waiting',
          batch: false,
          dueAt: admitted.dueAt ?? now,
          changedAt: now,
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

  /** Say that this check waits for the switch, unless its model refused it. */
  parkOff(
    tx: DatabaseTransaction,
    request: Omit<CallRequest, 'inference'>,
    connection: Pick<Connection, 'id' | 'activeBinding'>,
  ) {
    const { basis } = request;
    const row = basis && this.#row(tx.db, basis.logicalKey);
    if (row?.state === 'stopped' && row.basis === basis?.id) return;
    this.parkBeforeSend(
      tx,
      request,
      connection.id,
      String(connection.activeBinding),
      0,
      'needs-setup',
    );
  }

  /**
   * The day is full, so it was not sent after all. Its place in the batch is
   * free again. What it waited for before, and what is owed, stay as they are.
   */
  waitForDay(tx: DatabaseTransaction, basis: Basis) {
    const row = this.basis(tx.db, basis);
    if (row?.state === 'released')
      this.#save(tx, { ...row, state: 'waiting', batch: false });
    else if (row?.state === 'inline' && row.batch)
      this.#save(tx, { ...row, batch: false });
  }

  /** It may not be asked again. Say why, and give its place to the next check. */
  spent(tx: DatabaseTransaction, basis: Basis, reason: RetryReason) {
    const row = this.basis(tx.db, basis);
    if (row?.state !== 'released' && row?.state !== 'inline') return;
    this.#save(tx, {
      ...row,
      state: 'stopped',
      reason,
      batch: false,
      dueAt: null,
      changedAt: this.now(),
    });
    this.wake(tx, row.destination);
  }

  /** Larger than this connection accepts. A different model may take it. */
  tooLong(
    tx: DatabaseTransaction,
    request: Omit<CallRequest, 'inference'>,
    connection: Pick<Connection, 'id' | 'activeBinding' | 'generation'>,
  ) {
    const { basis } = request;
    if (!basis?.input) return;
    this.#save(
      tx,
      this.#beforeSend(
        request,
        { ...basis, input: basis.input },
        connection.id,
        String(connection.activeBinding),
        connection.generation,
        'input-too-long',
        'stopped',
      ),
    );
    this.wake(tx, connection.id);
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
          /** The same limit again, although the provider works. */
          repeated?: boolean;
        },
  ) {
    const row = this.#active(tx, request);
    if (!row) return this.#late(tx, request);
    this.#schedule(tx, row.destination, this.now());
    if (!('reason' in outcome)) {
      this.#delete(tx, row.logicalKey);
      this.jobs.unblock(tx, modelInputWait(row.logicalKey));
      return;
    }
    const now = this.now();
    const later =
      outcome.kind === 'unanswered' ||
      (outcome.repeated && limits.includes(outcome.reason));
    const dueAt = later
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
      phase: later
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

  /** Its caller stopped waiting, so what became of it is unknown. */
  interrupted(tx: DatabaseTransaction, request: CallRequest) {
    const row = this.#active(tx, request);
    if (!row) return this.#late(tx, request);
    this.#interrupt(tx, row, 'interrupted');
    this.wake(tx, row.destination);
  }
  /** A call its schedule gave up on no longer keeps the question waiting. */
  #late(tx: DatabaseTransaction, { basis }: Pick<CallRequest, 'basis'>) {
    const row = basis && this.#row(tx.db, basis.logicalKey);
    if (row?.state === 'waiting') this.wake(tx, row.destination);
  }
  #interrupt(
    tx: DatabaseTransaction,
    row: Row,
    reason: 'interrupted' | 'service-stopped',
  ) {
    const now = this.now();
    if (row.callId) abandonUsage(tx, row.callId, now);
    if (row.mode !== 'next-day')
      tx.db
        .update(aiInputBudgets)
        .set({
          reservations: sql`max(0, ${aiInputBudgets.reservations} - 1)`,
        })
        .where(eq(aiInputBudgets.id, row.basis))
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
      reason,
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

  /** Nothing was sent. The question goes back to where it was. */
  unused(tx: DatabaseTransaction, request: CallRequest) {
    const row = this.#active(tx, request);
    if (!row) return this.#late(tx, request);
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

  /**
   * Keep saved waits with the connection their step uses now. A move keeps the
   * due time, the phase and what is known about an unanswered send. Work that
   * stopped under an earlier model may try the new one. Returns every input
   * that something else will wake.
   */
  follow(tx: DatabaseTransaction, destination?: string) {
    const waiting = new Set<string>();
    const rows = tx.db
      .select()
      .from(aiCheckRetry)
      .where(
        and(
          sql`${aiCheckRetry.recipe} IS NOT NULL`,
          destination === undefined
            ? undefined
            : eq(aiCheckRetry.destination, destination),
        ),
      )
      .all();
    const choices = new Map<string, ReturnType<typeof resolveCheck>>();
    for (const row of rows) {
      const recipe = row.recipe!;
      const choice = choices.get(recipe) ?? resolveCheck(tx.db, recipe);
      choices.set(recipe, choice);
      const { selected } = choice;
      if (row.state === 'stopped') {
        if (!selected || selected.revision.id === row.revision) continue;
        this.#delete(tx, row.logicalKey);
        this.jobs.wakeChangedModelRoute(tx, modelInputWait(row.logicalKey));
        continue;
      }
      if (row.state !== 'inline') waiting.add(row.logicalKey);
      // A call in flight still belongs to the connection that took it.
      if (row.state === 'sending') continue;
      const next = selected?.connection.id ?? needsSetup;
      const binding = String(selected?.connection.activeBinding);
      // The limit was about the old model or key. The new one may answer now.
      const retry =
        selected !== undefined &&
        scheduled(row) &&
        (selected.revision.id !== row.revision || binding !== row.binding);
      if (next === row.destination && !retry) continue;
      this.#save(tx, {
        ...row,
        destination: next,
        ...(selected && {
          revision: selected.revision.id,
          binding,
          generation: 0,
        }),
        phase: retry ? 0 : row.phase,
        dueAt: retry ? row.sentAt : row.dueAt,
        state: row.state === 'released' ? 'waiting' : row.state,
        batch: false,
        diagnostic: null,
        reason: selected || hasSavedSend(row) ? row.reason : 'needs-setup',
        changedAt: this.now(),
      });
      this.wake(tx, row.destination);
      this.wake(tx, next);
    }
    return waiting;
  }

  wakeAll(tx: DatabaseTransaction) {
    for (const { destination } of tx.db
      .selectDistinct({ destination: aiCheckRetry.destination })
      .from(aiCheckRetry)
      .where(sql`${aiCheckRetry.state} IN ('sending', 'waiting', 'released')`)
      .all())
      this.wake(tx, destination);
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
    if (this.gate.storageBlocked(destination)) {
      this.#schedule(tx, destination, now + leaseCheckMs);
      return;
    }
    this.gate.settleUnowned(tx, destination);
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
      this.#interrupt(tx, row, startup ? 'service-stopped' : 'interrupted');
    }
    // Settling a call can leave its next attempt with another connection.
    this.follow(tx, destination);
    if (destination === needsSetup) return;
    const connection = connectionById(tx.db, destination);
    const capacity = !connection
      ? { rows: 2, last: [] }
      : languageSettingsRow(tx.db).enabled
        ? this.gate.capacity(tx.db, connection)
        : undefined;
    const last = JSON.stringify(capacity?.last ?? []);
    tx.db.run(sql`UPDATE ai_check_retry SET batch = 0,
        state = CASE WHEN state = 'released' AND EXISTS (SELECT 1 FROM jobs
          WHERE id = ai_check_retry.job_id AND state = 'blocked') THEN 'waiting' ELSE state END
      WHERE destination = ${destination} AND batch = 1 AND state <> 'sending'
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE id = ai_check_retry.job_id
          AND (state IN ('running', 'pending') OR
            (state = 'blocked' AND blocked_reason = 'ai-failed-input:' || ai_check_retry.logical_key)))`);
    // Parked releases must not hold up due work on a healthy connection.
    // The send gate still serializes a recovering session's trial.
    const outstanding = tx.db.get(sql`
      SELECT 1 FROM ai_check_retry WHERE destination = ${destination} AND batch = 1
        AND (${capacity?.rows === 1 ? 1 : 0} OR state = 'sending' OR EXISTS (
          SELECT 1 FROM jobs WHERE id = ai_check_retry.job_id AND state = 'running'))
    `);
    if (capacity && !outstanding) {
      const dueCheck = tx.db.get(sql`SELECT 1 FROM ai_check_retry WHERE
        destination = ${destination} AND state = 'waiting' AND due_at <= ${now}
        AND recipe IS NOT NULL LIMIT 1`);
      const order = dueCheck ? retryGroupingOrder(tx.db, now) : undefined;
      const rankedGrouping =
        order && order.ranks.size
          ? JSON.stringify(Object.fromEntries(order.ranks))
          : undefined;
      const held =
        order && order.waits.size
          ? JSON.stringify([...order.waits])
          : undefined;
      const borrowedColumn = (column: 'live' | 'latest' | 'address') =>
        rankedGrouping
          ? sql`json_extract(${rankedGrouping}, '$."' || ${aiCheckRetry.jobId} || '".' || ${column})`
          : sql`NULL`;
      const rankColumn = (column: 'live_sequence' | 'latest_ms') => sql`(
        SELECT ${sql.raw(column)} FROM ai_conversation_order o
        WHERE o.viewer = ${aiCheckRetry.viewer} AND o.address = ${aiCheckRetry.address}
          AND ${
            column === 'latest_ms'
              ? sql`1`
              : sql`EXISTS (
            SELECT 1 FROM conversation_projected_members p JOIN source_messages s ON s.id = p.message_id
            WHERE p.viewer = o.viewer AND p.message_id = o.live_message AND p.address = o.address AND s.deleted = 0
          )`
          }
      )`;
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
            held
              ? sql`(${aiCheckRetry.address} IS NULL OR ${aiCheckRetry.address}
              NOT IN (SELECT value FROM json_each(${held})))`
              : undefined,
          ),
        )
        .orderBy(
          sql`coalesce(${aiCheckRetry.address}, ${aiCheckRetry.logicalKey})
            IN (SELECT value FROM json_each(${last}))`,
          sql`(${isRefused})`,
          ...(capacity.rows === 1
            ? [
                sql`CASE WHEN ${isRefused} THEN 0 ELSE ${aiCheckRetry.phase} END`,
              ]
            : []),
          sql`coalesce(${rankColumn('live_sequence')}, ${borrowedColumn('live')}, 0) DESC`,
          sql`coalesce(${rankColumn('latest_ms')}, ${borrowedColumn('latest')}) DESC NULLS LAST`,
          sql`coalesce(${aiCheckRetry.address}, ${borrowedColumn('address')})`,
          sql`CASE ${aiCheckRetry.recipe}
            WHEN 'ask-generation' THEN 1 WHEN 'ask-reply' THEN 1
            WHEN 'unstructured-rules' THEN 2 WHEN 'properties' THEN 3
            WHEN 'outcome-evidence' THEN 4 WHEN 'topic-assignment' THEN 5 ELSE 0 END`,
          aiCheckRetry.dueAt,
          aiCheckRetry.jobId,
        )
        .limit(capacity.rows)
        .all()
        // Its refusal pauses the connection before a check beside it is sent.
        .filter((row, _, [first]) => refused(row) === refused(first!));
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
    if (capacity && next != null && next > now)
      this.#schedule(tx, destination, next);
    if (active || outstanding || (capacity && next != null && next <= now))
      this.#schedule(tx, destination, now + leaseCheckMs);
  }

  #reconsiderLength(tx: DatabaseTransaction) {
    const page = tx.db
      .select()
      .from(aiCheckRetry)
      .where(sql`${aiCheckRetry.lengthRecheck} = 1`)
      .orderBy(aiCheckRetry.logicalKey)
      .limit(lengthPage)
      .all();
    const binding = currentConversationBinding(tx.db);
    for (const row of page) {
      tx.db
        .update(aiCheckRetry)
        .set({ lengthRecheck: false })
        .where(eq(aiCheckRetry.logicalKey, row.logicalKey))
        .run();
      if (
        !binding ||
        !row.recipe ||
        !recipes.includes(row.recipe) ||
        row.state !== 'stopped' ||
        row.reason !== 'input-too-long'
      )
        continue;
      const live = tx.db.get(sql`
        SELECT 1 FROM ai_check_retry r
        JOIN jobs j ON j.id = r.job_id AND j.key = r.job_key
          AND j.last_trigger_seq = r.trigger AND j.state IN ('pending', 'blocked', 'running')
        LEFT JOIN conversation_projected_rows c ON c.viewer = r.viewer AND c.address = r.address
        WHERE r.logical_key = ${row.logicalKey}
          AND r.viewer = ${binding.viewer} AND r.source = ${binding.sourceId}
          AND CASE WHEN r.address IS NULL THEN ${provenEvidence}
            ELSE c.address IS NOT NULL AND ${visibleConversation(sql`r.source`)} END
      `);
      if (!live) continue;
      const { selected } = resolveCheck(tx.db, row.recipe);
      if (
        selected?.connection.kind !== claudeKind ||
        selected.connection.billing !== 'subscription' ||
        selected.connection.id !== row.destination ||
        String(selected.connection.activeBinding) !== row.binding ||
        selected.revision.id !== row.revision
      )
        continue;
      this.#delete(tx, row.logicalKey);
      this.jobs.wakeChangedModelRoute(tx, modelInputWait(row.logicalKey));
    }
    if (page.length === lengthPage) return continueWith({});
  }

  register() {
    this.jobs.defineJobType({
      type: lengthType,
      keyFor: () => lengthWork.key,
      payload: z.strictObject({}),
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx) => {
        const current = () => true;
        ctx.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) => this.#reconsiderLength(tx),
        );
      },
    });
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
      if (
        tx.db.get(
          sql`SELECT 1 FROM ai_check_retry WHERE length_recheck = 1 LIMIT 1`,
        ) &&
        !this.jobs.hasObligation(tx, lengthWork.key)
      )
        this.jobs.enqueue(tx, lengthWork);
      this.follow(tx);
      for (const { destination } of tx.db
        .selectDistinct({ destination: aiCheckRetry.destination })
        .from(aiCheckRetry)
        .where(sql`${aiCheckRetry.state} IN ('sending', 'waiting', 'released')`)
        .all())
        this.#drain(tx, destination, true);
    });
  }
}
