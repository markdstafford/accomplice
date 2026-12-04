import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from './database.js';
import { actionRequests } from './schema/actions.js';

export interface ActionIdentity {
  identity: string;
  route: string;
  requestHash: string;
}

type Reply = { status: number; body?: unknown };
export const installationScope = 'installation';
export interface ReceiptScopes {
  record: string;
  active: readonly string[];
}
const durable: ReceiptScopes = {
  record: installationScope,
  active: [installationScope],
};
export type StoredAction =
  { state: 'new' } | { state: 'conflict' } | { state: 'replay'; reply: Reply };

export function lookupAction(
  db: ReadDatabase,
  action: ActionIdentity,
  activeScopes: readonly string[],
): StoredAction {
  const previous = db
    .select()
    .from(actionRequests)
    .where(
      and(
        inArray(actionRequests.scope, activeScopes),
        eq(actionRequests.identity, action.identity),
      ),
    )
    .get();
  if (!previous) return { state: 'new' };
  if (
    previous.route !== action.route ||
    previous.requestHash !== action.requestHash
  )
    return { state: 'conflict' };
  return {
    state: 'replay',
    reply: {
      status: previous.responseStatus,
      body:
        previous.responseBodyJson === null
          ? undefined
          : (JSON.parse(previous.responseBodyJson) as unknown),
    },
  };
}

export function executeAction(
  db: ApplicationDatabase,
  action: ActionIdentity,
  now: () => number,
  effect: (tx: DatabaseTransaction) => Reply,
  validate: (reply: Reply) => unknown,
  scopes: ReceiptScopes = durable,
  retain = false,
  authorize?: (tx: DatabaseTransaction) => Reply | undefined,
): Reply | undefined {
  return db.transaction((tx) => {
    const previous = lookupAction(tx.db, action, scopes.active);
    if (previous.state === 'conflict') return undefined;
    const denied = authorize?.(tx);
    if (denied) return { status: denied.status, body: validate(denied) };
    if (previous.state === 'replay') {
      validate(previous.reply);
      return previous.reply;
    }
    const reply = effect(tx);
    const body = validate(reply);
    if (reply.status >= 200 && reply.status < 300) {
      tx.db
        .insert(actionRequests)
        .values({
          scope: scopes.record,
          ...action,
          durable: retain,
          recordedAtMs: now(),
          responseStatus: reply.status,
          responseBodyJson: body === undefined ? null : JSON.stringify(body),
        })
        .run();
    }
    return { status: reply.status, body };
  });
}

export const defaultReceiptRetentionMs = 30 * 24 * 60 * 60 * 1000;

export function pruneActionReceipts(
  tx: DatabaseTransaction,
  cutoff: number,
  limit: number,
): boolean {
  return (
    tx.db.run(sql`
    DELETE FROM action_requests WHERE (scope, identity) IN (
      SELECT scope, identity FROM action_requests WHERE durable = 0 AND recorded_at_ms < ${cutoff}
      ORDER BY recorded_at_ms LIMIT ${limit}
    )
  `).changes === limit
  );
}
