import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import type { ModelCandidate } from './ready-model-work.js';
import { attemptRows, jobRows, jobWakeRows } from './schema/jobs.js';
import { priorityClasses, type Tuning } from './tuning.js';
import {
  continuationPayload,
  isContinuation,
  noDomainGuards,
  retentionKey,
  retentionType,
} from './types.js';
import type {
  Disposition,
  Enqueue,
  JobContext,
  JobEvent,
  JobType,
  Publication,
} from './types.js';

export type Row = typeof jobRows.$inferSelect;
export type Claim = Row & {
  currentAttemptId: string;
  leaseExpiresAt: number;
  unblockSeq: number;
};
type Changes = Partial<
  Omit<typeof jobRows.$inferInsert, 'id' | 'key' | 'type' | 'createdAt'>
>;
type Recovery = (tx: DatabaseTransaction) => void;
const name = /^[a-z][a-z0-9._-]{0,63}$/;
const opaque = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,191}$/;
// A reconciliation cannot use the pending key if a fresh successor already has it.
const reconcileReady = '@reconcile-ready';
const cleared = {
  currentAttemptId: null,
  leaseExpiresAt: null,
  claimWakeSeq: null,
  blockedReason: null,
};
export const due = (row: Pick<Row, 'runAfter' | 'notBefore'>): number =>
  Math.max(row.runAfter, row.notBefore);
export const modelInputKey = (key: string) =>
  createHash('sha256').update(key).digest('base64url');
export const modelInputWait = (id: string) => 'ai-failed-input:' + id;

export class Queue {
  readonly #types = new Map<string, JobType>();
  readonly #recovery: Recovery[] = [];
  #sealed = false;
  #hasArbitraryKeys = false;
  modelRetired?: (tx: DatabaseTransaction, row: Row) => void;

  constructor(
    readonly database: ApplicationDatabase,
    readonly tuning: Readonly<Tuning>,
    readonly now: () => number,
    readonly wake: () => void,
    readonly log: (event: JobEvent) => void,
    private readonly random: () => number,
    private readonly internalTypes: ReadonlySet<string>,
  ) {}

  define<P>(definition: JobType<P>): void {
    const {
      type,
      payload,
      handler,
      retry,
      debounceMs,
      maxWaitMs,
      priorityClass,
      onLeaseExpired,
      reconcile,
      keyFor,
    } = definition;
    if (
      this.#sealed ||
      !name.test(type) ||
      this.#types.has(type) ||
      !(payload instanceof z.ZodType) ||
      typeof handler !== 'function' ||
      (keyFor !== undefined && typeof keyFor !== 'function') ||
      (type.startsWith('property.') && !keyFor) ||
      !priorityClasses.includes(priorityClass) ||
      !['reclaim', 'reconcile-only', 'dead'].includes(onLeaseExpired) ||
      (reconcile !== undefined && typeof reconcile !== 'function') ||
      (onLeaseExpired === 'reconcile-only' && !reconcile) ||
      !Number.isSafeInteger(debounceMs) ||
      debounceMs < 0 ||
      !Number.isSafeInteger(maxWaitMs) ||
      maxWaitMs < 0 ||
      (retry.kind !== 'never' &&
        !(
          retry.kind === 'safe' &&
          Number.isSafeInteger(retry.maxAttempts) &&
          retry.maxAttempts >= 1 &&
          Number.isSafeInteger(retry.baseDelayMs) &&
          retry.baseDelayMs >= 0
        ))
    )
      throw new TypeError('Invalid or duplicate job type');
    if (keyFor) assertSynchronousCallback(keyFor);
    if (definition.onBlocked) assertSynchronousCallback(definition.onBlocked);
    if (definition.onDead) assertSynchronousCallback(definition.onDead);
    if (keyFor && !type.startsWith('property.')) this.#hasArbitraryKeys = true;
    // This is the only erased handler boundary. Calls below always parse with its own schema.
    this.#types.set(
      type,
      Object.freeze({
        ...definition,
        retry: Object.freeze({ ...retry }),
      }) as JobType,
    );
  }

  type(name: string): JobType {
    const type = this.#types.get(name);
    if (!type) throw new Error('Unknown job type');
    return type;
  }

  registeredTypes(): Iterable<string> {
    return this.#types.keys();
  }

  #parse(type: JobType, input: unknown): unknown {
    z.json().parse(input);
    const value = type.payload.parse(input);
    z.json().parse(value);
    return value;
  }

  #validateKey(definition: JobType, key: string, parsed: unknown): void {
    if (typeof key !== 'string' || !opaque.test(key))
      throw new TypeError('Invalid job key');
    const reserved = key.startsWith('property:');
    const parts = reserved
      ? /^property:([a-z][a-z0-9_-]*):[A-Za-z0-9][A-Za-z0-9._-]{0,127}:([a-z][a-z0-9_-]*)$/.exec(
          key,
        )
      : null;
    const expected = definition.keyFor?.(parsed);
    assertSynchronousResult(expected);
    if (
      reserved !== definition.type.startsWith('property.') ||
      (reserved &&
        (!parts ||
          definition.type !== 'property.' + parts[1] + '.' + parts[2])) ||
      (definition.keyFor
        ? expected !== key
        : !key.startsWith(definition.type + ':') ||
          key.length === definition.type.length + 1)
    )
      throw new TypeError('Invalid job key');
  }

  payload(row: Row): unknown {
    const definition = this.type(row.type);
    const parsed = this.#parse(definition, JSON.parse(row.payload));
    this.#validateKey(definition, row.key, parsed);
    return parsed;
  }

  historicalType(row: Pick<Row, 'type' | 'key' | 'payload'>) {
    const definition = this.#types.get(row.type);
    if (!definition) return 'unknown-type';
    try {
      this.#validateKey(
        definition,
        row.key,
        this.#parse(definition, JSON.parse(row.payload)),
      );
      return 'known';
    } catch {
      return 'invalid-payload';
    }
  }

  registerRecovery(fn: Recovery): void {
    if (this.#sealed) throw new Error('Recovery registration is closed');
    assertSynchronousCallback(fn);
    this.#recovery.push(fn);
  }

  get(tx: DatabaseTransaction, id: number): Row | undefined {
    return this.readJob(this.database.requireTransaction(tx), id);
  }

  readJob(db: ReadDatabase, id: number): Row | undefined {
    return db.select().from(jobRows).where(eq(jobRows.id, id)).get();
  }

  pending(tx: DatabaseTransaction, key: string): Row | undefined {
    return this.database
      .requireTransaction(tx)
      .select()
      .from(jobRows)
      .where(and(eq(jobRows.key, key), eq(jobRows.state, 'pending')))
      .get();
  }

  #waitingHandler(tx: DatabaseTransaction, key: string): Row | undefined {
    return tx.db
      .select()
      .from(jobRows)
      .where(
        and(
          eq(jobRows.key, key),
          sql`${jobRows.executionMode} = 'handler' AND ${jobRows.state} IN ('pending', 'blocked')`,
        ),
      )
      .get();
  }

  #update(
    tx: DatabaseTransaction,
    id: number,
    values: Changes,
    now: number,
  ): void {
    tx.db
      .update(jobRows)
      .set({ ...values, updatedAt: now })
      .where(eq(jobRows.id, id))
      .run();
  }

  #signal(
    tx: DatabaseTransaction,
    event: JobEvent['event'],
    row: Row,
    outcome: string,
    reason?: string,
  ): void {
    const { id: jobId, type, key, currentAttemptId } = row;
    const identifiers =
      event === 'quarantine'
        ? {}
        : { type, ...(opaque.test(key) ? { key } : {}) };
    this.database.afterCommit(tx, () =>
      this.log({
        event,
        jobId,
        ...identifiers,
        ...(event !== 'quarantine' && currentAttemptId
          ? { attemptId: currentAttemptId }
          : {}),
        outcome,
        ...(reason ? { reason } : {}),
      }),
    );
  }

  #sequence(tx: DatabaseTransaction): number {
    const seq = tx.db.get<{
      seq: number;
    }>(sql`UPDATE meta SET job_trigger_seq = job_trigger_seq + 1
      WHERE id = 1 RETURNING job_trigger_seq AS seq`)!.seq;
    if (!Number.isSafeInteger(seq))
      throw new RangeError('Job trigger sequence overflow');
    return seq;
  }

  #unblockSequence(tx: DatabaseTransaction): number {
    return tx.db.get<{ seq: number }>(
      sql`SELECT job_unblock_seq AS seq FROM meta WHERE id = 1`,
    )!.seq;
  }

  enqueue(
    tx: DatabaseTransaction,
    input: Enqueue,
    now = this.now(),
    scheduledAt?: number,
  ): number {
    this.database.requireTransaction(tx);
    const { type, key } = input;
    const definition = this.type(type);
    const priority = input.priority ?? this.tuning.minBasePriority;
    if (
      !Number.isSafeInteger(priority) ||
      priority < this.tuning.minBasePriority ||
      priority > this.tuning.maxBasePriority
    )
      throw new TypeError('Invalid job key or priority');
    // Persist the JSON representation of the input. Schemas may provide defaults/transforms;
    // parse again on each attempt, keeping the same original payload for stale regeneration.
    const payload = JSON.stringify(z.json().parse(input.payload));
    this.#validateKey(
      definition,
      key,
      this.#parse(definition, JSON.parse(payload)),
    );
    let existing = this.#waitingHandler(tx, key);
    if (input.wakeOnInputChange) {
      const current =
        existing ??
        tx.db
          .select()
          .from(jobRows)
          .where(and(eq(jobRows.key, key), sql`${jobRows.state} = 'running'`))
          .get();
      if (current?.type === type && current.payload !== payload) {
        this.wakeChangedModelInput(tx, key);
        existing = this.#waitingHandler(tx, key);
      }
    }
    if (
      (existing && existing.type !== type) ||
      // Only arbitrary policies can collide with another running or blocked type.
      (this.#hasArbitraryKeys &&
        !key.startsWith('property:') &&
        tx.db
          .select({ id: jobRows.id })
          .from(jobRows)
          .where(
            and(
              eq(jobRows.key, key),
              sql`${jobRows.type} <> ${type}`,
              or(eq(jobRows.state, 'running'), eq(jobRows.state, 'blocked')),
            ),
          )
          .get())
    )
      throw new TypeError('Job key belongs to another type');
    if (
      existing?.payload === payload &&
      (existing.state === 'blocked' ||
        (scheduledAt === existing.runAfter && scheduledAt !== undefined))
    ) {
      if (priority > existing.basePriority)
        this.#update(tx, existing.id, { basePriority: priority }, now);
      return existing.id;
    }
    const timing = definition.timing?.(tx.db) ?? definition;
    if (
      ![timing.debounceMs, timing.maxWaitMs].every(
        (ms) => Number.isSafeInteger(ms) && ms >= 0,
      )
    )
      throw new TypeError('Invalid dynamic job timing');
    const lastTriggerSeq = this.#sequence(tx);
    const maxWaitUntil =
      existing?.maxWaitUntil ?? scheduledAt ?? now + timing.maxWaitMs;
    const runAfter =
      scheduledAt ?? Math.min(now + timing.debounceMs, maxWaitUntil);
    if (![now, maxWaitUntil, runAfter].every(Number.isSafeInteger))
      throw new RangeError('Invalid job time');
    if (existing?.state !== 'blocked') this.database.afterCommit(tx, this.wake);
    if (existing) {
      this.#update(
        tx,
        existing.id,
        {
          payload,
          basePriority: Math.max(priority, existing.basePriority),
          lastTriggerSeq,
          runAfter,
          attempts: 0,
        },
        now,
      );
      return existing.id;
    }
    return tx.db
      .insert(jobRows)
      .values({
        type,
        key,
        payload,
        lastTriggerSeq,
        runAfter,
        firstTriggeredAt: now,
        maxWaitUntil,
        notBefore: 0,
        priorityClass: definition.priorityClass,
        basePriority: priority,
        state: 'pending',
        executionMode: 'handler',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: jobRows.id })
      .get().id;
  }

  /** Observe an obligation without resetting its debounce or blocked state. */
  hasObligation(
    tx: DatabaseTransaction,
    key: string,
    includeRunning = true,
    payloadMatches?: (payload: unknown) => boolean,
  ): boolean {
    this.database.requireTransaction(tx);
    const matching = and(
      eq(jobRows.key, key),
      or(
        eq(jobRows.state, 'pending'),
        eq(jobRows.state, 'blocked'),
        includeRunning ? eq(jobRows.state, 'running') : undefined,
      ),
    );
    if (!payloadMatches)
      return !!tx.db
        .select({ id: jobRows.id })
        .from(jobRows)
        .where(matching)
        .get();
    assertSynchronousCallback(payloadMatches);
    return tx.db
      .select({ payload: jobRows.payload })
      .from(jobRows)
      .where(matching)
      .all()
      .some(({ payload }) => payloadMatches(JSON.parse(payload)));
  }

  /** Retire unclaimed replaceable handler work. A live handler remains lease-fenced. */
  retireUnclaimed(
    tx: DatabaseTransaction,
    key: string,
    blockedOnly = false,
  ): void {
    this.database.requireTransaction(tx);
    const rows = tx.db
      .select()
      .from(jobRows)
      .where(
        and(
          eq(jobRows.key, key),
          eq(jobRows.executionMode, 'handler'),
          blockedOnly
            ? eq(jobRows.state, 'blocked')
            : or(eq(jobRows.state, 'pending'), eq(jobRows.state, 'blocked')),
        ),
      )
      .all();
    const now = this.now();
    for (const row of rows) this.#terminal(tx, row, now, 'done', 'retired');
    if (rows.length) this.database.afterCommit(tx, this.wake);
  }

  /** Fence one replaceable handler obligation, even if it owns a live lease. */
  wasLeaseExhausted(db: ReadDatabase, id: number, trigger: number): boolean {
    return !!db.get(sql`
      SELECT 1 FROM jobs WHERE id = ${id} AND last_trigger_seq = ${trigger}
        AND state = 'dead' AND last_error = 'lease-expired'
    `);
  }

  retireHandler(
    tx: DatabaseTransaction,
    owner: string | { type: string },
    id: number,
  ): void {
    this.database.requireTransaction(tx);
    const row = tx.db
      .select()
      .from(jobRows)
      .where(
        and(
          eq(jobRows.id, id),
          typeof owner === 'string'
            ? eq(jobRows.key, owner)
            : eq(jobRows.type, owner.type),
          eq(jobRows.executionMode, 'handler'),
          or(
            eq(jobRows.state, 'pending'),
            eq(jobRows.state, 'blocked'),
            eq(jobRows.state, 'running'),
          ),
        ),
      )
      .get();
    if (!row) return;
    if (this.type(row.type).onLeaseExpired !== 'reclaim')
      throw new TypeError('Only reclaimable handler work can be retired by ID');
    this.#terminal(tx, row, this.now(), 'done', 'retired');
    this.database.afterCommit(tx, this.wake);
  }

  ensureDue(
    tx: DatabaseTransaction,
    input: Enqueue,
    exceptRunningId?: number,
  ): void {
    const db = this.database.requireTransaction(tx);
    const now = this.now();
    const pending = this.pending(tx, input.key);
    if (pending) {
      if (pending.type !== input.type)
        throw new TypeError('Job key belongs to another type');
      if (pending.runAfter > now && pending.runAfter > pending.notBefore) {
        this.#update(tx, pending.id, { runAfter: now }, now);
        this.database.afterCommit(tx, this.wake);
      }
      return;
    }
    if (
      db
        .select({ id: jobRows.id })
        .from(jobRows)
        .where(
          and(
            eq(jobRows.key, input.key),
            or(
              and(
                eq(jobRows.state, 'running'),
                exceptRunningId === undefined
                  ? undefined
                  : sql`${jobRows.id} <> ${exceptRunningId}`,
              ),
              eq(jobRows.state, 'blocked'),
            ),
          ),
        )
        .get()
    )
      return;
    this.enqueue(tx, input, now, now);
  }

  /** The reserved retention job has an idempotent startup seed. */
  maintenance(tx: DatabaseTransaction, at: number, seed: boolean): void {
    const db = this.database.requireTransaction(tx);
    if (
      seed &&
      db
        .select({ id: jobRows.id })
        .from(jobRows)
        .where(
          and(
            eq(jobRows.key, retentionKey),
            or(
              eq(jobRows.state, 'blocked'),
              eq(jobRows.state, 'running'),
              eq(jobRows.state, 'pending'),
            ),
          ),
        )
        .get()
    )
      return;
    this.enqueue(
      tx,
      { type: retentionType, key: retentionKey, payload: {} },
      this.now(),
      at,
    );
  }

  status(db: ReadDatabase, id: number): Row['state'] | undefined {
    return db
      .select({ state: jobRows.state })
      .from(jobRows)
      .where(eq(jobRows.id, id))
      .get()?.state;
  }

  unblock(
    tx: DatabaseTransaction,
    reason: string,
    delayMs = 0,
    retired = false,
    reselect = false,
  ): void {
    this.database.requireTransaction(tx);
    if (!opaque.test(reason)) throw new TypeError('Invalid block reason');
    if (
      tx.db
        .select({ retired: jobWakeRows.retired })
        .from(jobWakeRows)
        .where(eq(jobWakeRows.reason, reason))
        .get()?.retired
    )
      return;
    const now = this.now();
    const readyAt = now + delayMs;
    if (
      !Number.isSafeInteger(readyAt) ||
      !Number.isSafeInteger(delayMs) ||
      delayMs < 0
    )
      throw new TypeError('Invalid unblock delay');
    const previous = this.#unblockSequence(tx);
    if (!Number.isSafeInteger(previous + 1))
      throw new RangeError('Unblock sequence overflow');
    tx.db.run(
      sql`UPDATE meta SET job_unblock_seq = job_unblock_seq + 1 WHERE id = 1`,
    );
    tx.db
      .insert(jobWakeRows)
      .values({ reason, seq: previous + 1, readyAt, retired })
      .onConflictDoUpdate({
        target: jobWakeRows.reason,
        set: { seq: previous + 1, readyAt, retired },
      })
      .run();
    const rows = tx.db
      .select()
      .from(jobRows)
      .where(
        and(
          sql`${jobRows.state} = 'blocked'`,
          eq(jobRows.blockedReason, reason),
        ),
      )
      .orderBy(jobRows.id)
      .all();
    for (const row of rows) {
      if (reselect) {
        row.lastTriggerSeq = this.#sequence(tx);
        this.#update(tx, row.id, { lastTriggerSeq: row.lastTriggerSeq }, now);
      }
      this.#requeue(
        tx,
        row,
        now,
        Math.max(readyAt, row.runAfter),
        delayMs ? readyAt : 0,
        row.attempts,
        row.lastError,
      );
    }
  }

  pruneRetiredWakes(tx: DatabaseTransaction, limit: number): boolean {
    this.database.requireTransaction(tx);
    // A running lease created before this migration has no persisted
    // watermark. Treat it as zero until recovery fences that claim.
    const minimum = tx.db
      .select({ seq: jobRows.claimWakeSeq })
      .from(jobRows)
      .where(sql`${jobRows.state} = 'running'`)
      .orderBy(jobRows.claimWakeSeq)
      .limit(1)
      .get();
    const watermark = minimum ? (minimum.seq ?? 0) : this.#unblockSequence(tx);
    const keys = tx.db
      .select({ reason: jobWakeRows.reason })
      .from(jobWakeRows)
      .where(
        sql`${jobWakeRows.retired} = 1 AND ${jobWakeRows.seq} <= ${watermark}
        AND NOT EXISTS (SELECT 1 FROM ${jobRows}
          WHERE ${jobRows.state} = 'blocked'
          AND ${jobRows.blockedReason} = ${jobWakeRows.reason})`,
      )
      .orderBy(jobWakeRows.seq)
      .limit(limit);
    return (
      tx.db
        .delete(jobWakeRows)
        .where(sql`${jobWakeRows.reason} IN (${keys})`)
        .run().changes === limit
    );
  }

  /** The work under this key asked its question and may not ask it again. */
  waitsOnModelInput(tx: DatabaseTransaction, key: string) {
    return (
      this.#waitingHandler(tx, key)?.blockedReason ===
      modelInputWait(modelInputKey(key))
    );
  }
  wakeChangedModelInput(
    tx: DatabaseTransaction,
    key: string,
    canonicalKey = key,
  ) {
    const reason = modelInputWait(modelInputKey(canonicalKey));
    const waiting = this.#waitingHandler(tx, key);
    const running = tx.db
      .select({ id: jobRows.id })
      .from(jobRows)
      .where(and(eq(jobRows.key, key), sql`${jobRows.state} = 'running'`))
      .get();
    if (waiting?.blockedReason === reason || running)
      this.unblock(tx, reason, 0, false, true);
  }

  recover(): void {
    this.#sealed = true;
    const now = this.now();
    this.database.transaction((tx) => {
      const rows = tx.db
        .select()
        .from(jobRows)
        .where(
          or(
            eq(jobRows.state, 'pending'),
            eq(jobRows.state, 'running'),
            eq(jobRows.state, 'blocked'),
          ),
        )
        .all();
      for (const row of rows) {
        const type = this.#types.get(row.type);
        let code = type ? undefined : 'unknown-job-type';
        if (type) {
          try {
            this.payload(row);
            if (row.executionMode === 'reconcile' && !type.reconcile)
              code = 'invalid-job-payload';
          } catch {
            code = 'invalid-job-payload';
          }
        }
        if (code) {
          tx.db
            .update(attemptRows)
            .set({ finished: now, outcome: 'quarantined', error: code })
            .where(
              and(eq(attemptRows.jobId, row.id), isNull(attemptRows.finished)),
            )
            .run();
          this.#update(
            tx,
            row.id,
            { ...cleared, state: 'dead', lastError: code },
            now,
          );
          this.#signal(tx, 'quarantine', row, code);
        }
      }
      const running = tx.db
        .select()
        .from(jobRows)
        .where(eq(jobRows.state, 'running'))
        .all();
      for (const row of running) {
        const waiting = this.#waitingHandler(tx, row.key);
        const type = this.type(row.type);
        // A pre-0029 queue could claim a newer handler beside an older
        // parked one. Recover the newer execution (and its pin) in place.
        if (
          row.executionMode === 'handler' &&
          type.onLeaseExpired === 'reclaim' &&
          type.retry.kind === 'safe' &&
          row.attempts < type.retry.maxAttempts &&
          waiting?.type === row.type &&
          waiting.state === 'blocked' &&
          waiting.lastTriggerSeq < row.lastTriggerSeq
        ) {
          this.#terminal(tx, waiting, now, 'done', 'coalesced');
          this.#expire(
            tx,
            {
              ...row,
              basePriority: Math.max(row.basePriority, waiting.basePriority),
              notBefore: Math.max(row.notBefore, waiting.notBefore),
            },
            now,
          );
          continue;
        }
        this.#expire(tx, row, now);
      }
    });
    for (const recovery of this.#recovery)
      this.database.transaction((tx) => recovery(tx));
  }

  /** Running claims and unresolved reconciliations fence fresh same-key handlers. */
  candidates(snapshot?: ReadDatabase): Row[] {
    const read = (db: ReadDatabase) => {
      const running = new Set(
        db
          .select({ key: jobRows.key })
          .from(jobRows)
          .where(sql`${jobRows.state} = 'running'`)
          .all()
          .map(({ key }) => key),
      );
      const reconciliations = db
        .select()
        .from(jobRows)
        .where(
          and(
            sql`${jobRows.state} = 'blocked'`,
            eq(jobRows.executionMode, 'reconcile'),
          ),
        )
        .all();
      const keys = new Set(reconciliations.map(({ key }) => key));
      const pending = db
        .select()
        .from(jobRows)
        .where(sql`${jobRows.state} = 'pending'`)
        .orderBy(sql`max(run_after, not_before)`)
        .all();
      return [
        ...pending.filter(({ key }) => !running.has(key) && !keys.has(key)),
        ...reconciliations.filter(
          ({ key, blockedReason }) =>
            !running.has(key) && blockedReason === reconcileReady,
        ),
      ];
    };
    return snapshot ? read(snapshot) : this.database.read(read);
  }

  /** The permit needs only model order inputs, not full runnable job rows. */
  sendCandidates(
    db: ReadDatabase,
    now: number,
    debounceTypes: readonly string[],
  ) {
    return db.all<ModelCandidate>(sql`
      SELECT j.id, j.type, j.key, j.payload, j.state, j.run_after AS runAfter,
        j.not_before AS notBefore, j.last_trigger_seq AS lastTriggerSeq
      FROM jobs j
      WHERE (
        (j.state = 'pending'
          AND (max(j.run_after, j.not_before) <= ${now}
            OR j.type IN (SELECT value FROM json_each(${JSON.stringify(debounceTypes)})))
          AND NOT EXISTS (SELECT 1 FROM jobs b WHERE b.key = j.key
            AND b.state = 'blocked' AND b.execution_mode = 'reconcile'))
        OR (j.state = 'blocked' AND j.execution_mode = 'reconcile'
          AND j.blocked_reason = ${reconcileReady} AND max(j.run_after, j.not_before) <= ${now})
      ) AND NOT EXISTS (SELECT 1 FROM jobs r WHERE r.key = j.key AND r.state = 'running')
    `);
  }

  claim(id: number, now: number): Claim {
    return this.database.transaction((tx) => {
      const row = this.get(tx, id)!;
      const currentAttemptId = randomUUID();
      const leaseExpiresAt = now + this.tuning.leaseMs;
      const attempts = row.attempts + (row.executionMode === 'handler' ? 1 : 0);
      const unblockSeq = this.#unblockSequence(tx);
      const values = {
        ...cleared,
        state: 'running' as const,
        currentAttemptId,
        leaseExpiresAt,
        claimWakeSeq: unblockSeq,
        attempts,
      };
      const claim = {
        ...row,
        ...values,
        unblockSeq,
      };
      this.#update(tx, id, values, now);
      tx.db
        .insert(attemptRows)
        .values({ id: currentAttemptId, jobId: id, started: now })
        .run();
      this.#signal(tx, 'claim', claim, row.executionMode);
      return claim;
    });
  }

  #owns(tx: DatabaseTransaction, claim: Claim, now: number): Row | undefined {
    const row = this.get(tx, claim.id);
    return row?.currentAttemptId === claim.currentAttemptId &&
      row.leaseExpiresAt! > now
      ? row
      : undefined;
  }

  renew(claim: Claim, now: number): number | undefined {
    return this.database.transaction((tx) => {
      if (!this.#owns(tx, claim, now)) return;
      const leaseExpiresAt = now + this.tuning.leaseMs;
      this.#update(tx, claim.id, { leaseExpiresAt }, now);
      return leaseExpiresAt;
    });
  }

  expire(claim: Claim, now: number, forced = false): void {
    this.database.transaction((tx) => {
      const row = this.get(tx, claim.id);
      if (
        row?.currentAttemptId === claim.currentAttemptId &&
        (forced || row.leaseExpiresAt! <= now)
      )
        this.#expire(tx, row, now);
    });
  }

  #expire(tx: DatabaseTransaction, row: Row, now: number): void {
    const type = this.type(row.type);
    const error = 'lease-expired';
    this.#signal(tx, 'lease-recovery', row, error);
    if (
      row.executionMode === 'reconcile' ||
      type.onLeaseExpired === 'reconcile-only'
    ) {
      this.#finish(tx, row, now, 'lease-expired-reconcile', error);
      this.#update(
        tx,
        row.id,
        {
          ...cleared,
          state: 'blocked',
          executionMode: 'reconcile',
          blockedReason: reconcileReady,
          runAfter: now,
          notBefore: 0,
          lastError: error,
        },
        now,
      );
      this.database.afterCommit(tx, this.wake);
    } else {
      this.#failure(tx, row, now, error, type.onLeaseExpired === 'reclaim');
    }
  }

  #finish(
    tx: DatabaseTransaction,
    row: Row,
    now: number,
    outcome: string,
    error: string | null = null,
  ): void {
    tx.db
      .update(attemptRows)
      .set({ finished: now, outcome, error })
      .where(eq(attemptRows.id, row.currentAttemptId!))
      .run();
  }

  #terminal(
    tx: DatabaseTransaction,
    row: Row,
    now: number,
    state: 'done' | 'dead',
    outcome: string,
    error: string | null = null,
  ): void {
    this.#finish(tx, row, now, outcome, error);
    this.#update(tx, row.id, { ...cleared, state, lastError: error }, now);
    this.modelRetired?.(tx, row);
  }

  #requeue(
    tx: DatabaseTransaction,
    row: Row,
    now: number,
    runAfter: number,
    hold: number,
    attempts: number,
    error: string | null,
    retry = false,
  ): void {
    const floor = Math.max(row.notBefore, hold);
    const waiting = this.#waitingHandler(tx, row.key);
    const successor = waiting?.id !== row.id ? waiting : undefined;
    if (row.executionMode === 'reconcile') {
      this.#update(
        tx,
        row.id,
        {
          ...cleared,
          state: 'blocked',
          blockedReason: reconcileReady,
          runAfter,
          notBefore: floor,
          attempts,
          lastError: error,
        },
        now,
      );
    } else if (successor && successor.type !== row.type) {
      // A corrupted persisted key must never replace a different type's obligation.
      this.#update(
        tx,
        row.id,
        { ...cleared, state: 'dead', lastError: 'job-key-conflict' },
        now,
      );
      this.#signal(tx, 'quarantine', row, 'job-key-conflict');
    } else if (successor) {
      const newer = successor.lastTriggerSeq >= row.lastTriggerSeq;
      this.#update(
        tx,
        successor.id,
        {
          payload: newer ? successor.payload : row.payload,
          lastTriggerSeq: Math.max(
            successor.lastTriggerSeq,
            row.lastTriggerSeq,
          ),
          basePriority: Math.max(successor.basePriority, row.basePriority),
          attempts: newer ? successor.attempts : attempts,
          notBefore: Math.max(
            successor.notBefore,
            retry && newer ? row.notBefore : floor,
          ),
        },
        now,
      );
      this.#update(
        tx,
        row.id,
        { ...cleared, state: 'done', attempts, lastError: 'coalesced' },
        now,
      );
    } else {
      this.#update(
        tx,
        row.id,
        {
          ...cleared,
          state: 'pending',
          basePriority: row.basePriority,
          runAfter,
          notBefore: floor,
          attempts,
          lastError: error,
        },
        now,
      );
    }
    this.database.afterCommit(tx, this.wake);
  }

  #failure(
    tx: DatabaseTransaction,
    row: Row,
    now: number,
    error: string,
    mayRetry = true,
  ): void {
    const retry = this.type(row.type).retry;
    if (
      mayRetry &&
      row.executionMode === 'handler' &&
      retry.kind === 'safe' &&
      row.attempts < retry.maxAttempts
    ) {
      const base =
        retry.baseDelayMs === 0
          ? 0
          : Math.min(
              this.tuning.maxRetryDelayMs,
              retry.baseDelayMs * 2 ** (row.attempts - 1),
            );
      const hold =
        now +
        Math.min(
          this.tuning.maxRetryDelayMs,
          Math.floor(
            base * (1 + Math.min(1, Math.max(0, this.random())) * 0.25),
          ),
        );
      this.#finish(
        tx,
        row,
        now,
        error === 'lease-expired' ? 'lease-expired-retry' : 'retry',
        error,
      );
      this.#requeue(
        tx,
        row,
        now,
        row.runAfter,
        hold,
        row.attempts,
        error,
        true,
      );
      this.#signal(tx, 'retry', row, error);
    } else {
      this.#terminal(
        tx,
        row,
        now,
        'dead',
        error === 'lease-expired' ? 'lease-expired-dead' : 'dead',
        error,
      );
      const notify = this.type(row.type).onDead;
      if (notify)
        assertSynchronousResult(
          notify(tx, this.payload(row), {
            id: row.id,
            lastTriggerSeq: row.lastTriggerSeq,
          }),
        );
      this.#signal(tx, 'dead', row, error);
    }
  }

  finalize(claim: Claim, result: void | Disposition, failed: boolean): void {
    const now = this.now();
    this.database.transaction((tx) => {
      const row = this.#owns(tx, claim, now);
      if (!row) return;
      const budget = row.attempts - (row.executionMode === 'handler' ? 1 : 0);
      if (!failed && result?.kind === 'blocked' && opaque.test(result.reason)) {
        const wake = tx.db
          .select()
          .from(jobWakeRows)
          .where(eq(jobWakeRows.reason, result.reason))
          .get();
        if (wake && wake.seq > claim.unblockSeq) {
          this.#finish(tx, row, now, 'block-recheck');
          this.#requeue(tx, row, now, wake.readyAt, wake.readyAt, budget, null);
          this.#signal(tx, 'block', row, 'recheck', result.reason);
          return;
        }
        this.#finish(tx, row, now, 'blocked');
        const successor =
          row.executionMode === 'handler' && this.pending(tx, row.key);
        const parked = {
          ...cleared,
          state: 'blocked' as const,
          blockedReason: result.reason,
          lastError: null,
        };
        if (successor && successor.type === row.type) {
          // Owners may reference the newer row by ID. Keep its input and ID,
          // but don't give it a turn until the dependency actually changes.
          this.#update(
            tx,
            successor.id,
            {
              ...parked,
              basePriority: Math.max(successor.basePriority, row.basePriority),
              notBefore: Math.max(successor.notBefore, row.notBefore),
            },
            now,
          );
          this.#update(
            tx,
            row.id,
            {
              ...cleared,
              state: 'done',
              attempts: budget,
              lastError: 'coalesced',
            },
            now,
          );
        } else if (successor) {
          this.#update(
            tx,
            row.id,
            {
              ...cleared,
              state: 'dead',
              attempts: budget,
              lastError: 'job-key-conflict',
            },
            now,
          );
          this.#signal(tx, 'quarantine', row, 'job-key-conflict');
        } else {
          this.#update(tx, row.id, { ...parked, attempts: budget }, now);
        }
        const notify = this.type(row.type).onBlocked;
        if (notify)
          assertSynchronousResult(
            notify(
              tx,
              this.payload(
                successor && successor.type === row.type ? successor : row,
              ),
              result.reason,
            ),
          );
        this.modelRetired?.(tx, row);
        this.#signal(tx, 'block', row, 'parked', result.reason);
      } else if (
        !failed &&
        result?.kind === 'deferred' &&
        Number.isSafeInteger(result.until) &&
        result.until > now
      ) {
        this.#finish(tx, row, now, 'deferred');
        this.#requeue(tx, row, now, result.until, result.until, budget, null);
        this.#signal(tx, 'defer', row, 'deferred');
      } else {
        this.#failure(
          tx,
          row,
          now,
          failed ? 'handler-failed' : 'missing-or-invalid-disposition',
        );
      }
    });
  }

  publish(
    claim: Claim,
    guards: Parameters<JobContext['commitIfCurrent']>[0],
    write: Parameters<JobContext['commitIfCurrent']>[1],
    dependency?: (db: ReadDatabase) => string | undefined,
  ): Publication {
    let blocked: string | undefined;
    const publish = () =>
      this.database.transaction((tx): Publication => {
        const row = this.#owns(tx, claim, this.now());
        if (!row) return 'rejected-lease';
        let stale = false;
        if (guards === noDomainGuards) {
          if (!this.internalTypes.has(row.type))
            throw new Error('Domain guards required');
        } else {
          const checked = this.database.read((db): Publication => {
            function check(guard: (db: ReadDatabase) => boolean): boolean {
              assertSynchronousCallback(guard);
              const value = guard.call(guards, db);
              assertSynchronousResult(value);
              if (typeof value !== 'boolean')
                throw new TypeError('Expected a boolean guard');
              return value;
            }
            if (!check(guards.accessIntact)) return 'rejected-access';
            if (!check(guards.notSuperseded)) return 'rejected-superseded';
            return check(guards.inputsUnchanged)
              ? 'committed-current'
              : 'committed-stale';
          });
          if (
            checked === 'rejected-access' ||
            checked === 'rejected-superseded'
          ) {
            const now = this.now();
            if (!this.#owns(tx, claim, now)) return 'rejected-lease';
            this.#terminal(tx, row, now, 'done', checked);
            // Reconciliation sees the finished attempt, but cannot be left
            // behind by a second permit acquisition or a crash between saves.
            const reconcile = guards.onRejected;
            if (reconcile) {
              assertSynchronousCallback(reconcile);
              assertSynchronousResult(reconcile.call(guards, tx, checked));
              if (this.now() >= claim.leaseExpiresAt)
                throw expiredDuringPublication;
            }
            this.#signal(tx, 'commit', row, checked);
            return checked;
          }
          stale = checked === 'committed-stale';
        }

        if (!this.#owns(tx, claim, this.now())) return 'rejected-lease';
        blocked = dependency && this.database.read(dependency);
        if (blocked) return 'blocked';
        assertSynchronousCallback(write);
        const result = write(tx, { stale });
        assertSynchronousResult(result);
        if (result !== undefined && !isContinuation(result))
          throw new TypeError('Invalid continuation');
        blocked = dependency && this.database.read(dependency);
        if (blocked) throw dependencyExpiredDuringPublication;
        const now = this.now();
        // Synchronous work must not cross the expiry deadline either.
        if (!this.#owns(tx, claim, now)) throw expiredDuringPublication;
        if (stale || isContinuation(result)) {
          const payload: unknown = stale
            ? JSON.parse(row.payload)
            : isContinuation(result)
              ? continuationPayload(result)
              : undefined;
          if (!stale) {
            const definition = this.type(row.type);
            this.#validateKey(
              definition,
              row.key,
              this.#parse(definition, payload),
            );
          }
          const successor = this.pending(tx, row.key);
          if (successor && successor.type !== row.type)
            throw new TypeError('Job key belongs to another type');
          if (!successor)
            this.enqueue(
              tx,
              {
                type: row.type,
                key: row.key,
                payload,
                priority: row.basePriority,
              },
              now,
            );
        }
        if (!this.#owns(tx, claim, this.now())) throw expiredDuringPublication;
        const outcome = stale ? 'committed-stale' : 'committed-current';
        this.#terminal(tx, row, now, 'done', outcome);
        this.#signal(tx, 'commit', row, outcome);
        return outcome;
      });
    let outcome: Publication;
    try {
      outcome = publish();
    } catch (error) {
      if (error === dependencyExpiredDuringPublication) outcome = 'blocked';
      else if (error === expiredDuringPublication) outcome = 'rejected-lease';
      else throw error;
    }
    if (outcome === 'blocked')
      this.finalize(claim, { kind: 'blocked', reason: blocked! }, false);
    if (outcome === 'rejected-lease')
      this.log({
        event: 'commit',
        jobId: claim.id,
        type: claim.type,
        key: claim.key,
        attemptId: claim.currentAttemptId,
        outcome,
      });
    return outcome;
  }
}
const dependencyExpiredDuringPublication = Symbol(
  'Publication dependency changed',
);
const expiredDuringPublication = new Error('Lease expired during publication');
