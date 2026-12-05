import { aiCallIntents, markCallIndeterminate } from '@accomplice/ai';
import { continueWith, defer, type Jobs } from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { and, eq } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { CallRequest } from './ai-jobs.js';
import type { Admission, AiRuntime } from './ai-runtime.js';

type Intent = typeof aiCallIntents.$inferSelect;
export type SettlementTransition =
  | { callId: string; state: 'resolved' }
  | {
      callId: string;
      state: 'unconfirmed';
      endpointId: string;
      endpointVersion: number;
      credentialVersion: number | null;
      sinceMs: number;
      nextCheckAtMs: number;
    };
const recheck = {
  type: 'ai.settlement.recheck',
  key: 'ai.settlement.recheck:installation',
  payload: {},
};
const waitForCall = (id: string) => 'ai-call-in-flight:' + id;
const waitForSettlement = (id: string) => 'ai-settlement-unconfirmed:' + id;
// Destination cancellation plus its grace period. Client timeouts are shorter.
const cancellationHorizonMs = 65_000;

function intent(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(aiCallIntents)
    .where(eq(aiCallIntents.callId, id))
    .get();
}

function earliest(db: ReadDatabase) {
  return db
    .select()
    .from(aiCallIntents)
    .orderBy(aiCallIntents.deadlineMs, aiCallIntents.callId)
    .limit(1)
    .get();
}

export class AiSettlements {
  readonly #unconfirmed = new Map<string, string>();
  readonly #live = new Set<string>();

  constructor(
    private readonly db: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly runtime: AiRuntime,
    private readonly now: () => number,
    private readonly notify?: (transition: SettlementTransition) => void,
  ) {}

  register() {
    this.jobs.defineJobType({
      type: recheck.type,
      keyFor: () => recheck.key,
      payload: z.strictObject({}),
      priorityClass: 'normal',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1_000 },
      onLeaseExpired: 'reclaim',
      handler: (ctx) => {
        const captured = ctx.read(earliest);
        if (captured && captured.deadlineMs > this.now())
          return defer(captured.deadlineMs);
        const current = (db: ReadDatabase) =>
          earliest(db)?.callId === captured?.callId;
        ctx.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) => {
            if (!captured) return;
            markCallIndeterminate(tx.db, captured.callId, this.now());
            this.runtime.interrupted(tx, captured);
            this.#finish(tx, captured);
            const next = earliest(tx.db);
            if (next && next.deadlineMs <= this.now()) return continueWith({});
            this.#schedule(tx, next);
          },
        );
      },
    });
    this.jobs.registerRecovery((tx) => {
      if (!this.jobs.hasObligation(tx, recheck.key))
        this.#schedule(tx, earliest(tx.db));
    });
  }

  #schedule(tx: DatabaseTransaction, next: Intent | undefined) {
    if (next) this.jobs.replaceDeadline(tx, recheck, next.deadlineMs);
    else this.jobs.retireUnclaimed(tx, recheck.key);
  }

  begin(tx: DatabaseTransaction, request: CallRequest, admission: Admission) {
    const { target, binding, generation, basis } = admission;
    tx.db
      .insert(aiCallIntents)
      .values({
        callId: request.id,
        endpointId: target.endpoint.id,
        endpointVersion: target.endpoint.version,
        credentialVersion: target.credential?.version ?? null,
        binding,
        generation,
        revisionId: request.revisionId,
        task: request.task,
        operation: request.inference.kind,
        basisId: basis?.id ?? null,
        deadlineMs: this.now() + cancellationHorizonMs,
      })
      .run();
    if (!this.jobs.hasObligation(tx, recheck.key))
      this.#schedule(tx, earliest(tx.db));
    this.db.afterCommit(tx, () => this.#live.add(request.id));
  }

  block(db: ReadDatabase, binding: string) {
    for (const [callId, held] of this.#unconfirmed)
      if (held === binding) return waitForSettlement(callId);
    const rows = db
      .select({ callId: aiCallIntents.callId })
      .from(aiCallIntents)
      .where(eq(aiCallIntents.binding, binding))
      .limit(3)
      .all();
    const interrupted = rows.find(({ callId }) => !this.#live.has(callId));
    if (interrupted) return waitForSettlement(interrupted.callId);
  }

  basisOwner(db: ReadDatabase, basisId: string) {
    return db
      .select()
      .from(aiCallIntents)
      .where(eq(aiCallIntents.basisId, basisId))
      .orderBy(aiCallIntents.deadlineMs, aiCallIntents.callId)
      .limit(1)
      .get();
  }

  headroomOwners(
    db: ReadDatabase,
    binding: string,
    operation: Intent['operation'],
  ) {
    return db
      .select()
      .from(aiCallIntents)
      .where(
        and(
          eq(aiCallIntents.binding, binding),
          eq(aiCallIntents.operation, operation),
        ),
      )
      .orderBy(aiCallIntents.deadlineMs, aiCallIntents.callId)
      .limit(2)
      .all();
  }

  park(tx: DatabaseTransaction, owner: Intent) {
    if (!owner.headroomWait)
      tx.db
        .update(aiCallIntents)
        .set({ headroomWait: true })
        .where(eq(aiCallIntents.callId, owner.callId))
        .run();
    return waitForCall(owner.callId);
  }

  #finish(tx: DatabaseTransaction, row: Intent) {
    tx.db
      .delete(aiCallIntents)
      .where(eq(aiCallIntents.callId, row.callId))
      .run();
    if (row.headroomWait) this.jobs.retireWake(tx, waitForCall(row.callId));
    if (
      row.recheckAtMs !== null ||
      !this.#live.has(row.callId) ||
      this.#unconfirmed.has(row.callId)
    )
      this.jobs.retireWake(tx, waitForSettlement(row.callId));
    this.db.afterCommit(tx, () => {
      if (this.#unconfirmed.delete(row.callId))
        this.notify?.({ state: 'resolved', callId: row.callId });
      this.#live.delete(row.callId);
    });
  }

  async settle(
    callId: string,
    admission: Admission,
    signal: AbortSignal,
    write?: (tx: DatabaseTransaction) => void,
  ): Promise<boolean> {
    let retryMs = 100;
    let sinceMs: number | undefined;
    for (;;) {
      try {
        return this.db.transaction((tx) => {
          const row = intent(tx.db, callId);
          if (!row) return false;
          if (write) write(tx);
          else {
            markCallIndeterminate(tx.db, callId, this.now());
            this.runtime.interrupted(tx, row);
          }
          this.#finish(tx, row);
          this.#schedule(tx, earliest(tx.db));
          return true;
        });
      } catch {
        // Never retry inference after a settlement rollback. Keep the result
        // in the writer only until it settles or its durable deadline expires.
        this.#unconfirmed.set(callId, admission.binding);
        const now = this.now();
        sinceMs ??= now;
        this.notify?.({
          callId,
          state: 'unconfirmed',
          endpointId: admission.target.endpoint.id,
          endpointVersion: admission.target.endpoint.version,
          credentialVersion: admission.target.credential?.version ?? null,
          sinceMs,
          nextCheckAtMs: now + retryMs,
        });
        try {
          this.db.transaction((tx) => {
            const row = intent(tx.db, callId);
            if (!row) return;
            tx.db
              .update(aiCallIntents)
              .set({
                recheckAtMs: Math.min(this.now() + retryMs, row.deadlineMs),
              })
              .where(eq(aiCallIntents.callId, callId))
              .run();
          });
        } catch {
          // The deadline was committed before dispatch, independently of the
          // failed write. It owns recovery even if storage stays unavailable.
        }
        if (signal.aborted) return false;
        try {
          await delay(retryMs, undefined, { signal });
        } catch {
          return false;
        }
        retryMs = Math.min(1_000, retryMs * 2);
      }
    }
  }
}
