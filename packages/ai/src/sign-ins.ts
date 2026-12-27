import { eq } from 'drizzle-orm';
import type { AiReader, AiWriter } from './configuration.js';
import { ConfigError } from './config.js';
import {
  activateBinding,
  activeBinding,
  connectionById,
  connectionsInUse,
  loginOf,
  type Connection,
} from './connections.js';
import { aiConnections } from './schema/connections.js';
import {
  saveModels,
  type PauseReason,
  type SessionAccount,
  type SessionObservation,
} from './sessions.js';

/** Long enough to use a browser. An unpaid plan waits without an error. */
export const signInLimitMs = 300_000;
/**
 * One attempt to sign in. It has a private sign-in of its own, named after the
 * attempt, and no check can use that until the attempt is accepted.
 */
export type SignIn = {
  attempt: string;
  state:
    | 'waiting'
    /** Another account signed in. The owner has to choose it. */
    | 'confirm'
    | 'timed-out'
    | 'failed'
    | 'already-connected';
  expiresAt: number;
  /** The account to confirm. */
  account?: SessionAccount;
  /** What was wrong with the account, when that is known. */
  reason?: PauseReason;
};
export type SignInResult = SessionObservation | { kind: 'timed-out' };

function save(db: AiWriter, id: string, signIn: SignIn | null) {
  db.update(aiConnections)
    .set({ signIn })
    .where(eq(aiConnections.id, id))
    .run();
}
const undecided = ({ signIn }: Connection) =>
  signIn?.state === 'waiting' || signIn?.state === 'confirm';

export function startSignIn(
  db: AiWriter,
  id: string,
  attempt: string,
  /** The first sign-in and a later one are different requests. */
  state: 'setup' | 'active',
  now: number,
) {
  const connection = connectionById(db, id);
  if (connection?.state !== state || connection.endpointId !== null)
    throw new ConfigError('ai_action_unsupported');
  if (undecided(connection)) throw new ConfigError('ai_edit_conflict');
  const expiresAt = now + signInLimitMs;
  save(db, id, { attempt, state: 'waiting', expiresAt });
}
function attemptOn(db: AiReader, id: string, attempt: string) {
  const connection = connectionById(db, id);
  if (connection?.signIn?.attempt !== attempt)
    throw new ConfigError('ai_edit_conflict');
  return connection as Connection & { signIn: SignIn };
}
export function cancelSignIn(db: AiWriter, id: string, attempt: string) {
  attemptOn(db, id, attempt);
  save(db, id, null);
}
export function clearEndedSignIn(db: AiWriter, id: string) {
  const connection = connectionById(db, id);
  if (connection?.signIn && !undecided(connection)) save(db, id, null);
}

/** Another connection already uses this account. */
function taken(db: AiReader, { id, kind }: Connection, identity: string) {
  return connectionsInUse(db).some((other) => {
    if (other.id === id || other.kind !== kind) return false;
    const evidence = activeBinding(db, other)?.evidence;
    return (
      !!evidence && 'identity' in evidence && evidence.identity === identity
    );
  });
}
function accept(
  db: AiWriter,
  connection: Connection & { signIn: SignIn },
  { identity, label, models }: SessionAccount,
  now: number,
) {
  const { id, pause, signIn } = connection;
  activateBinding(db, id, {
    kind: 'account',
    identity,
    label,
    login: signIn.attempt,
  });
  // Signing in does not end a review. It shows only that an account works.
  if (pause?.reason === 'review-required')
    db.update(aiConnections)
      .set({ pause: { ...pause, matchedAt: now } })
      .where(eq(aiConnections.id, id))
      .run();
  saveModels(db, connectionById(db, id)!, models, now);
}

/** Save how an attempt ended. A result for an earlier attempt means nothing. */
export function finishSignIn(
  db: AiWriter,
  id: string,
  attempt: string,
  result: SignInResult,
  now: number,
) {
  const connection = connectionById(db, id);
  const signIn = connection?.signIn;
  if (signIn?.attempt !== attempt || signIn.state !== 'waiting') return;
  const end = (value: Partial<SignIn> & Pick<SignIn, 'state'>) =>
    save(db, id, { ...signIn, ...value });
  if (result.kind === 'timed-out') return end({ state: 'timed-out' });
  if (result.kind !== 'matching')
    return end({
      state: 'failed',
      ...(result.kind === 'incompatible' && { reason: result.reason }),
    });
  const account = result.value;
  if (taken(db, connection!, account.identity))
    return end({ state: 'already-connected' });
  const current = activeBinding(db, connection!)?.evidence;
  const changed =
    !!current &&
    !('identity' in current && current.identity === account.identity);
  if (changed) end({ state: 'confirm', account });
  else accept(db, { ...connection!, signIn }, account, now);
}
/** The owner chose the other account. */
export function confirmSignIn(
  db: AiWriter,
  id: string,
  attempt: string,
  now: number,
) {
  const connection = attemptOn(db, id, attempt);
  const { state, account } = connection.signIn;
  if (state !== 'confirm' || !account)
    throw new ConfigError('ai_edit_conflict');
  // It may have been connected elsewhere while this one waited.
  if (taken(db, connection, account.identity))
    throw new ConfigError('ai_account_connected');
  accept(db, connection, account, now);
}

/** Nothing can finish an attempt from before the service started. */
export function abandonSignIns(db: AiWriter) {
  for (const connection of connectionsInUse(db))
    if (undecided(connection)) {
      const { attempt, expiresAt } = connection.signIn!;
      save(db, connection.id, { attempt, state: 'failed', expiresAt });
    }
}

/** Every private sign-in that is in use or may yet be. Others can go. */
export function privateLogins(db: AiReader) {
  const logins = new Set<string>();
  for (const connection of connectionsInUse(db)) {
    const login = loginOf(db, connection);
    if (login) logins.add(login);
    if (undecided(connection)) logins.add(connection.signIn!.attempt);
  }
  return logins;
}
