import {
  beginSession,
  connectionById,
  observeSession,
  recoverSession,
  sessionGate,
  settleSession,
  type Connection,
  type SessionCall,
  type SessionObservation,
  type SessionOutcome,
} from '@accomplice/ai';
import type { Jobs } from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  connectionWait,
  type Admission,
  type ConnectionHealth,
  type Settled,
} from './ai-connection-health.js';
import type { AiCheckRetries, RetryReason } from './ai-check-retry.js';
import type { CallRequest } from './ai-jobs.js';

const takesCalls = (connection: Connection) =>
  ['open', 'trial'].includes(sessionGate(connection));

/** Health of a signed-in account. */
export class SessionHealth implements ConnectionHealth {
  constructor(
    private readonly jobs: Jobs,
    private readonly retries: AiCheckRetries,
    private readonly now: () => number,
    /** A connection has a new time to be looked at. */
    private readonly scheduled: (tx: DatabaseTransaction) => void,
  ) {}

  #change(
    tx: DatabaseTransaction,
    id: string,
    write: (db: DatabaseTransaction['db']) => void,
  ) {
    const before = connectionById(tx.db, id);
    write(tx.db);
    const after = connectionById(tx.db, id);
    if (before && after) this.changed(tx, before, after);
  }
  /** Wake what a change lets through. */
  changed(tx: DatabaseTransaction, before: Connection, after: Connection) {
    if (
      after.state === 'disconnected' ||
      (takesCalls(after) &&
        (sessionGate(before) !== sessionGate(after) ||
          before.trialCall !== after.trialCall))
    ) {
      this.jobs.unblock(tx, connectionWait(before.id));
      this.retries.wake(tx, before.id);
    }
    if (before.nextCheckAtMs !== after.nextCheckAtMs) this.scheduled(tx);
  }

  generation = (_db: ReadDatabase, { generation }: Connection) => generation;

  waiting(_db: ReadDatabase, connection: Connection): RetryReason | undefined {
    if (sessionGate(connection) === 'open') return;
    return connection.availability?.reason ?? 'session';
  }
  /** A look proves only the sign-in. Another check has to get an answer. */
  worksSince(
    _db: ReadDatabase,
    { availability }: Connection,
    { sentAt }: { sentAt: number },
  ) {
    return (availability?.recoveredAt ?? 0) > sentAt;
  }
  trial(connection: Connection) {
    return sessionGate(connection) === 'trial'
      ? { suspects: connection.availability?.suspects ?? [] }
      : undefined;
  }
  full() {
    return undefined;
  }
  begin(tx: DatabaseTransaction, { id }: Connection, call: string) {
    beginSession(tx.db, id, call);
  }
  answered() {}
  diagnose() {
    return undefined;
  }

  #settle(
    tx: DatabaseTransaction,
    admission: Admission,
    request: Pick<CallRequest, 'id' | 'basis' | 'owner' | 'maintenance'>,
    outcome: SessionOutcome,
    now = this.now(),
    retryAfterMs?: number,
  ) {
    const { id } = admission.target.connection;
    const call: SessionCall = {
      id: request.id,
      connectionId: id,
      binding: Number(admission.binding),
      generation: admission.generation,
      owner:
        request.owner?.address ??
        request.basis?.logicalKey ??
        request.maintenance?.input ??
        request.id,
    };
    this.#change(tx, id, (db) =>
      settleSession(db, call, outcome, now, retryAfterMs),
    );
  }
  settle(
    tx: DatabaseTransaction,
    { admission, request, now, failure, review }: Settled,
  ) {
    const outcome = review
      ? 'review'
      : failure?.failureClass === 'quota'
        ? 'quota'
        : failure && failure.inferenceFailure !== 'input-too-long'
          ? 'unanswered'
          : 'answered';
    this.#settle(
      tx,
      admission,
      request,
      outcome,
      now,
      failure?.retryAfterMs ?? undefined,
    );
    const connection = connectionById(tx.db, admission.target.connection.id)!;
    return !!this.waiting(tx.db, connection);
  }
  withdrawn(
    tx: DatabaseTransaction,
    admission: Admission,
    call: string,
    unavailable: boolean,
  ) {
    this.#settle(
      tx,
      admission,
      { id: call },
      unavailable ? 'unavailable' : 'withdrawn',
    );
  }
  unsaved(
    tx: DatabaseTransaction,
    admission: Admission,
    request: Pick<CallRequest, 'id' | 'basis' | 'owner'>,
  ) {
    this.#settle(tx, admission, request, 'unavailable');
  }

  /** What a look at the account found, before or without a send. */
  observed(
    tx: DatabaseTransaction,
    id: string,
    generation: number,
    seen: SessionObservation,
  ) {
    if (connectionById(tx.db, id)?.generation !== generation) return;
    this.#change(tx, id, (db) => observeSession(db, id, seen, this.now()));
  }
  /** It may have been an outage, so look before sending more. */
  interrupted(tx: DatabaseTransaction, { id }: Connection) {
    this.#change(tx, id, (db) => recoverSession(db, id, this.now()));
  }
}
