import { and, desc, eq, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { readSlackSource } from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  conversationHistory,
  conversationProjectionGeneration as legacy,
} from '../schema/conversations.js';
import {
  conversationReplayAuthority as authority,
  conversationReplayBuild as builds,
  conversationReplayTransitions as transitions,
  conversationReplayWorkspace as workspace,
  conversationVersionedFacts as facts,
  conversationVersionedMembers as members,
  conversationVersionedRetirements as retirements,
  conversationVersionedRows as rows,
  conversationViewerHead as heads,
} from '../schema/replay.js';

export const replayStepRecords = 100;
export const replayStepCpuMicros = 20_000;
export type ReplayBuild = typeof builds.$inferSelect;
type Head = typeof heads.$inferSelect;
type Binding = Pick<Head, 'viewer' | 'sourceId'>;
export type ReplayCursor = Pick<
  ReplayBuild,
  'phase' | 'completed' | 'operation' | 'historicalCutoff' | 'substep' | 'after'
>;
type Versioned = typeof rows | typeof members | typeof facts;
type Write<T extends Versioned> = Omit<
  T['$inferInsert'],
  'viewer' | 'start' | 'end'
>;
export type ReplayRecord =
  | {
      kind: 'workspace';
      row: Omit<typeof workspace.$inferInsert, 'viewer' | 'build' | 'end'>;
    }
  | { kind: 'row'; row: Write<typeof rows> }
  | { kind: 'member'; row: Write<typeof members> }
  | { kind: 'fact'; row: Write<typeof facts> }
  | {
      kind: 'retirement';
      row: Omit<typeof retirements.$inferInsert, 'viewer' | 'generation'>;
    }
  | {
      kind: 'transition';
      row: Omit<typeof transitions.$inferInsert, 'viewer' | 'generation'>;
    };

export function viewerHead(db: ReadDatabase, viewer: string) {
  return db.select().from(heads).where(eq(heads.viewer, viewer)).get();
}

export function replayAuthority(db: ReadDatabase, sourceId: string) {
  return (
    db
      .select({ revision: authority.revision })
      .from(authority)
      .where(eq(authority.sourceId, sourceId))
      .get()?.revision ?? 0
  );
}

/** Invalidation is independent of staging and must commit with the authority change. */
export function invalidateReplayAuthority(
  tx: DatabaseTransaction,
  sourceId: string,
) {
  tx.db
    .insert(authority)
    .values({ sourceId, revision: 1 })
    .onConflictDoUpdate({
      target: authority.sourceId,
      set: { revision: sql`${authority.revision} + 1` },
    })
    .run();
}

function bindingCurrent(db: ReadDatabase, binding: Binding) {
  const source = readSlackSource(db);
  return (
    source?.status === 'connected' &&
    !source.health.accessIssue &&
    source.id === binding.sourceId &&
    source.identity.slackUserId === binding.viewer
  );
}

export function readLegacyMarker(db: ReadDatabase, viewer: string) {
  return db.select().from(legacy).where(eq(legacy.viewer, viewer)).get();
}

/** Register only a checkpoint whose permission digest was checked in the
 * capture snapshot. No basis or placement row is read by this transaction. */
export function registerRetainedGeneration(
  tx: DatabaseTransaction,
  binding: Binding,
  expected: { authority: number; position: number; permission: string },
) {
  if (
    !bindingCurrent(tx.db, binding) ||
    replayAuthority(tx.db, binding.sourceId) !== expected.authority
  )
    return false;
  const marker = readLegacyMarker(tx.db, binding.viewer);
  if (
    marker?.position !== expected.position ||
    marker.permission !== expected.permission
  )
    return false;
  const prior = viewerHead(tx.db, binding.viewer);
  if (
    prior &&
    (prior.sourceId !== binding.sourceId ||
      prior.serving ||
      prior.activeBuild !== null)
  )
    return false;
  const fields = {
    ...binding,
    authority: expected.authority,
    serving: 0,
    origin: 0,
    retainsLegacy: true,
    position: marker.position,
    actionPosition: marker.actionPosition,
    activeBuild: null,
  };
  tx.db
    .insert(heads)
    .values(fields)
    .onConflictDoUpdate({ target: heads.viewer, set: fields })
    .run();
  return true;
}

/** The legacy publisher only owns generation zero. Keep its bridge marker
 * coherent in the same transaction that updates the old indexes. */
export function advanceRetainedGeneration(
  tx: DatabaseTransaction,
  binding: Binding,
  permission: string,
) {
  const marker = readLegacyMarker(tx.db, binding.viewer);
  if (
    !marker ||
    marker.permission !== permission ||
    !bindingCurrent(tx.db, binding)
  )
    return;
  const head = viewerHead(tx.db, binding.viewer);
  if (head?.serving || head?.activeBuild != null)
    throw new Error(
      'Legacy publication conflicts with a staged replay generation',
    );
  if (head && head.sourceId !== binding.sourceId)
    tx.db.delete(heads).where(eq(heads.viewer, binding.viewer)).run();
  registerRetainedGeneration(tx, binding, {
    authority: replayAuthority(tx.db, binding.sourceId),
    position: marker.position,
    permission,
  });
}

export function activeReplayBuild(db: ReadDatabase, viewer: string) {
  const head = viewerHead(db, viewer);
  if (head?.activeBuild == null) return;
  return db.select().from(builds).where(eq(builds.id, head.activeBuild)).get();
}

export function beginReplayBuild(
  tx: DatabaseTransaction,
  binding: Binding,
  target: number,
  cold = false,
) {
  if (
    !bindingCurrent(tx.db, binding) ||
    !Number.isSafeInteger(target) ||
    target < 0
  )
    return;
  const ledger =
    tx.db
      .select({ head: conversationHistory.sequence })
      .from(conversationHistory)
      .orderBy(desc(conversationHistory.sequence))
      .limit(1)
      .get()?.head ?? 0;
  if (target > ledger) return;
  let head = viewerHead(tx.db, binding.viewer);
  if (
    head?.activeBuild != null ||
    (head?.sourceId !== binding.sourceId && head && !cold) ||
    (!cold && head && target < head.position)
  )
    return;
  const revision = replayAuthority(tx.db, binding.sourceId);
  const bootstrap = {
    ...binding,
    authority: revision,
    position: 0,
    actionPosition: 0,
    serving: 0,
    origin: 0,
    retainsLegacy: false,
    activeBuild: null,
    actionCredits: 0,
  };
  if (cold && head) {
    head = tx.db
      .update(heads)
      .set(bootstrap)
      .where(eq(heads.viewer, binding.viewer))
      .returning()
      .get();
  }
  head ??= tx.db.insert(heads).values(bootstrap).returning().get();
  const build = tx.db
    .insert(builds)
    .values({
      ...binding,
      authority: revision,
      target,
      cold,
      base: head.serving,
      basePosition: head.position,
      phase: 'scan',
      completed: cold ? 0 : head.position,
      operation: null,
      historicalCutoff: null,
      substep: '',
      after: '',
      revision: 0,
    })
    .returning()
    .get();
  tx.db
    .update(heads)
    .set({ activeBuild: build.id })
    .where(eq(heads.viewer, binding.viewer))
    .run();
  return build;
}

export function replayBuildCurrent(db: ReadDatabase, build: ReplayBuild) {
  const head = viewerHead(db, build.viewer);
  const current = activeReplayBuild(db, build.viewer);
  return (
    head?.serving === build.base &&
    head.position === build.basePosition &&
    current?.id === build.id &&
    current.revision === build.revision &&
    current.phase !== 'abandon' &&
    current.phase !== 'published' &&
    bindingCurrent(db, build) &&
    replayAuthority(db, build.sourceId) === build.authority
  );
}

function close(
  tx: DatabaseTransaction,
  table: Versioned,
  key: SQL | undefined,
  build: ReplayBuild,
) {
  tx.db
    .update(table)
    .set({ end: build.id })
    .where(
      and(
        eq(table.viewer, build.viewer),
        key,
        lt(table.start, build.id),
        isNull(table.end),
      ),
    )
    .run();
}

function applyRecord(
  tx: DatabaseTransaction,
  build: ReplayBuild,
  change: ReplayRecord,
) {
  const identity = { viewer: build.viewer, start: build.id };
  switch (change.kind) {
    case 'workspace': {
      const { lane, key, start } = change.row;
      tx.db
        .update(workspace)
        .set({ end: start })
        .where(
          and(
            eq(workspace.build, build.id),
            eq(workspace.lane, lane),
            eq(workspace.key, key),
            lt(workspace.start, start),
            isNull(workspace.end),
          ),
        )
        .run();
      tx.db
        .insert(workspace)
        .values({ viewer: build.viewer, build: build.id, ...change.row })
        .run();
      break;
    }
    case 'row':
      close(tx, rows, eq(rows.address, change.row.address), build);
      tx.db
        .insert(rows)
        .values({ ...identity, ...change.row })
        .onConflictDoUpdate({
          target: [rows.viewer, rows.address, rows.start],
          set: change.row,
        })
        .run();
      break;
    case 'member':
      close(tx, members, eq(members.messageId, change.row.messageId), build);
      tx.db
        .insert(members)
        .values({ ...identity, ...change.row })
        .onConflictDoUpdate({
          target: [members.viewer, members.messageId, members.start],
          set: change.row,
        })
        .run();
      break;
    case 'fact':
      close(
        tx,
        facts,
        and(eq(facts.kind, change.row.kind), eq(facts.key, change.row.key)),
        build,
      );
      tx.db
        .insert(facts)
        .values({ ...identity, ...change.row })
        .onConflictDoUpdate({
          target: [facts.viewer, facts.kind, facts.key, facts.start],
          set: change.row,
        })
        .run();
      break;
    case 'retirement':
      tx.db
        .insert(retirements)
        .values({ viewer: build.viewer, generation: build.id, ...change.row })
        .onConflictDoNothing()
        .run();
      break;
    case 'transition':
      tx.db
        .insert(transitions)
        .values({ viewer: build.viewer, generation: build.id, ...change.row })
        .onConflictDoNothing()
        .run();
      break;
  }
}

/** Apply an already indexed page. Each record carries the cursor *after*
 * that record, so an early CPU yield doesn't commit unprocessed progress. */
export function commitReplayPage(
  tx: DatabaseTransaction,
  build: ReplayBuild,
  work: readonly { record: ReplayRecord; next: ReplayCursor }[],
  empty?: ReplayCursor,
) {
  if (work.length > replayStepRecords)
    throw new RangeError('Oversized replay step');
  if (build.phase === 'ready' || !replayBuildCurrent(tx.db, build)) return 0;
  const started = process.threadCpuUsage();
  let count = 0;
  let cursor = empty;
  for (const { record, next } of work) {
    const elapsed = process.threadCpuUsage(started);
    if (count && elapsed.user + elapsed.system >= replayStepCpuMicros) break;
    applyRecord(tx, build, record);
    cursor = next;
    count++;
  }
  if (cursor) {
    if (
      cursor.completed < build.completed ||
      cursor.completed > build.target ||
      (cursor.phase === 'ready' && cursor.completed !== build.target) ||
      cursor.phase === 'abandon' ||
      cursor.phase === 'published'
    )
      throw new Error('Invalid replay cursor');
    tx.db
      .update(builds)
      .set({ ...cursor, revision: build.revision + 1 })
      .where(eq(builds.id, build.id))
      .run();
  }
  return count;
}

/** Only the serving pointer changes here. Observer work is not executed as
 * part of this storage primitive, and the independent action root stays put. */
export function promoteReplayBuild(
  tx: DatabaseTransaction,
  build: ReplayBuild,
) {
  if (
    build.phase !== 'ready' ||
    build.completed !== build.target ||
    !replayBuildCurrent(tx.db, build)
  )
    return false;
  tx.db
    .update(heads)
    .set({
      sourceId: build.sourceId,
      authority: build.authority,
      serving: build.id,
      position: build.target,
      activeBuild: null,
      ...(build.cold && {
        origin: build.id,
        retainsLegacy: false,
        actionPosition: 0,
        actionCredits: 0,
      }),
    })
    .where(eq(heads.viewer, build.viewer))
    .run();
  tx.db
    .update(builds)
    .set({ phase: 'published', revision: build.revision + 1 })
    .where(eq(builds.id, build.id))
    .run();
  return true;
}

export type ReplayTransition = typeof transitions.$inferSelect;
type Serving = Pick<Head, 'viewer' | 'sourceId' | 'serving' | 'position'>;
const transitionKey = (head: Serving, consumer: string) =>
  and(
    eq(transitions.viewer, head.viewer),
    eq(transitions.consumer, consumer),
    eq(transitions.generation, head.serving),
  );

export function nextReplayTransition(db: ReadDatabase, head: Serving) {
  return db
    .select()
    .from(transitions)
    .where(transitionKey(head, 'structure'))
    .orderBy(transitions.sequence, transitions.key, transitions.address)
    .limit(1)
    .get();
}

/** Every structural row in a promoted build carries its fixed cut sequence.
 * The transfer/retirement prefix must finish first (a transfer can affect
 * both its source and destination). After that, each direct row has its own
 * keyed placement acknowledgement. */
export function addressedReplayStructureReady(
  db: ReadDatabase,
  head: Head,
  addresses: readonly string[],
) {
  if (!head.serving || head.authority !== replayAuthority(db, head.sourceId))
    return false;
  const first = nextReplayTransition(db, head);
  if (first && (first.kind !== 'placement' || first.sequence !== head.position))
    return false;
  for (const address of addresses)
    if (
      db
        .select({ key: transitions.key })
        .from(transitions)
        .where(
          and(
            transitionKey(head, 'structure'),
            eq(transitions.address, address),
          ),
        )
        .limit(1)
        .get()
    )
      return false;
  return true;
}

export function replayGrowth(db: ReadDatabase, head: Serving, address: string) {
  return db
    .select({ members: transitions.members })
    .from(transitions)
    .where(and(transitionKey(head, 'growth'), eq(transitions.address, address)))
    .orderBy(transitions.key)
    .all();
}

export function acknowledgeReplayTransition(
  tx: DatabaseTransaction,
  head: Serving,
  transition: ReplayTransition,
) {
  tx.db
    .delete(transitions)
    .where(
      and(
        transitionKey(head, 'structure'),
        eq(transitions.address, transition.address),
        eq(transitions.sequence, transition.sequence),
        eq(transitions.key, transition.key),
      ),
    )
    .run();
  if (transition.kind === 'placement')
    tx.db
      .delete(transitions)
      .where(
        and(
          transitionKey(head, 'growth'),
          eq(transitions.address, transition.address),
        ),
      )
      .run();
}

export function advanceReplayActionPosition(
  tx: DatabaseTransaction,
  head: Serving,
) {
  if (!bindingCurrent(tx.db, head) || nextReplayTransition(tx.db, head))
    return false;
  return !!tx.db
    .update(heads)
    .set({ actionPosition: head.position })
    .where(
      and(
        eq(heads.viewer, head.viewer),
        eq(heads.sourceId, head.sourceId),
        eq(heads.serving, head.serving),
        eq(heads.position, head.position),
        eq(heads.authority, replayAuthority(tx.db, head.sourceId)),
      ),
    )
    .run().changes;
}

export function abandonReplayBuild(
  tx: DatabaseTransaction,
  build: ReplayBuild,
) {
  const current = activeReplayBuild(tx.db, build.viewer);
  if (current?.id !== build.id || current.revision !== build.revision)
    return false;
  tx.db
    .update(builds)
    .set({ phase: 'abandon', revision: build.revision + 1 })
    .where(eq(builds.id, build.id))
    .run();
  return true;
}

const versioned = [rows, members, facts];

/** Incomplete intervals cannot become visible in a later generation. Remove
 * the aborted versions, then reopen their predecessors, before releasing the
 * active pointer. Every call changes at most one bounded indexed page. */
export function reclaimAbandonedReplay(
  tx: DatabaseTransaction,
  build: ReplayBuild,
) {
  const current = activeReplayBuild(tx.db, build.viewer);
  if (current?.id !== build.id || current.phase !== 'abandon') return false;
  if (reclaimWorkspace(tx, build.viewer, build.id)) return true;
  for (const table of versioned) {
    const removed = tx.db.run(sql`DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE viewer = ${build.viewer} AND from_generation = ${build.id}
      LIMIT ${replayStepRecords}
    )`).changes;
    if (removed) return true;
  }
  for (const table of [retirements, transitions])
    if (
      tx.db.run(sql`DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE viewer = ${build.viewer} AND generation = ${build.id}
      LIMIT ${replayStepRecords}
    )`).changes
    )
      return true;
  for (const table of versioned) {
    const reopened = tx.db
      .run(sql`UPDATE ${table} SET until_generation = NULL WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE viewer = ${build.viewer} AND until_generation = ${build.id}
      LIMIT ${replayStepRecords}
    )`).changes;
    if (reopened) return true;
  }
  tx.db
    .update(heads)
    .set({ activeBuild: null })
    .where(eq(heads.viewer, build.viewer))
    .run();
  tx.db.delete(builds).where(eq(builds.id, build.id)).run();
  return false;
}

function reclaimWorkspace(
  tx: DatabaseTransaction,
  viewer: string,
  build: number,
) {
  return !!tx.db.run(sql`DELETE FROM ${workspace} WHERE rowid IN (
    SELECT rowid FROM ${workspace} WHERE viewer = ${viewer} AND build <= ${build}
    LIMIT ${replayStepRecords}
  )`).changes;
}

/** SQLite snapshot readers retain the old pages until their transaction
 * ends. A running build only reads its serving base, never earlier intervals. */
export function reclaimOldReplayIntervals(
  tx: DatabaseTransaction,
  viewer: string,
) {
  const head = viewerHead(tx.db, viewer);
  if (!head?.serving) return false;
  if (reclaimWorkspace(tx, viewer, head.serving)) return true;
  for (const table of versioned) {
    if (
      tx.db.run(sql`DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE viewer = ${viewer} AND until_generation <= ${head.serving}
      LIMIT ${replayStepRecords}
    )`).changes
    )
      return true;
    if (
      head.origin &&
      tx.db.run(sql`DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE viewer = ${viewer} AND from_generation < ${head.origin}
      LIMIT ${replayStepRecords}
    )`).changes
    )
      return true;
  }
  return false;
}
