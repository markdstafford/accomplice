import { and, eq, sql } from 'drizzle-orm';
import {
  placeAccessEvidence,
  sourceActivities,
  sourceEvidence,
  sourceMessages,
  sourceWorkItems,
  type RecordIdentity,
  type RecordProjectionChange,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import { binding } from './context.js';
import { originalOwners } from './fidelity/recovery.js';
import { anchorRows, associations, type Binding } from './inputs.js';
import { missingOriginals } from './schema/lifecycle.js';

export function sourceChanged(
  database: ApplicationDatabase,
  tx: DatabaseTransaction,
  change: RecordProjectionChange,
  actions: {
    seed(tx: DatabaseTransaction): void;
    refresh(tx: DatabaseTransaction, live: Binding, address: string): void;
    fidelity(tx: DatabaseTransaction, live: Binding, address: string): void;
    signals?(tx: DatabaseTransaction, address: string): void;
    activity(tx: DatabaseTransaction, live: Binding, address: string): void;
  },
) {
  if (change.kind === 'history-finished') {
    actions.seed(tx);
    return;
  }
  const live = binding(tx.db);
  if (!live) return;
  const db = tx.db;
  const refresh = (anchors: readonly RecordIdentity[], activity: boolean) => {
    if (!anchors.length) return;
    database.beforeCommit(tx, () => {
      const current = binding(db);
      if (current?.sourceId !== live.sourceId || current.viewer !== live.viewer)
        return;
      for (const address of anchorRows(db, live.viewer, anchors))
        if (activity) actions.refresh(tx, live, address);
        else actions.fidelity(tx, live, address);
    });
  };
  if (change.kind === 'reaction-clock') {
    database.beforeCommit(tx, () => {
      const current = binding(db);
      if (current?.sourceId !== live.sourceId || current.viewer !== live.viewer)
        return;
      for (const address of anchorRows(db, live.viewer, [change.message]))
        actions.activity(tx, live, address);
    });
    return;
  }
  if (change.kind === 'message') {
    const message = db
      .select()
      .from(sourceMessages)
      .where(eq(sourceMessages.id, change.id))
      .get();
    if (!message) return;
    const targets = db
      .select()
      .from(missingOriginals)
      .where(
        and(
          eq(missingOriginals.viewer, live.viewer),
          eq(missingOriginals.sourceId, message.sourceId),
          eq(missingOriginals.nativeId, message.identifier),
        ),
      )
      .all();
    if (!targets.length) return;
    database.beforeCommit(tx, () => {
      for (const target of targets)
        for (const address of originalOwners(db, live.viewer, target))
          actions.fidelity(tx, live, address);
    });
    return;
  }
  if (change.kind === 'place-access' && change.viewer === live.viewer) {
    const { sourceId, identifier } = change.place;
    const inPlace = (
      column:
        typeof sourceWorkItems.visibility | typeof sourceActivities.visibility,
    ) =>
      sql`json_extract(${column}, '$.place.sourceId') = ${sourceId} AND json_extract(${column}, '$.place.identifier') = ${identifier} AND json_extract(${column}, '$.viewer') = ${live.viewer}`;
    const subjects = db
      .select({
        sourceId: sourceWorkItems.sourceId,
        identifier: sourceWorkItems.identifier,
      })
      .from(sourceWorkItems)
      .where(inPlace(sourceWorkItems.visibility))
      .all();
    for (const item of db
      .select({
        sourceId: sourceActivities.affectedSourceId,
        identifier: sourceActivities.affectedIdentifier,
      })
      .from(sourceActivities)
      .where(
        and(
          eq(sourceActivities.affectedKind, 'work-item'),
          inPlace(sourceActivities.visibility),
        ),
      )
      .all())
      subjects.push(item);
    const claims = [...new Set(change.scopedEvidence)];
    const scoped = claims.flatMap((id) =>
      db.select().from(sourceEvidence).where(eq(sourceEvidence.id, id)).all(),
    );
    for (const subject of subjects)
      scoped.push(...associations(db, live, undefined, subject));
    refresh(
      scoped.flatMap(({ assertion }) =>
        assertion.state === 'asserted' &&
        assertion.value.kind === 'conversation-about-work-item'
          ? [assertion.value.message]
          : [],
      ),
      true,
    );
    refresh(
      scoped.flatMap(({ assertion }) =>
        assertion.state === 'asserted' &&
        assertion.value.kind === 'expected-original'
          ? [assertion.value.message]
          : [],
      ),
      false,
    );
    const targets = db
      .select()
      .from(missingOriginals)
      .where(
        and(
          eq(missingOriginals.viewer, live.viewer),
          eq(missingOriginals.sourceId, sourceId),
          eq(missingOriginals.placeId, identifier),
        ),
      )
      .all();
    if (targets.length)
      database.beforeCommit(tx, () => {
        for (const target of targets)
          for (const address of originalOwners(db, live.viewer, target))
            actions.fidelity(tx, live, address);
      });
    return;
  }
  if (change.kind === 'evidence') {
    const before =
      change.previous &&
      db
        .select()
        .from(sourceEvidence)
        .where(eq(sourceEvidence.id, change.previous))
        .get();
    for (const { assertion, visibility } of [
      change.fact,
      ...(before ? [before] : []),
    ]) {
      if (
        visibility.viewer !== live.viewer ||
        (visibility.place &&
          !placeAccessEvidence(db, visibility.place, live.viewer)?.visible)
      )
        continue;
      if (assertion.state === 'asserted') {
        if (assertion.value.kind === 'conversation-about-work-item')
          refresh([assertion.value.message], true);
        if (assertion.value.kind === 'expected-original')
          refresh([assertion.value.message], false);
      }
    }
    return;
  }
  if (change.kind !== 'activity' && change.kind !== 'work-item') return;
  const record =
    change.kind === 'activity'
      ? db
          .select()
          .from(sourceActivities)
          .where(eq(sourceActivities.id, change.id))
          .get()
      : db
          .select()
          .from(sourceWorkItems)
          .where(eq(sourceWorkItems.id, change.id))
          .get();
  if (!record) return;
  const authorized = (visibility: typeof record.visibility | undefined) =>
    visibility?.viewer === live.viewer &&
    (!visibility.place ||
      placeAccessEvidence(db, visibility.place, live.viewer)?.visible);
  const subjects: RecordIdentity[] = [];
  if (authorized(record.visibility)) {
    if (
      'affectedKind' in record &&
      record.affectedKind === 'message' &&
      actions.signals
    ) {
      database.beforeCommit(tx, () => {
        const current = binding(db);
        if (
          current?.sourceId !== live.sourceId ||
          current.viewer !== live.viewer
        )
          return;
        for (const address of anchorRows(db, live.viewer, [
          {
            sourceId: record.affectedSourceId,
            identifier: record.affectedIdentifier,
          },
        ]))
          actions.signals?.(tx, address);
      });
    }
    if (!('affectedKind' in record)) subjects.push(record);
    else if (record.affectedKind === 'work-item')
      subjects.push({
        sourceId: record.affectedSourceId,
        identifier: record.affectedIdentifier,
      });
  }
  if (change.previousWorkItem && authorized(change.previousVisibility))
    subjects.push(change.previousWorkItem);
  if (change.kind === 'work-item' && authorized(change.previousVisibility))
    subjects.push(record);
  refresh(
    subjects.flatMap((subject) =>
      associations(db, live, undefined, subject).flatMap(
        ({ assertion, visibility }) =>
          assertion.state === 'asserted' &&
          assertion.value.kind === 'conversation-about-work-item' &&
          authorized(visibility)
            ? [assertion.value.message]
            : [],
      ),
    ),
    true,
  );
}
