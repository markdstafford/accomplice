import { eq, and } from 'drizzle-orm';
import {
  slackIdentity,
  type SlackIdentity,
  type Source,
} from '@accomplice/contract';
import {
  slackSecretPrefix,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { projectHealth, readHealth, type PersistedHealth } from './health.js';
import { slackConnections, sourceHealthRows, sources } from './schema.js';

export type SourceRecord = {
  id: string;
  displayName: string;
  status: Source['status'];
  createdAt: number;
  identityLocked: boolean;
  identity: SlackIdentity;
  lastValidatedAt: number;
  refs: readonly [string, string];
  health: PersistedHealth;
};

export function registerSourceChanges(database: ApplicationDatabase): void {
  database.changeLog.registerKind('source-health-changed', {});
  database.changeLog.registerKind('source-forgotten', {});
}

export function readSlackSource(db: ReadDatabase): SourceRecord | undefined {
  const rows = db
    .select()
    .from(sources)
    .innerJoin(slackConnections, eq(sources.id, slackConnections.sourceId))
    .get();
  if (!rows) return;
  const { id, displayName, status, createdAt, identityLocked } = rows.sources;
  const {
    sourceId,
    userSecretRef,
    appSecretRef,
    lastValidatedAt,
    ...identity
  } = rows.slack_connections;
  const health = readHealth(db, sourceId);
  if (!health) throw new Error('Missing source health');
  return {
    id,
    displayName,
    status,
    createdAt,
    identityLocked,
    identity: slackIdentity.parse(identity),
    lastValidatedAt,
    refs: [userSecretRef, appSecretRef],
    health,
  };
}

export function projectSource(
  record: SourceRecord,
  now: number,
  tombstoned: boolean,
): Source {
  return {
    ...record.identity,
    id: record.id,
    kind: 'slack',
    displayName: record.displayName,
    status: record.status,
    createdAt: record.createdAt,
    lastValidatedAt: record.lastValidatedAt,
    health: projectHealth(record.health, now),
    canReplaceCredentials:
      record.status === 'connected' && record.health.accessIssue !== null,
    canForgetSetup:
      record.status === 'disconnected' && !record.identityLocked && tombstoned,
  };
}

export function connectionRefs(sourceId: string): readonly [string, string] {
  return [
    `${slackSecretPrefix}${sourceId}.user`,
    `${slackSecretPrefix}${sourceId}.app`,
  ];
}

export function writeSlackConnection(
  tx: DatabaseTransaction,
  id: string,
  identity: SlackIdentity,
  now: number,
  exists: boolean,
): void {
  const checked = slackIdentity.parse(identity);
  const [userSecretRef, appSecretRef] = connectionRefs(id);
  if (exists)
    tx.db
      .update(sources)
      .set({ status: 'connected', displayName: checked.workspaceName })
      .where(eq(sources.id, id))
      .run();
  else
    tx.db
      .insert(sources)
      .values({
        id,
        kind: 'slack',
        displayName: checked.workspaceName,
        status: 'connected',
        createdAt: now,
      })
      .run();
  tx.db
    .insert(slackConnections)
    .values({
      sourceId: id,
      ...checked,
      lastValidatedAt: now,
      userSecretRef,
      appSecretRef,
    })
    .onConflictDoUpdate({
      target: slackConnections.sourceId,
      set: { ...checked, lastValidatedAt: now },
    })
    .run();
}

/** Persist the observed grant without rewriting the connection or its health. */
export function writeObservedSlackScopes(
  tx: DatabaseTransaction,
  record: SourceRecord,
  grantedScopes: string[],
) {
  if (grantedScopes.join(',') === record.identity.grantedScopes.join(','))
    return;
  tx.db
    .update(slackConnections)
    .set({ grantedScopes })
    .where(eq(slackConnections.sourceId, record.id))
    .run();
  tx.recordChange({
    kind: 'source-health-changed',
    subjectKind: 'source',
    subjectId: record.id,
    viewHints: [],
    data: {},
  });
}

export function writeValidationTime(
  tx: DatabaseTransaction,
  id: string,
  now: number,
): void {
  tx.db
    .update(slackConnections)
    .set({ lastValidatedAt: now })
    .where(eq(slackConnections.sourceId, id))
    .run();
}

export function disconnectSlack(tx: DatabaseTransaction, id: string): void {
  tx.db
    .update(sources)
    .set({ status: 'disconnected' })
    .where(eq(sources.id, id))
    .run();
}

export function deleteSlackSetup(tx: DatabaseTransaction, id: string): void {
  tx.db.delete(sourceHealthRows).where(eq(sourceHealthRows.sourceId, id)).run();
  tx.db.delete(slackConnections).where(eq(slackConnections.sourceId, id)).run();
  const deleted = tx.db
    .delete(sources)
    .where(
      and(
        eq(sources.id, id),
        eq(sources.status, 'disconnected'),
        eq(sources.identityLocked, false),
      ),
    )
    .run();
  if (deleted.changes !== 1) throw new Error('Source cannot be forgotten');
  tx.recordChange({
    kind: 'source-forgotten',
    subjectKind: 'source',
    viewHints: [],
    subjectId: id,
    data: {},
  });
}

/** Call before the first ingestion write, in the same transaction as that work. */
export function lockSourceIdentity(
  tx: DatabaseTransaction,
  id: string,
): boolean {
  return (
    tx.db
      .update(sources)
      .set({ identityLocked: true })
      .where(and(eq(sources.id, id), eq(sources.status, 'connected')))
      .run().changes === 1
  );
}
