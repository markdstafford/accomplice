import type {
  BasisReference,
  Connection,
  FailureDiagnostics,
  Revision,
  SelectedModel,
} from '@accomplice/ai';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { RetryReason } from './ai-check-retry.js';
import type { CallRequest } from './ai-jobs.js';

/** A committed permission to send, and what it was given for. */
export type Admission = {
  target: SelectedModel;
  binding: string;
  /** The health generation the call started under. */
  generation: number;
  basis: BasisReference | undefined;
  repeat: boolean;
  /** What a limit met before says about this check. See `limitedBefore`. */
  limited?: 'proven' | 'scheduled';
  mode?: 'initial' | 'repair' | 'next-day';
  diagnostic?: string;
  sentAt?: number;
};
/** One settled call, as the health of its connection sees it. */
export type Settled = {
  admission: Admission;
  request: CallRequest;
  revision: Revision;
  now: number;
  usable: boolean;
  failure: FailureDiagnostics | undefined;
  /** The account or billing path was not the approved one. */
  review: boolean;
  /** The model and connection are still the ones the call was given. */
  sameBinding: boolean;
};

/** Work waits here while its connection takes no calls. */
export const connectionWait = (connectionId: string) =>
  'ai-connection-paused:' + connectionId;

/**
 * How a kind of connection notices that it has stopped answering and how it
 * recovers. An API provider is probed. An account is inspected, then tried.
 */
export interface ConnectionHealth {
  generation(db: ReadDatabase, connection: Connection): number;
  /** Why work waits for this connection, or undefined when it takes calls. */
  waiting(db: ReadDatabase, connection: Connection): RetryReason | undefined;
  /** It has answered since this send under the same binding was refused. */
  worksSince(
    db: ReadDatabase,
    connection: Connection,
    send: { generation: number; sentAt: number },
  ): boolean;
  /** Only one check may try the connection now. The suspects go last. */
  trial(connection: Connection): { suspects: readonly string[] } | undefined;
  /** Too many unexplained refusals are already open. */
  full(
    db: ReadDatabase,
    connection: Connection,
    inFlight: number,
  ): string | undefined;
  begin(tx: DatabaseTransaction, connection: Connection, call: string): void;
  /** A usable answer arrived from the connection as it is now. */
  answered(tx: DatabaseTransaction, admission: Admission): void;
  /** Look into a timeout before retrying what met it. */
  diagnose(
    tx: DatabaseTransaction,
    admission: Admission,
    request: CallRequest,
    now: number,
  ): string | undefined;
  /** Save what the call says. True when the connection takes no calls. */
  settle(tx: DatabaseTransaction, settled: Settled): boolean;
  /** Nothing was sent. The session may have been gone already. */
  withdrawn(
    tx: DatabaseTransaction,
    admission: Admission,
    call: string,
    unavailable: boolean,
  ): void;
  /** A send was cut off with no answer. */
  interrupted(tx: DatabaseTransaction, connection: Connection): void;
  /** The result could not be saved, so the connection has to prove itself. */
  unsaved(
    tx: DatabaseTransaction,
    admission: Admission,
    request: Pick<CallRequest, 'id' | 'task' | 'basis' | 'owner'>,
    revision: Revision,
  ): void;
  /** An edit or a look at the account may have changed the connection. */
  changed(tx: DatabaseTransaction, before: Connection, after: Connection): void;
}
