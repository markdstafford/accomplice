import { isDeepStrictEqual as equal } from 'node:util';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Enqueue, Jobs } from '@accomplice/jobs';
import type { Properties } from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import type { z } from 'zod';
import {
  accountInput,
  accountRecord,
  activityInput,
  compareTime,
  messageInput,
  messageRecord,
  placeAccessInput,
  placeInput,
  workItemInput,
  workItemRecord,
  type MessageVersion,
  type RecordIdentity,
  type SourceVersion,
} from './types.js';
import { sourceReferences } from './references.js';
import { evidenceInput, evidenceRecord, sourceEvidence } from './evidence.js';
import {
  sourceAccounts,
  sourceActivities,
  sourceMessages,
  sourcePlaceAccess,
  sourcePlaces,
  sourceWorkItems,
} from './tables.js';

type Kind = 'account' | 'place' | 'message' | 'activity' | 'work-item';
type Change = 'new' | 'edited' | 'deleted' | 'access-changed';
const fields = {
  account: ['name', 'text'],
  place: ['name', 'text'],
  message: ['text', 'text'],
  activity: ['type', 'text'],
  'work-item': ['title', 'text'],
} as const;
const kinds = ['account', 'place', 'message', 'activity', 'work-item'] as const;
const changes = ['new', 'edited', 'deleted', 'access-changed'] as const;
const material = (kind: Kind, id: string) => `source-${kind}:${id}`;
export const placeMaterial = (place: RecordIdentity) =>
  `source-place-access:${encodeURIComponent(place.sourceId)}:${encodeURIComponent(place.identifier)}`;
const observation = (v: MessageVersion) =>
  'observation' in v ? (v.observation ?? null) : null;
const provided = <T>(
  next: T | undefined,
  prior: T | undefined,
  fallback: T,
): T => (next === undefined ? (prior === undefined ? fallback : prior) : next);
const find = (
  table:
    | typeof sourceAccounts
    | typeof sourcePlaces
    | typeof sourceMessages
    | typeof sourceWorkItems
    | typeof sourceActivities,
  key: RecordIdentity,
) =>
  and(eq(table.sourceId, key.sourceId), eq(table.identifier, key.identifier));

export function compareSourceVersion(
  next: SourceVersion,
  prior: SourceVersion,
): number {
  if (next.kind === 'immutable' || prior.kind === 'immutable') return 0;
  if (next.kind === 'revision')
    return prior.kind === 'revision'
      ? compareTime(next.revision, prior.revision)
      : 1;
  return prior.kind === 'snapshot'
    ? Math.sign(next.sequence - prior.sequence)
    : -1;
}
export function compareMessageVersion(
  next: MessageVersion,
  prior: MessageVersion,
): number {
  const order = { original: 0, edited: 1, deleted: 2 };
  const revision = order[next.kind] - order[prior.kind];
  if (revision) return revision;
  if (next.kind === 'deleted') return 0;
  if (next.kind === 'edited' && prior.kind === 'edited') {
    const edit = compareTime(next.edited, prior.edited);
    if (edit) return edit;
  }
  return (observation(next) ?? 0) - (observation(prior) ?? 0);
}

export function readMessage(db: ReadDatabase, key: RecordIdentity) {
  return decodeMessage(
    db.select().from(sourceMessages).where(find(sourceMessages, key)).get(),
  );
}
export function readMessageById(
  db: ReadDatabase,
  sourceId: string,
  id: string,
) {
  return decodeMessage(
    db
      .select()
      .from(sourceMessages)
      .where(
        and(eq(sourceMessages.id, id), eq(sourceMessages.sourceId, sourceId)),
      )
      .get(),
  );
}
export function decodeMessage(
  row: typeof sourceMessages.$inferSelect | undefined,
) {
  if (!row) return undefined;
  const { placeId, parentId, ...rest } = row;
  return messageRecord.parse({
    ...rest,
    place: { sourceId: row.sourceId, identifier: placeId },
    parent:
      parentId === null
        ? null
        : { sourceId: row.sourceId, identifier: parentId },
  });
}
export function canReadPlace(
  db: ReadDatabase,
  place: RecordIdentity,
  viewer: string,
): boolean {
  return getPlaceAccess(db, place, viewer)?.visible === true;
}
function getPlaceAccess(
  db: ReadDatabase,
  place: RecordIdentity,
  viewer: string,
) {
  return db
    .select()
    .from(sourcePlaceAccess)
    .where(
      and(
        eq(sourcePlaceAccess.sourceId, place.sourceId),
        eq(sourcePlaceAccess.place, place.identifier),
        eq(sourcePlaceAccess.viewer, viewer),
      ),
    )
    .get();
}
export function readCurrentEvidence(
  db: ReadDatabase,
  subjectKind: 'account' | 'work-item',
  subject: RecordIdentity,
  viewer: string,
) {
  return db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.subjectSourceId, subject.sourceId),
        eq(sourceEvidence.subjectIdentifier, subject.identifier),
        eq(sourceEvidence.subjectKind, subjectKind),
        eq(sourceEvidence.current, true),
      ),
    )
    .all()
    .filter(
      (e) =>
        e.assertion.state === 'asserted' &&
        e.visibility.viewer === viewer &&
        (!e.visibility.place || canReadPlace(db, e.visibility.place, viewer)),
    )
    .map(({ subjectSourceId, subjectIdentifier, ...e }) =>
      evidenceRecord.parse({
        ...e,
        subject: { sourceId: subjectSourceId, identifier: subjectIdentifier },
      }),
    );
}

// Call these from an authorized subject snapshot. Evidence is filtered by the
// same viewer and current place visibility, never by historical versions.
export function readAccountWithEvidence(
  db: ReadDatabase,
  account: RecordIdentity,
  viewer: string,
) {
  const row = db
    .select()
    .from(sourceAccounts)
    .where(find(sourceAccounts, account))
    .get();
  return (
    row && {
      record: accountRecord.parse(row),
      evidence: readCurrentEvidence(db, 'account', account, viewer),
    }
  );
}
export function readWorkItemWithEvidence(
  db: ReadDatabase,
  item: RecordIdentity,
  viewer: string,
) {
  const row = db
    .select()
    .from(sourceWorkItems)
    .where(find(sourceWorkItems, item))
    .get();
  return (
    row && {
      record: workItemRecord.parse(row),
      evidence: readCurrentEvidence(db, 'work-item', item, viewer),
    }
  );
}

export class CommonRecords {
  readonly #followers = new Map<
    Kind,
    ((id: string, change: Change) => Enqueue | undefined)[]
  >();
  constructor(
    private readonly db: ApplicationDatabase,
    private readonly properties: Properties,
    private readonly jobs: Jobs,
  ) {
    for (const kind of kinds) {
      const itemKind = `source-${kind}`;
      properties.registerItemKind(itemKind, ({ itemId }) =>
        material(kind, itemId),
      );
      const [name, valueKind] = fields[kind];
      properties.defineProperty({
        itemKind,
        name,
        kind: valueKind,
        origin: 'source',
        scope: 'shared',
      });
      for (const change of changes)
        db.changeLog.registerKind(`source-${kind}.${change}`, {});
    }
    db.changeLog.registerKind('source-evidence.changed', {});
  }

  onChange(
    kind: Kind,
    follow: (id: string, change: Change) => Enqueue | undefined,
  ): void {
    const followers = this.#followers.get(kind) ?? [];
    this.#followers.set(kind, [...followers, follow]);
  }
  #announce(
    tx: DatabaseTransaction,
    kind: Kind,
    id: string,
    change: Change,
  ): void {
    tx.recordChange({
      kind: `source-${kind}.${change}`,
      subjectKind: `source-${kind}`,
      subjectId: id,
      data: {},
    });
    for (const follow of this.#followers.get(kind) ?? []) {
      const job = follow(id, change);
      if (job) this.jobs.enqueue(tx, job);
    }
  }
  #publish(
    tx: DatabaseTransaction,
    kind: Kind,
    row: { id: string; sourceId: string; materialVersion: number },
    value: string | null,
    change: Change,
    now: number,
    place?: RecordIdentity,
    visible = true,
  ): void {
    const ref = material(kind, row.id);
    if (change === 'deleted') this.properties.materialDeleted(tx, ref);
    else {
      this.properties.materialChanged(tx, ref, row.materialVersion);
      if (visible) this.properties.materialAccessGained(tx, [ref]);
      if (visible) {
        const support = [this.properties.captureMaterial(tx, ref)];
        if (place)
          support.push(
            this.properties.captureMaterial(tx, placeMaterial(place)),
          );
        this.properties.writeSourceValue(
          tx,
          { itemKind: `source-${kind}`, itemId: row.id },
          fields[kind][0],
          value === null ? { state: 'empty' } : { state: 'set', value },
          { sourceId: row.sourceId, recordRef: ref, lastReportedAt: now },
          support,
        );
      }
    }
    this.#announce(tx, kind, row.id, change);
  }
  #atomic<T>(tx: DatabaseTransaction, work: () => T): T {
    this.db.requireTransaction(tx);
    try {
      return work();
    } catch (error) {
      this.db.markRollbackOnly(tx);
      throw error;
    }
  }

  message(
    tx: DatabaseTransaction,
    input: z.input<typeof messageInput>,
    now: number,
    viewer: string,
  ) {
    return this.#atomic(tx, () => {
      const msg = messageInput.parse(input);
      const prior = tx.db
        .select()
        .from(sourceMessages)
        .where(find(sourceMessages, msg))
        .get();
      if (
        prior &&
        compareMessageVersion(msg.sourceVersion, prior.sourceVersion) <= 0
      )
        return decodeMessage(prior)!;
      if (
        prior &&
        (prior.placeId !== msg.place.identifier ||
          prior.timestamp !== msg.timestamp)
      )
        throw new Error('Source message identity conflict');
      const id = prior?.id ?? randomUUID();
      const deleted = msg.sourceVersion.kind === 'deleted';
      const priorRefs = prior
        ? tx.db
            .select()
            .from(sourceReferences)
            .where(eq(sourceReferences.messageId, id))
            .orderBy(sourceReferences.position)
            .all()
        : [];
      const refs = deleted
        ? []
        : (msg.markup?.references
            .map((ref) => ({ messageId: id, ...ref }))
            .sort((a, b) => a.position - b.position) ?? priorRefs);
      const row = {
        id,
        sourceId: msg.sourceId,
        identifier: msg.identifier,
        sourceVersion: msg.sourceVersion,
        placeId: msg.place.identifier,
        timestamp: msg.timestamp,
        sourceTime: msg.sourceTime,
        parentId: provided(
          msg.parent === undefined
            ? undefined
            : (msg.parent?.identifier ?? null),
          prior?.parentId,
          null,
        ),
        link: msg.link ?? prior?.link ?? null,
        author: provided(msg.author, prior?.author, null),
        deleted,
        edited:
          msg.sourceVersion.kind === 'edited'
            ? msg.sourceVersion.edited
            : (prior?.edited ?? null),
        observation: observation(msg.sourceVersion),
        text: deleted ? null : provided(msg.markup?.text, prior?.text, null),
        mentions: deleted
          ? []
          : provided(msg.markup?.mentions, prior?.mentions, []),
        links: deleted ? [] : provided(msg.markup?.links, prior?.links, []),
        reactions: deleted ? [] : provided(msg.reactions, prior?.reactions, []),
        attachmentNames: deleted
          ? []
          : provided(msg.attachmentNames, prior?.attachmentNames, []),
        materialVersion: prior?.materialVersion ?? 0,
      };
      const same =
        prior &&
        equal(row, {
          ...prior,
          sourceVersion: row.sourceVersion,
          observation: row.observation,
        }) &&
        equal(refs, priorRefs);
      if (!same) row.materialVersion++;
      tx.db
        .insert(sourceMessages)
        .values(row)
        .onConflictDoUpdate({ target: sourceMessages.id, set: row })
        .run();
      if (!same) {
        if (!equal(refs, priorRefs)) {
          tx.db
            .delete(sourceReferences)
            .where(eq(sourceReferences.messageId, id))
            .run();
          if (refs.length) tx.db.insert(sourceReferences).values(refs).run();
        }
        this.#publish(
          tx,
          'message',
          row,
          row.text,
          deleted ? 'deleted' : prior ? 'edited' : 'new',
          now,
          msg.place,
          canReadPlace(tx.db, msg.place, viewer),
        );
      }
      return decodeMessage(row)!;
    });
  }

  account(
    tx: DatabaseTransaction,
    input: z.input<typeof accountInput>,
    now: number,
  ) {
    return this.#atomic(tx, () => {
      const next = accountInput.parse(input);
      const before = tx.db
        .select()
        .from(sourceAccounts)
        .where(find(sourceAccounts, next))
        .get();
      if (
        before &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return before;
      const row = {
        ...next,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
        name: provided(next.name, before?.name, null),
        handle: provided(next.handle, before?.handle, null),
        homeWorkspace: provided(
          next.homeWorkspace,
          before?.homeWorkspace,
          null,
        ),
        deactivated: provided(next.deactivated, before?.deactivated, null),
      };
      const changed =
        !before || !equal(row, { ...before, sourceVersion: row.sourceVersion });
      if (changed) row.materialVersion++;
      tx.db
        .insert(sourceAccounts)
        .values(row)
        .onConflictDoUpdate({ target: sourceAccounts.id, set: row })
        .run();
      if (changed)
        this.#publish(
          tx,
          'account',
          row,
          row.name,
          before ? 'edited' : 'new',
          now,
        );
      return row;
    });
  }

  place(
    tx: DatabaseTransaction,
    input: z.input<typeof placeInput>,
    now: number,
    viewer: string,
  ) {
    return this.#atomic(tx, () => {
      const next = placeInput.parse(input);
      const before = tx.db
        .select()
        .from(sourcePlaces)
        .where(find(sourcePlaces, next))
        .get();
      if (
        before &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return before;
      const row = {
        ...next,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
        name: provided(next.name, before?.name, null),
      };
      const changed =
        !before || !equal(row, { ...before, sourceVersion: row.sourceVersion });
      if (changed) row.materialVersion++;
      tx.db
        .insert(sourcePlaces)
        .values(row)
        .onConflictDoUpdate({ target: sourcePlaces.id, set: row })
        .run();
      if (changed)
        this.#publish(
          tx,
          'place',
          row,
          row.name,
          before ? 'edited' : 'new',
          now,
          next,
          canReadPlace(tx.db, next, viewer),
        );
      return row;
    });
  }

  access(
    tx: DatabaseTransaction,
    input: z.input<typeof placeAccessInput>,
    now: number,
  ): void {
    this.#atomic(tx, () => {
      const { place, viewer, visible, sourceVersion } =
        placeAccessInput.parse(input);
      const before = getPlaceAccess(tx.db, place, viewer);
      if (
        before &&
        compareSourceVersion(sourceVersion, before.sourceVersion) <= 0
      )
        return;
      const row = {
        sourceId: place.sourceId,
        place: place.identifier,
        viewer,
        visible,
        sourceVersion,
      };
      tx.db
        .insert(sourcePlaceAccess)
        .values(row)
        .onConflictDoUpdate({
          target: [
            sourcePlaceAccess.sourceId,
            sourcePlaceAccess.place,
            sourcePlaceAccess.viewer,
          ],
          set: row,
        })
        .run();
      if (before?.visible === visible) return;
      const ref = placeMaterial(place);
      const stored = tx.db
        .select()
        .from(sourcePlaces)
        .where(find(sourcePlaces, place))
        .get();
      if (visible) {
        this.properties.materialAccessGained(tx, [ref]);
        // The permission epoch, not content snapshots, orders loss and regain.
        this.properties.materialChanged(tx, ref, 1);
        if (stored)
          this.#publish(
            tx,
            'place',
            stored,
            stored.name,
            'access-changed',
            now,
            place,
          );
      } else {
        this.properties.materialAccessLost(tx, [ref]);
        if (stored) this.#announce(tx, 'place', stored.id, 'access-changed');
      }
    });
  }

  activity(
    tx: DatabaseTransaction,
    input: z.input<typeof activityInput>,
    now: number,
    viewer: string,
  ): void {
    this.#atomic(tx, () => {
      const { affected, ...next } = activityInput.parse(input);
      const before = tx.db
        .select()
        .from(sourceActivities)
        .where(find(sourceActivities, next))
        .get();
      if (
        before &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return;
      const row = {
        ...next,
        affectedSourceId: affected.sourceId,
        affectedIdentifier: affected.identifier,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
      };
      const changed =
        !before || !equal(row, { ...before, sourceVersion: row.sourceVersion });
      if (changed) row.materialVersion++;
      tx.db
        .insert(sourceActivities)
        .values(row)
        .onConflictDoUpdate({ target: sourceActivities.id, set: row })
        .run();
      const place = next.affectedKind === 'place' ? affected : undefined;
      if (changed)
        this.#publish(
          tx,
          'activity',
          row,
          row.type,
          before ? 'edited' : 'new',
          now,
          place,
          !place || canReadPlace(tx.db, place, viewer),
        );
    });
  }

  workItem(
    tx: DatabaseTransaction,
    input: z.input<typeof workItemInput>,
    now: number,
  ): void {
    this.#atomic(tx, () => {
      const next = workItemInput.parse(input);
      const before = tx.db
        .select()
        .from(sourceWorkItems)
        .where(find(sourceWorkItems, next))
        .get();
      if (
        before &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return;
      const row = {
        ...next,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
      };
      const changed =
        !before || !equal(row, { ...before, sourceVersion: row.sourceVersion });
      if (changed) row.materialVersion++;
      tx.db
        .insert(sourceWorkItems)
        .values(row)
        .onConflictDoUpdate({ target: sourceWorkItems.id, set: row })
        .run();
      if (changed)
        this.#publish(
          tx,
          'work-item',
          row,
          row.title,
          before ? 'edited' : 'new',
          now,
        );
    });
  }

  evidence(
    tx: DatabaseTransaction,
    input: z.input<typeof evidenceInput>,
  ): void {
    this.#atomic(tx, () => {
      const { subject, ...next } = evidenceInput.parse(input);
      const key = and(
        eq(sourceEvidence.subjectSourceId, subject.sourceId),
        eq(sourceEvidence.subjectIdentifier, subject.identifier),
        eq(sourceEvidence.subjectKind, next.subjectKind),
        eq(sourceEvidence.sourceId, next.sourceId),
        eq(sourceEvidence.factKey, next.factKey),
        eq(sourceEvidence.current, true),
      );
      const before = tx.db.select().from(sourceEvidence).where(key).get();
      if (
        before &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return;
      const id = randomUUID();
      tx.db.update(sourceEvidence).set({ current: false }).where(key).run();
      tx.db
        .insert(sourceEvidence)
        .values({
          ...next,
          id,
          subjectSourceId: subject.sourceId,
          subjectIdentifier: subject.identifier,
          current: true,
        })
        .run();
      if (
        !before ||
        !equal(next.assertion, before.assertion) ||
        !equal(next.visibility, before.visibility)
      )
        tx.recordChange({
          kind: 'source-evidence.changed',
          subjectKind: 'source-evidence',
          subjectId: id,
          data: {},
        });
    });
  }
}
