import { and, eq, sql } from 'drizzle-orm';
import type { AiReader, AiWriter } from './configuration.js';
import { ConfigError } from './config.js';
import {
  activeBinding,
  connectionById,
  connectionModels,
  onSameAccount,
  saveCatalog,
  saveUnlisted,
  type Connection,
} from './connections.js';
import { aiConnections, aiSubscriptionCalls } from './schema/connections.js';
import { omit } from './omit.js';

/** Why a signed-in connection stays stopped until its owner acts. */
export type PauseReason =
  | 'sign-in-required'
  | 'account-changed'
  | 'account-unverified'
  | 'version-unsupported'
  | 'isolation-unverified'
  | 'review-required';
export type ConnectionPause = {
  reason: PauseReason;
  at: number;
  /** The send to review, and when the account last checked out since then. */
  call?: string;
  matchedAt?: number;
};
/**
 * Whether a signed-in connection answers. An outage is inspected without a
 * prompt, then one real check tries the connection before the rest follow.
 */
export type Availability = {
  stage: 'ready' | 'inspect' | 'trial';
  reason: 'session' | 'quota';
  since: number;
  delay: number;
  /** Work that met the outage. It goes last once the connection recovers. */
  suspects?: string[];
  /** One unanswered send. A second from other work means an outage. */
  suspect?: { owner: string; at: number };
  recoveredAt?: number;
};
export type SessionAccount = {
  /** Compared privately. Never shown. */
  identity: string;
  label: string;
  /** Null when the provider cannot list its models. */
  models: string[] | null;
};
export type SessionObservation =
  | { kind: 'matching'; value: SessionAccount }
  | { kind: 'incompatible'; reason: PauseReason }
  | { kind: 'unavailable' };

const firstDelay = 15_000;
const longestDelay = 300_000;
const suspectWindow = 300_000;

type Health = Partial<
  Pick<
    Connection,
    'pause' | 'availability' | 'nextCheckAtMs' | 'trialCall' | 'generation'
  >
>;
function save(db: AiWriter, { id }: Connection, health: Health) {
  db.update(aiConnections).set(health).where(eq(aiConnections.id, id)).run();
}
function current(db: AiReader, id: string) {
  const connection = connectionById(db, id);
  return connection?.state === 'active' ? connection : undefined;
}
function park(
  db: AiWriter,
  connection: Connection,
  reason: Availability['reason'],
  now: number,
  suspects = connection.availability?.suspects,
  /** The provider said that it won't answer for this long. */
  retryAfterMs = 0,
) {
  const prior = connection.availability;
  const again = !!prior && prior.stage !== 'ready';
  const delay = again ? Math.min(longestDelay, prior.delay * 2) : firstDelay;
  save(db, connection, {
    availability: {
      stage: 'inspect',
      reason,
      since: again ? prior.since : now,
      delay,
      ...(suspects && { suspects }),
    },
    nextCheckAtMs: now + Math.max(delay, retryAfterMs),
    trialCall: null,
  });
}
function pause(
  db: AiWriter,
  connection: Connection,
  reason: PauseReason,
  now: number,
  call?: string,
) {
  // Only the owner's review ends a review. Nothing weaker replaces it.
  if (connection.pause?.reason === 'review-required') return;
  save(db, connection, {
    pause: { reason, at: now, ...(call && { call }) },
    generation: connection.generation + 1,
    availability: null,
    nextCheckAtMs: null,
    trialCall: null,
  });
}

/** What a signed-in connection can take now. */
export function sessionGate({
  pause,
  availability,
  trialCall,
}: Connection): 'open' | 'paused' | 'inspect' | 'trial' {
  if (pause) return 'paused';
  if (!availability || availability.stage === 'ready') return 'open';
  return availability.stage === 'trial' && trialCall === null
    ? 'trial'
    : 'inspect';
}

/** Save what a look at the account found. No prompt was sent. */
export function observeSession(
  db: AiWriter,
  id: string,
  seen: SessionObservation,
  now: number,
) {
  const connection = current(db, id);
  if (!connection) return;
  if (seen.kind === 'unavailable') {
    // Several calls can meet one outage. Only a look that was due proves more.
    const waiting =
      connection.availability?.stage === 'inspect' &&
      (connection.nextCheckAtMs ?? 0) > now;
    if (!connection.pause && !waiting) park(db, connection, 'session', now);
    return;
  }
  if (seen.kind === 'incompatible') {
    pause(db, connection, seen.reason, now);
    return;
  }
  const evidence = activeBinding(db, connection)!.evidence;
  const { identity, models } = seen.value;
  if (!('identity' in evidence) || evidence.identity !== identity) {
    pause(db, connection, 'account-changed', now);
    return;
  }
  saveModels(db, connection, models, now);
  if (connection.pause?.reason === 'review-required')
    save(db, connection, { pause: { ...connection.pause, matchedAt: now } });
  else if (connection.pause) save(db, connection, { pause: null });
  else if (connection.availability?.stage === 'inspect')
    save(db, connection, {
      availability: { ...connection.availability, stage: 'trial' },
      nextCheckAtMs: null,
      trialCall: null,
    });
}
/** Keep the saved list as it is while the account offers the same models. */
export function saveModels(
  db: AiWriter,
  connection: Connection,
  models: readonly string[] | null,
  now: number,
) {
  if (!models) return saveUnlisted(db, connection, now);
  const { id, activeBinding, catalogCheckedAtMs } = connection;
  const saved = connectionModels(db, id).map(({ modelId }) => modelId);
  if (
    catalogCheckedAtMs !== null &&
    saved.length === new Set(models).size &&
    models.every((model) => saved.includes(model))
  ) {
    db.update(aiConnections)
      .set({ catalogCheckedAtMs: now })
      .where(eq(aiConnections.id, id))
      .run();
    return;
  }
  saveCatalog(
    db,
    id,
    activeBinding!,
    models.map((model) => ({ id: model, type: 'language', capabilities: {} })),
    now,
  );
}

/** The next real check decides whether the connection has recovered. */
export function beginSession(db: AiWriter, id: string, call: string) {
  const connection = current(db, id);
  if (connection?.availability?.stage === 'trial')
    save(db, connection, { trialCall: call });
}

export type SessionCall = {
  id: string;
  connectionId: string;
  binding: number;
  generation: number;
  /** Separate work, so repeats of one check are not taken for an outage. */
  owner: string;
};
export type SessionOutcome =
  | 'answered'
  | 'quota'
  /** The session was gone, and nothing was sent. */
  | 'unavailable'
  /** Something may have been sent, and no answer came back. */
  | 'unanswered'
  /** The account or billing path was not the approved one. */
  | 'review'
  /** Nothing was sent, for a reason that says nothing about the session. */
  | 'withdrawn';
/** Save what one call says about its connection. */
export function settleSession(
  db: AiWriter,
  call: SessionCall,
  outcome: SessionOutcome,
  now: number,
  retryAfterMs?: number,
) {
  const connection = current(db, call.connectionId);
  if (!connection) return;
  if (outcome === 'review') {
    // Signing in again does not answer a review, however late it arrives.
    if (onSameAccount(db, connection, call.binding))
      startReview(db, connection, call.id, now);
    return;
  }
  // A call from before a pause or a new sign-in says nothing about this one.
  if (connection.generation !== call.generation) return;
  const { availability } = connection;
  const trial = connection.trialCall === call.id;
  switch (outcome) {
    case 'quota':
      if (availability?.stage !== 'inspect' || availability.reason !== 'quota')
        park(db, connection, 'quota', now, undefined, retryAfterMs);
      break;
    case 'unavailable':
      if (availability?.stage !== 'inspect')
        park(db, connection, 'session', now);
      break;
    case 'withdrawn':
      if (trial) save(db, connection, { trialCall: null });
      break;
    case 'answered':
      if (trial)
        save(db, connection, {
          availability: { ...availability!, stage: 'ready', recoveredAt: now },
          trialCall: null,
        });
      else if (availability?.stage === 'ready' && availability.suspect) {
        save(db, connection, { availability: omit(availability, 'suspect') });
      }
      break;
    case 'unanswered': {
      if (trial) {
        park(db, connection, 'session', now);
        break;
      }
      if (availability && availability.stage !== 'ready') break;
      const prior = availability?.suspect;
      if (
        prior &&
        prior.owner !== call.owner &&
        now - prior.at <= suspectWindow
      ) {
        park(db, connection, 'session', now, [prior.owner, call.owner]);
        break;
      }
      save(db, connection, {
        availability: {
          stage: 'ready',
          reason: 'session',
          since: now,
          delay: firstDelay,
          ...(availability?.recoveredAt !== undefined && {
            recoveredAt: availability.recoveredAt,
          }),
          suspect: { owner: call.owner, at: now },
        },
      });
    }
  }
}

/** An interrupted send may have been the outage. Look before sending more. */
export function recoverSession(db: AiWriter, id: string, now: number) {
  const connection = current(db, id);
  if (
    !connection ||
    connection.pause ||
    connection.availability?.stage === 'inspect'
  )
    return;
  park(db, connection, 'session', now);
  save(db, connection, { nextCheckAtMs: now });
}

/** Hold a send that may have left until the owner has read its review. */
function startReview(
  db: AiWriter,
  connection: Connection,
  call: string,
  now: number,
) {
  pause(db, connection, 'review-required', now, call);
  db.update(aiSubscriptionCalls)
    .set({ status: 'held' })
    .where(
      and(
        eq(aiSubscriptionCalls.id, call),
        sql`${aiSubscriptionCalls.handoff} IS NOT 'not-sent'`,
      ),
    )
    .run();
}
/** End a review the owner has read, once the account checks out again. */
export function endReview(db: AiWriter, id: string, call: string) {
  const connection = current(db, id);
  const held = connection?.pause;
  if (
    held?.reason !== 'review-required' ||
    held.call !== call ||
    held.matchedAt === undefined
  )
    throw new ConfigError('ai_edit_conflict');
  save(db, connection!, { pause: null });
  releaseHeld(db);
}
/** Without a review nothing can end the wait, so what became of it is unknown. */
export function releaseHeld(db: AiWriter) {
  db.update(aiSubscriptionCalls)
    .set({ status: 'settled', handoff: 'indeterminate' })
    .where(
      and(
        eq(aiSubscriptionCalls.status, 'held'),
        sql`NOT EXISTS (SELECT 1 FROM ${aiConnections}
          WHERE ${aiConnections.id} = ${aiSubscriptionCalls.connectionId}
            AND ${aiConnections.state} = 'active'
            AND json_extract(${aiConnections.pause}, '$.reason') = 'review-required')`,
      ),
    )
    .run();
}
