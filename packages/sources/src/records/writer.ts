import { isDeepStrictEqual as equal } from 'node:util';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Enqueue, Jobs } from '@accomplice/jobs';
import { materialSourceHeld, type Properties } from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import type { z } from 'zod';
import {
  accountWriteInput,
  accountRecord,
  activityInput,
  type recordVisibility,
  compareTime,
  messageInput,
  messageRecord,
  placeAccessInput,
  placeWriteInput,
  type SourceObservation,
  type DisplaySeed,
  workItemInput,
  workItemRecord,
  type MessageVersion,
  type EmojiAnchorRequest,
  type MessageWriteInput,
  type ParsedMessageBody,
  type RecordIdentity,
  type SourceVersion,
} from './types.js';
import { slackLiveState } from '../schema/slack-live.js';
import { sourceReferences } from './references.js';
import {
  evidenceInput,
  evidenceMaterial,
  evidenceRecord,
  sourceAccountAccess,
  sourceEvidence,
  sourceEvidenceObservations,
} from './evidence.js';
import {
  sourceAccounts,
  sourceActivities,
  sourceEmoji,
  sourceMessages,
  sourceMessageBodies,
  sourceReactionOrder,
  sourceMessageThreads,
  sourcePlaceAccess,
  sourcePlaces,
  sourceStreamVersions,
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
export const streamMaterial = (
  sourceId: string,
  place: string,
  stream: string,
) =>
  `source-stream:${encodeURIComponent(sourceId)}:${encodeURIComponent(place)}:${encodeURIComponent(stream)}`;
const replyCollection = 'reply-behavior';
export const replyCollectionMaterial = (place: RecordIdentity) =>
  streamMaterial(place.sourceId, place.identifier, replyCollection);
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
  if (prior.kind === 'inferred-deleted' && next.kind !== 'deleted')
    return (observation(next) ?? 0) - prior.observation;
  if (next.kind === 'inferred-deleted' && prior.kind !== 'deleted')
    return next.observation - (observation(prior) ?? 0);
  const order = { original: 0, edited: 1, 'inferred-deleted': 2, deleted: 3 };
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
  if (!slackAccessOpen(db, key.sourceId)) return;
  return decodeMessage(
    db.select().from(sourceMessages).where(find(sourceMessages, key)).get(),
  );
}
export function readMessagePlace(
  db: ReadDatabase,
  sourceId: string,
  id: string,
): RecordIdentity | undefined {
  const row = db
    .select({ place: sourceMessages.placeId })
    .from(sourceMessages)
    .where(
      and(eq(sourceMessages.id, id), eq(sourceMessages.sourceId, sourceId)),
    )
    .get();
  return row ? { sourceId, identifier: row.place } : undefined;
}
export function readMessageById(
  db: ReadDatabase,
  sourceId: string,
  id: string,
) {
  if (!slackAccessOpen(db, sourceId)) return;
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
const storedMessageRecord = messageRecord.strip();

export function decodeMessage(
  row: typeof sourceMessages.$inferSelect | undefined,
) {
  if (!row) return undefined;
  const { placeId, parentId, ...rest } = row;
  return storedMessageRecord.parse({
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
  return (
    slackAccessOpen(db, place.sourceId) &&
    getPlaceAccess(db, place, viewer)?.visible === true
  );
}
/** Model work uses committed permission and only waits on an explicit coverage break. */
export function slackModelOpen(db: ReadDatabase, sourceId: string): boolean {
  return (
    !materialSourceHeld(db, sourceId) &&
    !db
      .select({ held: slackLiveState.held })
      .from(slackLiveState)
      .where(eq(slackLiveState.sourceId, sourceId))
      .get()?.held
  );
}

export function canReadCommittedPlace(
  db: ReadDatabase,
  place: RecordIdentity,
  viewer: string,
): boolean {
  return getPlaceAccess(db, place, viewer)?.visible === true;
}

export const monotonicMilliseconds = () =>
  Number(process.hrtime.bigint() / 1_000_000n);
export function slackAccessOpen(
  db: ReadDatabase,
  sourceId: string,
  now = Date.now(),
): boolean {
  const state = db
    .select()
    .from(slackLiveState)
    .where(eq(slackLiveState.sourceId, sourceId))
    .get();
  return slackAccessAt(state, now, monotonicMilliseconds());
}

/** Evaluate the same Slack gate for a recorded transition and a live read. */
export function slackAccessAt(
  state:
    | Pick<
        typeof slackLiveState.$inferSelect,
        'held' | 'opening' | 'confirmed' | 'confirmedMono'
      >
    | undefined,
  now: number,
  mono: number,
): boolean {
  if (!state || (!state.held && state.opening === null)) return true;
  if (state.held || state.confirmed === null || state.confirmedMono === null)
    return false;
  const elapsed = now - state.confirmed;
  const monoElapsed = mono - state.confirmedMono;
  return (
    elapsed >= 0 &&
    monoElapsed >= 0 &&
    elapsed <= 20_000 &&
    monoElapsed <= 20_000 &&
    Math.abs(elapsed - monoElapsed) <= 1000
  );
}
export function placeAccessEvidence(
  db: ReadDatabase,
  place: RecordIdentity,
  viewer: string,
) {
  return getPlaceAccess(db, place, viewer);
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
  if (!slackAccessOpen(db, subject.sourceId)) return [];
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
  if (!slackAccessOpen(db, account.sourceId)) return;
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
  if (!slackAccessOpen(db, item.sourceId)) return;
  const row = db
    .select()
    .from(sourceWorkItems)
    .where(find(sourceWorkItems, item))
    .get();
  return (
    row &&
    (!row.visibility ||
      (row.visibility.viewer === viewer &&
        (!row.visibility.place ||
          canReadPlace(db, row.visibility.place, viewer)))) && {
      record: workItemRecord.parse({
        ...row,
        visibility: row.visibility ?? undefined,
      }),
      evidence: readCurrentEvidence(db, 'work-item', item, viewer),
    }
  );
}

type ReferenceTarget = Pick<
  typeof sourceReferences.$inferSelect,
  'namespace' | 'identifier'
>;
type MessageGroupingChange = {
  identityAnchor?: RecordIdentity;
  replyContentChanged?: boolean;
  liveCreateSequence?: number;
  messageInputChanged?: boolean;
  authorKindChanged?: RecordIdentity;
  groupingPlaceChanged?: boolean;
  placementPlaceChanged?: boolean;
  removedReferences?: readonly ReferenceTarget[];
  previousAuthor?: RecordIdentity;
  previousVisibility?: z.infer<typeof recordVisibility> | undefined;
  previousWorkItem?: RecordIdentity | undefined;
};

export type RecordProjectionChange =
  | { kind: 'history-finished' }
  | { kind: 'message-body'; id: string }
  | ({ kind: Kind; id: string; change: Change } & MessageGroupingChange)
  | { kind: 'reply-collection'; place: RecordIdentity }
  | { kind: 'reaction-clock'; message: RecordIdentity }
  | {
      kind: 'source-gate';
      sourceId: string;
      held: boolean;
      validatedAt: number | null;
    }
  | {
      kind: 'place-access';
      place: RecordIdentity;
      viewer: string;
      visible: boolean;
      scopedEvidence: readonly string[];
    }
  | { kind: 'account-access'; id: string; viewer: string; visible: boolean }
  | {
      kind: 'evidence';
      id: string;
      previous: string | null;
      fact: z.output<typeof evidenceInput>;
      previousFact?: typeof sourceEvidence.$inferSelect;
    };
export class CommonRecords {
  readonly #identityAnchors = new WeakMap<
    DatabaseTransaction,
    Map<string, string | null>
  >();
  #anchors(tx: DatabaseTransaction) {
    let values = this.#identityAnchors.get(tx);
    if (!values) this.#identityAnchors.set(tx, (values = new Map()));
    return values;
  }
  #anchorKey(kind: 'account' | 'place', key: RecordIdentity) {
    return JSON.stringify([kind, key.sourceId, key.identifier]);
  }
  /** Load a bounded page of identity candidates, without creating any. */
  preloadSourceIdentities(
    tx: DatabaseTransaction,
    sourceId: string,
    kind: 'account' | 'place',
    candidates: ReadonlySet<string>,
  ) {
    const cache = this.#anchors(tx);
    const makeKey = (identifier: string) =>
      this.#anchorKey(kind, { sourceId, identifier });
    const missing = [...candidates].filter((id) => !cache.has(makeKey(id)));
    if (!missing.length) return;
    const table = kind === 'account' ? sourceAccounts : sourcePlaces;
    const found = tx.db
      .select({ id: table.id, identifier: table.identifier })
      .from(table)
      .where(
        and(
          eq(table.sourceId, sourceId),
          sql`${table.identifier} IN (SELECT value FROM json_each(${JSON.stringify(missing)}))`,
        ),
      )
      .all();
    for (const id of missing) cache.set(makeKey(id), null);
    for (const row of found) cache.set(makeKey(row.identifier), row.id);
  }
  anchorSourceIdentity(
    tx: DatabaseTransaction,
    kind: 'account' | 'place',
    key: RecordIdentity,
    now: number,
    viewer: string,
  ): string {
    return this.#atomic(tx, () => {
      const cache = this.#anchors(tx);
      const name = this.#anchorKey(kind, key);
      const cached = cache.get(name);
      if (cached) return cached;
      const input = { ...key, identityOnly: true } as const;
      const row =
        cached === null
          ? kind === 'account'
            ? this.#insertAccountAnchor(tx, key)
            : this.#insertPlaceAnchor(tx, key)
          : kind === 'account'
            ? this.account(tx, input, now)
            : this.place(tx, input, now, viewer);
      cache.set(name, row.id);
      return row.id;
    });
  }
  readonly #emojiAnchors = new WeakMap<
    DatabaseTransaction,
    Map<string, string>
  >();
  /** Place scope always comes from the owning message, not the occurrence. */
  anchorSourceEmoji(
    tx: DatabaseTransaction,
    place: RecordIdentity,
    request: EmojiAnchorRequest,
  ): string {
    return this.#atomic(tx, () => {
      let cache = this.#emojiAnchors.get(tx);
      if (!cache) this.#emojiAnchors.set(tx, (cache = new Map()));
      const { shortcode } = request;
      const workspace = request.scope === 'workspace';
      const key = JSON.stringify(
        workspace
          ? ['workspace', request.workspaceId, shortcode]
          : ['place', place.sourceId, place.identifier, shortcode],
      );
      const cached = cache.get(key);
      if (cached) return cached;

      const { id } = tx.db
        .insert(sourceEmoji)
        .values({
          id: randomUUID(),
          shortcode,
          workspaceId: workspace ? request.workspaceId : null,
          sourceId: workspace ? null : place.sourceId,
          placeIdentifier: workspace ? null : place.identifier,
        })
        .onConflictDoUpdate({
          target: workspace
            ? [sourceEmoji.workspaceId, sourceEmoji.shortcode]
            : [
                sourceEmoji.sourceId,
                sourceEmoji.placeIdentifier,
                sourceEmoji.shortcode,
              ],
          targetWhere: workspace
            ? sql`workspace_id IS NOT NULL`
            : sql`workspace_id IS NULL`,
          set: { shortcode: sql`excluded.shortcode` },
        })
        .returning({ id: sourceEmoji.id })
        .get();
      cache.set(key, id);
      return id;
    });
  }
  readonly #placeSharing = new WeakMap<
    DatabaseTransaction,
    Map<string, boolean | null>
  >();
  #sharing(tx: DatabaseTransaction) {
    let values = this.#placeSharing.get(tx);
    if (!values) this.#placeSharing.set(tx, (values = new Map()));
    return values;
  }
  #externallyShared(tx: DatabaseTransaction, place: RecordIdentity) {
    const values = this.#sharing(tx);
    const key = JSON.stringify([place.sourceId, place.identifier]);
    if (!values.has(key))
      values.set(
        key,
        tx.db
          .select({ value: sourcePlaces.externallyShared })
          .from(sourcePlaces)
          .where(find(sourcePlaces, place))
          .get()?.value ?? null,
      );
    return values.get(key)!;
  }
  readonly #originalsFetches = new WeakSet<DatabaseTransaction>();
  markOriginalsFetch(tx: DatabaseTransaction): void {
    this.#originalsFetches.add(tx);
  }
  isOriginalsFetch(tx: DatabaseTransaction): boolean {
    return this.#originalsFetches.has(tx);
  }
  readonly #reconciliationPages = new WeakSet<DatabaseTransaction>();
  isReconciliationPage(tx: DatabaseTransaction): boolean {
    return this.#reconciliationPages.has(tx);
  }
  readonly #historyPages = new WeakSet<DatabaseTransaction>();
  /** Heavy projections may batch historical messages behind a durable quiet trigger. */
  markHistoryPage(tx: DatabaseTransaction): void {
    this.#historyPages.add(tx);
  }
  isHistoryPage(tx: DatabaseTransaction): boolean {
    return this.#historyPages.has(tx);
  }

  historyFinished(tx: DatabaseTransaction): void {
    this.#project(tx, { kind: 'history-finished' });
  }
  readonly #projections: ((
    tx: DatabaseTransaction,
    change: RecordProjectionChange,
  ) => void)[] = [];
  onProjectionChange(
    project: (tx: DatabaseTransaction, change: RecordProjectionChange) => void,
  ): void {
    this.#projections.push(project);
  }
  readonly #placeHeadingObservers: ((
    tx: DatabaseTransaction,
    id: string,
  ) => void)[] = [];
  /** Observe the pre-write basis; the observer compares the final authorized name. */
  beforePlaceHeadingWrite(
    observe: (tx: DatabaseTransaction, id: string) => void,
  ) {
    this.#placeHeadingObservers.push(observe);
  }
  readonly #accountNameObservers: ((
    tx: DatabaseTransaction,
    row: Pick<
      typeof sourceAccounts.$inferSelect,
      'id' | 'sourceId' | 'identifier' | 'handle'
    >,
  ) => void)[] = [];
  beforeAccountNameWrite(
    observe: (
      tx: DatabaseTransaction,
      row: Pick<
        typeof sourceAccounts.$inferSelect,
        'id' | 'sourceId' | 'identifier' | 'handle'
      >,
    ) => void,
  ) {
    this.#accountNameObservers.push(observe);
  }
  #project(tx: DatabaseTransaction, change: RecordProjectionChange): void {
    for (const project of this.#projections) project(tx, change);
  }
  accountAccess(
    tx: DatabaseTransaction,
    id: string,
    viewer: string,
    visible: boolean,
    version: SourceVersion,
  ): void {
    this.#atomic(tx, () => {
      const key = and(
        eq(sourceAccountAccess.accountId, id),
        eq(sourceAccountAccess.viewer, viewer),
      );
      const previous = tx.db
        .select()
        .from(sourceAccountAccess)
        .where(key)
        .get();
      if (
        previous &&
        compareSourceVersion(version, previous.sourceVersion) <= 0
      )
        return;
      if (visible && !previous?.visible && this.#accountNameObservers.length) {
        const account = tx.db
          .select({
            id: sourceAccounts.id,
            sourceId: sourceAccounts.sourceId,
            identifier: sourceAccounts.identifier,
            handle: sourceAccounts.handle,
          })
          .from(sourceAccounts)
          .where(eq(sourceAccounts.id, id))
          .get();
        if (account)
          for (const observe of this.#accountNameObservers)
            observe(tx, account);
      }
      const row = { accountId: id, viewer, visible, sourceVersion: version };
      tx.db
        .insert(sourceAccountAccess)
        .values(row)
        .onConflictDoUpdate({
          target: [sourceAccountAccess.accountId, sourceAccountAccess.viewer],
          set: row,
        })
        .run();
      if (previous?.visible !== visible)
        this.#project(tx, { kind: 'account-access', id, viewer, visible });
    });
  }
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

  setSourceGate(
    tx: DatabaseTransaction,
    sourceId: string,
    held: boolean,
    validatedAt: number | null,
    validatedMono: number | null,
  ) {
    const changed = this.properties.setSourceGate(
      tx,
      sourceId,
      held,
      validatedAt,
      validatedMono,
      validatedAt === null ? null : validatedAt + 20_000,
    );
    if (changed) {
      if (!held) this.jobs.unblock(tx, 'slack-live-session:' + sourceId);
      this.#project(tx, { kind: 'source-gate', sourceId, held, validatedAt });
    }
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
    grouping?: MessageGroupingChange,
  ): void {
    tx.recordChange({
      kind: `source-${kind}.${change}`,
      subjectKind: `source-${kind}`,
      viewHints: [],
      subjectId: id,
      data: {},
    });
    this.#project(tx, { kind, id, change, ...grouping });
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
    inferred = false,
    grouping?: MessageGroupingChange,
  ): void {
    const ref = material(kind, row.id);
    this.properties.bindSourceMaterial(
      tx,
      ref,
      row.sourceId,
      place ? placeMaterial(place) : null,
    );
    if (change === 'deleted') {
      if (inferred) this.properties.materialAccessLost(tx, [ref]);
      else this.properties.materialDeleted(tx, ref);
    } else {
      this.properties.materialChanged(tx, ref, row.materialVersion);
      if (visible) this.properties.materialAccessGained(tx, [ref]);
      if (visible) this.#provenance(tx, kind, row, value, now, place);
    }
    this.#announce(tx, kind, row.id, change, grouping);
  }
  #provenance(
    tx: DatabaseTransaction,
    kind: Kind,
    row: { id: string; sourceId: string },
    value: string | null,
    now: number,
    place?: RecordIdentity,
    onlyRestore = false,
  ) {
    const item = { itemKind: `source-${kind}`, itemId: row.id };
    if (
      onlyRestore &&
      this.properties.readValue(tx.db, item, fields[kind][0]).state !==
        'pending'
    )
      return;
    const ref = material(kind, row.id);
    const support = [this.properties.captureMaterial(tx, ref, true)];
    if (place)
      support.push(
        this.properties.captureMaterial(tx, placeMaterial(place), true),
      );
    this.properties.writeSourceValue(
      tx,
      { itemKind: `source-${kind}`, itemId: row.id },
      fields[kind][0],
      value === null ? { state: 'empty' } : { state: 'set', value },
      { sourceId: row.sourceId, recordRef: ref, lastReportedAt: now },
      support,
      true,
    );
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

  /**
   * An API observation is not a live snapshot. It may fill an omission, but
   * equal provider revisions never replace fields already populated by live.
   */
  reconcileMessage(
    tx: DatabaseTransaction,
    input: MessageWriteInput,
    now: number,
    viewer: string,
  ): boolean {
    const prior = tx.db
      .select({
        row: sourceMessages,
        hasBody: sql<boolean>`CASE WHEN ${sourceMessages.text} IS NULL THEN EXISTS (
          SELECT 1 FROM ${sourceMessageBodies}
          WHERE ${sourceMessageBodies.messageId} = ${sourceMessages.id}
        ) ELSE 0 END`,
      })
      .from(sourceMessages)
      .where(find(sourceMessages, input))
      .get();
    const row = prior?.row;
    const message = { ...input };
    delete message.reactions;
    this.#reconciliationPages.add(tx);
    const version = message.sourceVersion;
    if (version.kind !== 'original' && version.kind !== 'edited') return false;
    if (row?.sourceVersion.kind === 'deleted') return false;
    if (
      !row ||
      row.sourceVersion.kind === 'inferred-deleted' ||
      (version.kind === 'edited' &&
        (row.edited === null || compareTime(version.edited, row.edited) > 0))
    ) {
      this.message(tx, message, now, viewer);
      return !row;
    }
    if (
      (version.kind === 'original' && row.edited !== null) ||
      (version.kind === 'edited' &&
        row.edited !== null &&
        compareTime(version.edited, row.edited) !== 0) ||
      (row.observation ?? 0) >= (version.observation ?? 0)
    )
      return false;
    const { markup, attachmentNames, author, parent, link, body, ...identity } =
      message;
    delete identity.threadMetadata;
    const omission = {
      ...(row.text === null && markup !== undefined ? { markup } : {}),
      ...(row.text === null && attachmentNames !== undefined
        ? { attachmentNames }
        : {}),
      ...(row.text === null && body
        ? !prior?.hasBody
          ? { body }
          : markup !== undefined || attachmentNames !== undefined
            ? // An equal provider revision may fill the legacy text/files but
              // cannot replace formatting that was already accepted.
              { body: { ...body, original: { files: body.original.files } } }
            : {}
        : {}),
      ...(row.author === null && author != null ? { author } : {}),
      ...(row.link === null && link != null ? { link } : {}),
      ...(row.parentId === null && parent != null && version.kind === 'original'
        ? { parent }
        : {}),
    };
    if (Object.keys(omission).length > 0)
      this.message(
        tx,
        { ...identity, link: row.link ?? link, ...omission },
        now,
        viewer,
      );
    return false;
  }

  message(
    tx: DatabaseTransaction,
    input: MessageWriteInput,
    now: number,
    viewer: string,
    authoritative = true,
    // Internal write outcome for exact originals; never part of MessageRecord.
    onOriginalAdmitted?: (id: string) => void,
    liveSequence?: number,
  ) {
    return this.#atomic(tx, () => {
      const { body, ...legacy } = input;
      const msg = messageInput.parse(legacy);
      const withBody = body
        ? tx.db
            .select({ row: sourceMessages, body: sourceMessageBodies })
            .from(sourceMessages)
            .leftJoin(
              sourceMessageBodies,
              eq(sourceMessageBodies.messageId, sourceMessages.id),
            )
            .where(find(sourceMessages, msg))
            .get()
        : undefined;
      const prior = body
        ? withBody?.row
        : tx.db
            .select()
            .from(sourceMessages)
            .where(find(sourceMessages, msg))
            .get();
      if (
        prior &&
        (prior.placeId !== msg.place.identifier ||
          prior.timestamp !== msg.timestamp)
      )
        throw new Error('Source message identity conflict');
      const advances =
        !prior ||
        ((prior.sourceVersion.kind !== 'inferred-deleted' ||
          authoritative ||
          msg.sourceVersion.kind === 'deleted') &&
          compareMessageVersion(msg.sourceVersion, prior.sourceVersion) > 0);
      const version = observation(msg.sourceVersion);
      const threadChanged =
        authoritative &&
        version !== null &&
        msg.threadMetadata &&
        !prior?.deleted &&
        this.#updateThread(
          tx,
          msg,
          version,
          undefined,
          msg.threadMetadata.latest,
          msg.threadMetadata.count,
          msg.threadMetadata.latest === undefined
            ? msg.sourceTime
            : Math.floor(Number(msg.threadMetadata.latest) * 1000),
        );
      const isSnapshot =
        authoritative &&
        msg.reactions !== undefined &&
        observation(msg.sourceVersion) !== null;
      const reactionSequence = observation(msg.sourceVersion) ?? 0;
      if (!advances) {
        if (threadChanged) return this.#changedThread(tx, prior!, now, viewer);
        if (
          authoritative &&
          !prior!.deleted &&
          getPlaceAccess(tx.db, msg.place, viewer)?.visible === true
        )
          this.#provenance(
            tx,
            'message',
            prior!,
            prior!.text,
            now,
            msg.place,
            true,
          );
        return decodeMessage(prior)!;
      }
      const id = prior?.id ?? randomUUID();
      const deleted =
        msg.sourceVersion.kind === 'deleted' ||
        msg.sourceVersion.kind === 'inferred-deleted';
      const originalsFetch = this.isOriginalsFetch(tx);
      if (deleted && advances) {
        tx.db
          .delete(sourceMessageThreads)
          .where(
            and(
              eq(sourceMessageThreads.sourceId, msg.sourceId),
              eq(sourceMessageThreads.identifier, msg.identifier),
            ),
          )
          .run();
        tx.db
          .delete(sourceReactionOrder)
          .where(
            and(
              eq(sourceReactionOrder.sourceId, msg.sourceId),
              eq(sourceReactionOrder.identifier, msg.identifier),
            ),
          )
          .run();
      }
      const inferred = msg.sourceVersion.kind === 'inferred-deleted';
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
        // The source identity's placement does not change on content edits
        // or deletions. A later observation may fill an omitted parent.
        parentId: prior
          ? (prior.parentId ??
            (advances && !deleted && msg.sourceVersion.kind === 'original'
              ? (msg.parent?.identifier ?? null)
              : null))
          : (msg.parent?.identifier ?? null),
        link: deleted ? null : (msg.link ?? prior?.link ?? null),
        author: deleted ? null : provided(msg.author, prior?.author, null),
        deleted,
        originalMissing: deleted
          ? false
          : (msg.originalMissing ??
            (authoritative &&
            (body ||
              (!originalsFetch &&
                (msg.markup !== undefined ||
                  msg.attachmentNames !== undefined)))
              ? false
              : (prior?.originalMissing ?? false))),
        edited:
          msg.sourceVersion.kind === 'edited'
            ? msg.sourceVersion.edited
            : (prior?.edited ?? null),
        qualifyingPost: (prior?.qualifyingPost ?? false) || !originalsFetch,
        qualifyingEdit:
          msg.sourceVersion.kind === 'edited' && !originalsFetch
            ? msg.sourceVersion.edited
            : (prior?.qualifyingEdit ?? null),
        observation: observation(msg.sourceVersion),
        text: deleted ? null : provided(msg.markup?.text, prior?.text, null),
        mentions: deleted
          ? []
          : provided(msg.markup?.mentions, prior?.mentions, []),
        links: deleted ? [] : provided(msg.markup?.links, prior?.links, []),
        reactions: deleted
          ? []
          : isSnapshot || !prior
            ? this.#reactions(
                tx,
                msg,
                msg.reactions ?? [],
                reactionSequence,
                isSnapshot,
              )
            : prior.reactions,
        attachmentNames: deleted
          ? []
          : provided(msg.attachmentNames, prior?.attachmentNames, []),
        materialVersion: prior?.materialVersion ?? 0,
      };
      const same =
        !threadChanged &&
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
      const legacyBodyChanged =
        row.text !== (prior?.text ?? null) ||
        !equal(row.attachmentNames, prior?.attachmentNames ?? []);
      const storedOriginal = withBody?.body?.evidence.original;
      const restoresOriginal =
        authoritative && (prior?.originalMissing || prior?.deleted);
      // For an unpaired row, rich fields alone don't make an unchanged
      // observation a body write. A newer edit or restoration does.
      const admittedBody =
        !deleted &&
        body &&
        (!prior ||
          legacyBodyChanged ||
          storedOriginal ||
          restoresOriginal ||
          (msg.sourceVersion.kind === 'edited' &&
            (prior.edited === null ||
              compareTime(msg.sourceVersion.edited, prior.edited) > 0)));
      let pairChanged = false;
      if (body && admittedBody) {
        const previous = storedOriginal ?? {
          ...(prior?.text != null ? { text: prior.text } : {}),
          ...(prior?.attachmentNames.length
            ? { files: prior.attachmentNames.map((name) => ({ name })) }
            : {}),
        };
        const { files, ...content } = body.original;
        const { files: priorFiles, ...priorContent } = previous;
        // A fresh content observation owns its formatting. A file-only
        // observation leaves content alone. Existing legacy fields still
        // decide the accepted text and whether file names were supplied.
        const effective: ParsedMessageBody = {
          ...(Object.keys(content).length ? content : priorContent),
          ...(row.text !== null ? { text: row.text } : {}),
          ...(files !== undefined || priorFiles !== undefined
            ? { files: provided(files, priorFiles, undefined) }
            : {}),
        };
        // Tolerant parsers can leave undefined fields on rich objects. JSON
        // drops those fields; compare the same shape we persist.
        const original = Object.keys(effective).some((key) => key !== 'text')
          ? (JSON.parse(JSON.stringify(effective)) as ParsedMessageBody)
          : effective;
        if (
          !storedOriginal ||
          legacyBodyChanged ||
          !equal(original, storedOriginal)
        ) {
          const { markdown, translation, context } = body.normalize(original, {
            messagePermalink: row.link,
            placeId: row.placeId,
            externallyShared: this.#externallyShared(tx, msg.place),
            resolveIdentity: (kind, identifier) =>
              this.anchorSourceIdentity(
                tx,
                kind,
                { sourceId: msg.sourceId, identifier },
                now,
                viewer,
              ),
            resolveEmoji: (request) =>
              this.anchorSourceEmoji(tx, msg.place, request),
          });
          const pair = {
            messageId: id,
            markdown,
            evidence: {
              revision: row.sourceVersion,
              original,
              context,
              translation,
            },
          };
          pairChanged = true;
          tx.db
            .insert(sourceMessageBodies)
            .values(pair)
            .onConflictDoUpdate({
              target: sourceMessageBodies.messageId,
              set: pair,
            })
            .run();
        }
      } else if (prior && (deleted || legacyBodyChanged)) {
        tx.db
          .delete(sourceMessageBodies)
          .where(eq(sourceMessageBodies.messageId, id))
          .run();
      }
      if (!same) {
        this.#changeReplyCollection(
          tx,
          msg.place,
          row.identifier,
          row.parentId !== null || !!prior?.parentId,
        );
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
          getPlaceAccess(tx.db, msg.place, viewer)?.visible === true,
          inferred,
          {
            ...(!prior &&
              !deleted &&
              msg.sourceVersion.kind === 'original' &&
              liveSequence !== undefined && {
                liveCreateSequence: liveSequence,
              }),
            replyContentChanged:
              !prior ||
              (msg.sourceVersion.kind === 'edited' && prior.text !== row.text),
            messageInputChanged:
              pairChanged ||
              !prior ||
              prior.text !== row.text ||
              prior.deleted !== row.deleted ||
              prior.originalMissing !== row.originalMissing ||
              prior.sourceTime !== row.sourceTime ||
              !equal(prior.author, row.author),
            removedReferences: priorRefs
              .filter(
                (previous) =>
                  !refs.some(
                    (ref) =>
                      previous.namespace === ref.namespace &&
                      previous.identifier === ref.identifier,
                  ),
              )
              .map(({ namespace, identifier }) => ({ namespace, identifier })),
            ...(prior?.author &&
              !equal(prior.author, row.author) && {
                previousAuthor: prior.author,
              }),
          },
        );
      }
      if (
        same &&
        !deleted &&
        authoritative &&
        getPlaceAccess(tx.db, msg.place, viewer)?.visible === true
      )
        this.#provenance(tx, 'message', row, row.text, now, msg.place, true);
      if (same && pairChanged) this.#project(tx, { kind: 'message-body', id });
      if (admittedBody && !row.originalMissing) onOriginalAdmitted?.(id);
      return decodeMessage(row)!;
    });
  }

  #reactions(
    tx: DatabaseTransaction,
    key: RecordIdentity,
    supplied: (typeof sourceMessages.$inferSelect)['reactions'],
    sequence: number,
    snapshot: boolean,
  ) {
    const result = new Map(
      supplied.map((r) => [r.name, { ...r, users: [...new Set(r.users)] }]),
    );
    const reported = new Map(result);
    const existing = tx.db
      .select()
      .from(sourceReactionOrder)
      .where(
        and(
          eq(sourceReactionOrder.sourceId, key.sourceId),
          eq(sourceReactionOrder.identifier, key.identifier),
        ),
      )
      .all();
    for (const marker of existing) {
      const reaction = result.get(marker.reaction);
      const users = reaction?.users ?? [];
      const contains = users.includes(marker.user);
      const original = reported.get(marker.reaction);
      const complete = !original || original.count <= original.users.length;
      if (snapshot && sequence > marker.sequence && (contains || complete)) {
        // A later complete snapshot may replace presence, but keeps event chronology.
        tx.db
          .update(sourceReactionOrder)
          .set({ present: contains, sequence })
          .where(
            and(
              eq(sourceReactionOrder.sourceId, key.sourceId),
              eq(sourceReactionOrder.identifier, key.identifier),
              eq(sourceReactionOrder.reaction, marker.reaction),
              eq(sourceReactionOrder.user, marker.user),
            ),
          )
          .run();
        continue;
      }
      if (marker.present && !contains)
        result.set(marker.reaction, {
          name: marker.reaction,
          count: Math.max(reaction?.count ?? 0, users.length + 1),
          users: [...users, marker.user],
        });
      if (!marker.present && contains)
        result.set(marker.reaction, {
          ...reaction!,
          count: Math.max(0, reaction!.count - 1, users.length - 1),
          users: users.filter((u) => u !== marker.user),
        });
    }
    return [...result.values()]
      .filter((r) => r.count > 0)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((r) => ({ ...r, users: r.users.sort() }));
  }

  #writeReactions(
    tx: DatabaseTransaction,
    prior: typeof sourceMessages.$inferSelect,
    reactions: typeof prior.reactions,
    now: number,
    viewer: string,
  ) {
    if (equal(prior.reactions, reactions)) return decodeMessage(prior)!;
    const row = {
      ...prior,
      reactions,
      materialVersion: prior.materialVersion + 1,
    };
    tx.db
      .update(sourceMessages)
      .set(row)
      .where(eq(sourceMessages.id, row.id))
      .run();
    const place = { sourceId: row.sourceId, identifier: row.placeId };
    this.#publish(
      tx,
      'message',
      row,
      row.text,
      'edited',
      now,
      place,
      getPlaceAccess(tx.db, place, viewer)?.visible === true,
    );
    return decodeMessage(row)!;
  }

  reaction(
    tx: DatabaseTransaction,
    key: RecordIdentity,
    reaction: string,
    user: string,
    revision: string,
    sequence: number,
    present: boolean,
    now: number,
    viewer: string,
  ) {
    this.#atomic(tx, () => {
      const message = tx.db
        .select()
        .from(sourceMessages)
        .where(find(sourceMessages, key))
        .get();
      if (message?.deleted) return;
      const where = and(
        eq(sourceReactionOrder.sourceId, key.sourceId),
        eq(sourceReactionOrder.identifier, key.identifier),
        eq(sourceReactionOrder.reaction, reaction),
        eq(sourceReactionOrder.user, user),
      );
      const prior = tx.db.select().from(sourceReactionOrder).where(where).get();
      const order = prior ? compareTime(revision, prior.revision) : 1;
      if (order < 0 || (order === 0 && (present || !prior?.present))) return;
      const row = { ...key, reaction, user, revision, sequence, present };
      tx.db
        .insert(sourceReactionOrder)
        .values(row)
        .onConflictDoUpdate({
          target: [
            sourceReactionOrder.sourceId,
            sourceReactionOrder.identifier,
            sourceReactionOrder.reaction,
            sourceReactionOrder.user,
          ],
          set: row,
        })
        .run();
      if (message) {
        const current = this.#writeReactions(
          tx,
          message,
          this.#reactions(tx, key, message.reactions, sequence, false),
          now,
          viewer,
        );
        // A snapshot may already contain the aggregate effect of this event.
        // The new event time qualifies, without invalidating content models.
        if (order > 0 && current.materialVersion === message.materialVersion)
          this.#project(tx, { kind: 'reaction-clock', message: key });
      }
    });
  }

  #updateThread(
    tx: DatabaseTransaction,
    key: RecordIdentity,
    sequence: number,
    revision: string | undefined,
    latest: string | undefined,
    count: number | undefined,
    activity: number,
  ) {
    const where = and(
      eq(sourceMessageThreads.sourceId, key.sourceId),
      eq(sourceMessageThreads.identifier, key.identifier),
    );
    const prior = tx.db.select().from(sourceMessageThreads).where(where).get();
    if (
      prior &&
      (revision
        ? compareTime(revision, prior.revision) <= 0
        : sequence <= prior.sequence)
    )
      return false;
    const row = {
      sourceId: key.sourceId,
      identifier: key.identifier,
      revision: revision ?? prior?.revision ?? '0.0',
      sequence,
      latest: latest ?? prior?.latest ?? null,
      count: count ?? prior?.count ?? null,
      activity: Math.max(prior?.activity ?? 0, activity),
    };
    tx.db
      .insert(sourceMessageThreads)
      .values(row)
      .onConflictDoUpdate({
        target: [
          sourceMessageThreads.sourceId,
          sourceMessageThreads.identifier,
        ],
        set: row,
      })
      .run();
    return !prior || prior.latest !== row.latest || prior.count !== row.count;
  }
  #changedThread(
    tx: DatabaseTransaction,
    message: typeof sourceMessages.$inferSelect,
    now: number,
    viewer: string,
  ) {
    const row = { ...message, materialVersion: message.materialVersion + 1 };
    tx.db
      .update(sourceMessages)
      .set({ materialVersion: row.materialVersion })
      .where(eq(sourceMessages.id, message.id))
      .run();
    const place = { sourceId: row.sourceId, identifier: row.placeId };
    this.#publish(
      tx,
      'message',
      row,
      row.text,
      'edited',
      now,
      place,
      getPlaceAccess(tx.db, place, viewer)?.visible === true,
    );
    return decodeMessage(row)!;
  }
  thread(
    tx: DatabaseTransaction,
    key: RecordIdentity,
    revision: string,
    sequence: number,
    latest: string | undefined,
    count: number | undefined,
    activity: number,
    now: number,
    viewer: string,
  ) {
    return this.#atomic(tx, () => {
      const message = tx.db
        .select()
        .from(sourceMessages)
        .where(find(sourceMessages, key))
        .get();
      if (message?.deleted) return false;
      const changed = this.#updateThread(
        tx,
        key,
        sequence,
        revision,
        latest,
        count,
        activity,
      );
      if (message && changed) this.#changedThread(tx, message, now, viewer);
      return changed;
    });
  }

  readonly #replyChanges = new WeakMap<
    DatabaseTransaction,
    Map<
      string,
      {
        place: RecordIdentity;
        threaded: boolean;
        roots: Set<string>;
      }
    >
  >();

  #changeReplyCollection(
    tx: DatabaseTransaction,
    place: RecordIdentity,
    root: string,
    threaded: boolean,
  ) {
    let places = this.#replyChanges.get(tx);
    if (!places) {
      const batch = new Map<
        string,
        { place: RecordIdentity; threaded: boolean; roots: Set<string> }
      >();
      places = batch;
      this.#replyChanges.set(tx, batch);
      this.db.beforeCommit(tx, () => {
        for (const entry of batch.values()) {
          const { sourceId, identifier } = entry.place;
          if (!entry.threaded) {
            const type = tx.db
              .select({ type: sourcePlaces.type })
              .from(sourcePlaces)
              .where(find(sourcePlaces, entry.place))
              .get()?.type;
            if (type === 'channel' || type === 'private-channel') {
              // Ordinary channel timelines cannot contribute. A known reply
              // (even deleted) makes an edited root relevant to eligibility.
              const rootWithReply = tx.db
                .select({ id: sourceMessages.id })
                .from(sourceMessages)
                .where(
                  and(
                    eq(sourceMessages.sourceId, sourceId),
                    eq(sourceMessages.placeId, identifier),
                    inArray(sourceMessages.parentId, [...entry.roots]),
                  ),
                )
                .limit(1)
                .get();
              if (!rootWithReply) continue;
            }
          }
          const changed = tx.db
            .update(sourceStreamVersions)
            .set({ version: sql`${sourceStreamVersions.version} + 1` })
            .where(
              and(
                eq(sourceStreamVersions.sourceId, sourceId),
                eq(sourceStreamVersions.place, identifier),
                eq(sourceStreamVersions.stream, replyCollection),
              ),
            )
            .returning({ version: sourceStreamVersions.version })
            .get();
          if (changed)
            this.properties.materialChanged(
              tx,
              replyCollectionMaterial(entry.place),
              changed.version,
            );
          this.#project(tx, { kind: 'reply-collection', place: entry.place });
        }
        this.#replyChanges.delete(tx);
      });
    }
    const key = JSON.stringify([place.sourceId, place.identifier]);
    const entry = places.get(key) ?? {
      place,
      threaded: false,
      roots: new Set<string>(),
    };
    entry.threaded ||= threaded;
    if (!threaded) entry.roots.add(root);
    places.set(key, entry);
  }

  /** Start keeping a place's reply collection clock once a consumer uses it. */
  watchReplyCollection(tx: DatabaseTransaction, place: RecordIdentity): string {
    const { sourceId, identifier } = place;
    const ref = replyCollectionMaterial(place);
    const inserted = tx.db
      .insert(sourceStreamVersions)
      .values({
        sourceId,
        place: identifier,
        stream: replyCollection,
        version: 1,
      })
      .onConflictDoNothing()
      .run();
    if (inserted.changes) {
      this.properties.materialChanged(tx, ref, 1);
      this.properties.materialAccessGained(tx, [ref]);
    }
    return ref;
  }

  account(
    tx: DatabaseTransaction,
    input: z.input<typeof accountWriteInput>,
    now: number,
  ) {
    return this.#atomic(tx, () => {
      const next = accountWriteInput.parse(input);
      const before = tx.db
        .select()
        .from(sourceAccounts)
        .where(find(sourceAccounts, next))
        .get();
      if ('identityOnly' in next) {
        if (before) return before;
        return this.#insertAccountAnchor(tx, next);
      }
      const displayOnly = next.observation === 'profile';
      if ((!before && !next.kind) || (displayOnly && !before))
        throw new Error(
          'An ordinary source account insert requires an observed kind',
        );
      if (
        !displayOnly &&
        before?.ordered &&
        compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0
      )
        return before;

      const stamp: SourceObservation = {
        sourceId: next.sourceId,
        observation: next.observation ?? 'connector',
        sourceVersion: next.sourceVersion,
      };
      // Dedicated display profiles are supplemental: a current response can
      // fill an omission, but it does not order or replace a directory/event fact.
      const name =
        displayOnly && (before?.name != null || before?.nameObservation)
          ? undefined
          : next.name;
      const photo =
        displayOnly && (before?.photo != null || before?.photoObservation)
          ? undefined
          : next.photo;
      const kind = displayOnly ? undefined : next.kind;
      const link = displayOnly ? undefined : next.link;
      const observed = <T>(
        value: T | undefined,
        old: T | undefined,
        prior: SourceObservation | null | undefined,
      ) =>
        value !== undefined && (value !== old || !prior)
          ? stamp
          : (prior ?? null);
      const seed = (
        value: string | null | undefined,
        prior: DisplaySeed | null | undefined,
      ) =>
        prior
          ? value === null
            ? { ...prior, value: null }
            : prior
          : value?.trim()
            ? { value: value.trim(), observation: stamp }
            : null;
      const row = {
        sourceId: next.sourceId,
        identifier: next.identifier,
        sourceVersion: displayOnly ? before!.sourceVersion : next.sourceVersion,
        ordered: !displayOnly || before!.ordered,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
        kind: kind ?? before!.kind,
        name: provided(name, before?.name, null),
        handle: provided(
          displayOnly ? undefined : next.handle,
          before?.handle,
          null,
        ),
        photo: provided(photo, before?.photo, null),
        link: provided(link, before?.link, null),
        nameSeed: seed(name, before?.nameSeed),
        photoSeed: seed(photo, before?.photoSeed),
        kindObservation: observed(kind, before?.kind, before?.kindObservation),
        nameObservation: observed(name, before?.name, before?.nameObservation),
        photoObservation: observed(
          photo,
          before?.photo,
          before?.photoObservation,
        ),
        destinationObservation:
          link === null
            ? null
            : observed(link, before?.link, before?.destinationObservation),
        homeWorkspace: provided(
          displayOnly ? undefined : next.homeWorkspace,
          before?.homeWorkspace,
          null,
        ),
        deactivated: provided(
          displayOnly ? undefined : next.deactivated,
          before?.deactivated,
          null,
        ),
      };
      const changed =
        !before ||
        !equal(row, {
          ...before,
          sourceVersion: row.sourceVersion,
          ordered: row.ordered,
        });
      if (displayOnly && !changed) return before!;
      if (changed) row.materialVersion++;
      if (
        (before?.name ?? null) !== row.name ||
        (before?.handle ?? null) !== row.handle
      )
        for (const observe of this.#accountNameObservers)
          observe(tx, before ?? { ...row, handle: null });
      tx.db
        .insert(sourceAccounts)
        .values(row)
        .onConflictDoUpdate({ target: sourceAccounts.id, set: row })
        .run();
      this.#identityAnchors
        .get(tx)
        ?.set(this.#anchorKey('account', row), row.id);
      if (changed)
        this.#publish(
          tx,
          'account',
          row,
          row.name,
          before ? 'edited' : 'new',
          now,
          undefined,
          true,
          false,
          before && before.kind !== row.kind
            ? {
                authorKindChanged: {
                  sourceId: row.sourceId,
                  identifier: row.identifier,
                },
              }
            : undefined,
        );
      return row;
    });
  }

  #insertAccountAnchor(tx: DatabaseTransaction, key: RecordIdentity) {
    const { sourceId, identifier } = key;
    const row = tx.db
      .insert(sourceAccounts)
      .values({
        sourceId,
        identifier,
        id: randomUUID(),
        kind: 'unknown',
        ordered: false,
        // The non-null version column predates anchors; ordered controls comparison.
        sourceVersion: { kind: 'immutable' },
        materialVersion: 1,
      })
      .returning()
      .get();
    this.#identityAnchors.get(tx)?.set(this.#anchorKey('account', row), row.id);
    const ref = material('account', row.id);
    this.properties.bindSourceMaterial(tx, ref, row.sourceId);
    this.properties.materialChanged(tx, ref, row.materialVersion);
    this.properties.materialAccessGained(tx, [ref]);
    this.#announce(tx, 'account', row.id, 'new', {
      identityAnchor: { sourceId, identifier },
    });
    return row;
  }

  #insertPlaceAnchor(tx: DatabaseTransaction, key: RecordIdentity) {
    const { sourceId, identifier } = key;
    const row = tx.db
      .insert(sourcePlaces)
      .values({
        sourceId,
        identifier,
        id: randomUUID(),
        type: 'unknown',
        ordered: false,
        referenceOnly: true,
        sourceVersion: { kind: 'immutable' },
        materialVersion: 1,
      })
      .returning()
      .get();
    this.#identityAnchors.get(tx)?.set(this.#anchorKey('place', row), row.id);
    this.#sharing(tx).set(JSON.stringify([sourceId, identifier]), null);
    return row;
  }

  place(
    tx: DatabaseTransaction,
    input: z.input<typeof placeWriteInput>,
    now: number,
    viewer: string,
  ) {
    return this.#atomic(tx, () => {
      const next = placeWriteInput.parse(input);
      const before = tx.db
        .select()
        .from(sourcePlaces)
        .where(find(sourcePlaces, next))
        .get();
      const sharing = this.#sharing(tx);
      const sharingKey = JSON.stringify([next.sourceId, next.identifier]);
      sharing.set(sharingKey, before?.externallyShared ?? null);
      if ('identityOnly' in next) {
        if (before) return before;
        return this.#insertPlaceAnchor(tx, next);
      }
      if (
        before?.removed ||
        (!next.removed &&
          before?.ordered &&
          compareSourceVersion(next.sourceVersion, before.sourceVersion) <= 0)
      )
        return before;
      const type =
        next.removed && before
          ? before.type
          : 'type' in next
            ? next.type
            : 'unknown';
      const link = next.removed
        ? null
        : provided(next.link, before?.link, null);
      const row = {
        sourceId: next.sourceId,
        identifier: next.identifier,
        sourceVersion: next.sourceVersion,
        ordered: true,
        id: before?.id ?? randomUUID(),
        materialVersion: before?.materialVersion ?? 0,
        type,
        referenceOnly:
          type === 'unknown' ||
          (!!next.removed && before?.referenceOnly === true),
        link,
        destinationObservation:
          link === null
            ? null
            : next.link !== undefined &&
                (before?.link !== link || !before.destinationObservation)
              ? ({
                  sourceId: next.sourceId,
                  observation: next.observation ?? 'connector',
                  sourceVersion: next.sourceVersion,
                } satisfies SourceObservation)
              : (before?.destinationObservation ?? null),
        name: next.removed ? null : provided(next.name, before?.name, null),
        dmPeer:
          type === 'dm' && !next.removed
            ? provided(next.dmPeer, before?.dmPeer, null)
            : null,
        archived: next.archived ?? before?.archived ?? false,
        removed: next.removed ?? before?.removed ?? false,
        externallyShared:
          ('externallyShared' in next ? next.externallyShared : undefined) ??
          before?.externallyShared ??
          null,
      };
      const changed =
        !before ||
        !equal(row, {
          ...before,
          sourceVersion: row.sourceVersion,
          externallyShared: row.externallyShared,
        });
      if (changed) row.materialVersion++;
      if (
        before?.name !== row.name ||
        before?.type !== row.type ||
        before?.dmPeer !== row.dmPeer ||
        before?.removed !== row.removed
      )
        for (const observe of this.#placeHeadingObservers) observe(tx, row.id);
      tx.db
        .insert(sourcePlaces)
        .values(row)
        .onConflictDoUpdate({ target: sourcePlaces.id, set: row })
        .run();
      sharing.set(sharingKey, row.externallyShared);
      this.#identityAnchors.get(tx)?.set(this.#anchorKey('place', row), row.id);
      if (changed)
        this.#publish(
          tx,
          'place',
          row,
          row.name,
          row.removed ? 'deleted' : before ? 'edited' : 'new',
          now,
          next,
          getPlaceAccess(tx.db, next, viewer)?.visible === true,
          false,
          {
            placementPlaceChanged:
              !before ||
              before.type !== row.type ||
              before.referenceOnly !== row.referenceOnly ||
              before.removed !== row.removed,
            groupingPlaceChanged:
              !before ||
              before.type !== row.type ||
              before.removed !== row.removed ||
              (row.type !== 'dm' &&
                row.type !== 'group-dm' &&
                before.name !== row.name),
          },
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
      const stored =
        before?.visible !== visible
          ? tx.db
              .select()
              .from(sourcePlaces)
              .where(find(sourcePlaces, place))
              .get()
          : undefined;
      if (visible && !before?.visible && stored)
        for (const observe of this.#placeHeadingObservers)
          observe(tx, stored.id);
      const row = {
        sourceId: place.sourceId,
        place: place.identifier,
        viewer,
        visible,
        epoch: (before?.epoch ?? 0) + (before?.visible === visible ? 0 : 1),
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
      this.properties.bindSourceMaterial(tx, ref, place.sourceId);
      const scoped = tx.db
        .select({ id: sourceEvidence.id, assertion: sourceEvidence.assertion })
        .from(sourceEvidence)
        .where(
          and(
            sql`json_extract(${sourceEvidence.visibility}, '$.place.sourceId') = ${place.sourceId}`,
            sql`json_extract(${sourceEvidence.visibility}, '$.place.identifier') = ${place.identifier}`,
            sql`json_extract(${sourceEvidence.visibility}, '$.viewer') = ${viewer}`,
            eq(sourceEvidence.current, true),
          ),
        )
        .all()
        .filter((fact) => fact.assertion.state === 'asserted')
        .map((fact) => fact.id);
      const materials = scoped.map(evidenceMaterial);
      if (visible) {
        const matching = (
          visibility:
            | typeof sourceActivities.visibility
            | typeof sourceWorkItems.visibility,
        ) => sql`
          json_extract(${visibility}, '$.place.sourceId') = ${place.sourceId} AND
          json_extract(${visibility}, '$.place.identifier') = ${place.identifier} AND
          json_extract(${visibility}, '$.viewer') = ${viewer}`;
        const scopedItems = tx.db
          .select({ id: sourceWorkItems.id })
          .from(sourceWorkItems)
          .where(matching(sourceWorkItems.visibility))
          .all();
        const scopedEvents = tx.db
          .select({ id: sourceActivities.id })
          .from(sourceActivities)
          .where(matching(sourceActivities.visibility))
          .all();
        this.properties.materialAccessGained(tx, [
          ref,
          ...materials,
          ...scopedItems.map(({ id }) => material('work-item', id)),
          ...scopedEvents.map(({ id }) => material('activity', id)),
        ]);
        for (const evidence of materials)
          this.properties.materialChanged(tx, evidence, 1);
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
        this.properties.materialAccessLost(tx, [ref, ...materials]);
        if (stored) this.#announce(tx, 'place', stored.id, 'access-changed');
      }
      this.#project(tx, {
        kind: 'place-access',
        place,
        viewer,
        visible,
        scopedEvidence: scoped,
      });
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
        visibility: next.visibility ?? before?.visibility ?? null,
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
      const place =
        next.affectedKind === 'place' ? affected : row.visibility?.place;
      if (
        changed &&
        before?.visibility &&
        !equal(row.visibility, before.visibility)
      )
        this.properties.materialAccessLost(tx, [material('activity', row.id)]);
      if (changed)
        this.#publish(
          tx,
          'activity',
          row,
          row.type,
          before ? 'edited' : 'new',
          now,
          place,
          (!row.visibility || row.visibility.viewer === viewer) &&
            (!place || canReadPlace(tx.db, place, viewer)),
          false,
          {
            previousVisibility: before?.visibility ?? undefined,
            previousWorkItem:
              before?.affectedKind === 'work-item'
                ? {
                    sourceId: before.affectedSourceId,
                    identifier: before.affectedIdentifier,
                  }
                : undefined,
          },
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
        visibility: next.visibility ?? before?.visibility ?? null,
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
      if (
        changed &&
        before?.visibility &&
        !equal(row.visibility, before.visibility)
      )
        this.properties.materialAccessLost(tx, [material('work-item', row.id)]);
      if (changed)
        this.#publish(
          tx,
          'work-item',
          row,
          row.title,
          before ? 'edited' : 'new',
          now,
          row.visibility?.place,
          !row.visibility?.place ||
            canReadPlace(tx.db, row.visibility.place, row.visibility.viewer),
          false,
          { previousVisibility: before?.visibility ?? undefined },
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
      if (before) {
        const seen = tx.db
          .select()
          .from(sourceEvidenceObservations)
          .where(eq(sourceEvidenceObservations.evidenceId, before.id))
          .get();
        if (
          compareSourceVersion(
            next.sourceVersion,
            seen?.version ?? before.sourceVersion,
          ) <= 0
        )
          return;
        const stable = (assertion: typeof next.assertion) => {
          if (assertion.state === 'asserted' && 'at' in assertion.value) {
            return { ...assertion, value: { ...assertion.value, at: 0 } };
          }
          return assertion;
        };
        if (
          equal(stable(next.assertion), stable(before.assertion)) &&
          equal(next.visibility, before.visibility)
        ) {
          tx.db
            .insert(sourceEvidenceObservations)
            .values({ evidenceId: before.id, version: next.sourceVersion })
            .onConflictDoUpdate({
              target: sourceEvidenceObservations.evidenceId,
              set: { version: next.sourceVersion },
            })
            .run();
          return;
        }
        this.properties.materialAccessLost(tx, [evidenceMaterial(before.id)]);
      }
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
      if (next.assertion.state === 'asserted') {
        if (
          next.assertion.value.kind === 'conversation-about-work-item' ||
          next.assertion.value.kind === 'expected-original' ||
          next.assertion.value.kind === 'topic-grouping' ||
          next.assertion.value.kind === 'work-item-discussion' ||
          next.assertion.value.kind === 'resolved-work-item-reference' ||
          next.assertion.value.kind === 'work-item-topic-link'
        )
          this.properties.bindSourceMaterial(
            tx,
            evidenceMaterial(id),
            next.sourceId,
            next.visibility.place ? placeMaterial(next.visibility.place) : null,
          );
        this.properties.materialChanged(tx, evidenceMaterial(id), 1);
        if (
          !next.visibility.place ||
          canReadPlace(tx.db, next.visibility.place, next.visibility.viewer)
        )
          this.properties.materialAccessGained(tx, [evidenceMaterial(id)]);
      }
      tx.recordChange({
        kind: 'source-evidence.changed',
        subjectKind: 'source-evidence',
        viewHints: [],
        subjectId: id,
        data: {},
      });
      this.#project(tx, {
        kind: 'evidence',
        id,
        previous: before?.id ?? null,
        fact: { ...next, subject },
        ...(before && { previousFact: before }),
      });
    });
  }
}
