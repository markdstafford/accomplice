import { and, count, eq, asc, gt, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { blocked, type Jobs } from '@accomplice/jobs';
import {
  readLogEntry,
  readLogHead,
  readLogRange,
  readViewReadFence,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import type { ItemRef } from '@accomplice/properties';
import {
  viewDefinition,
  type ViewDefinition,
  type ViewPatch,
} from '@accomplice/contract';
import { builtinDefinition, builtinKeys, type Catalog } from './catalog.js';
import { definitionSchema } from './model.js';
import { member, type ViewReadPort } from './membership.js';
import {
  groupId,
  groupingBasis,
  groupItems,
  nextLocalDay,
} from './grouping.js';
import { order } from './order.js';
import {
  dirtyViewRefs,
  membership,
  projectionState,
  viewGroups,
  viewGroupMembership,
  views,
} from './schema/views.js';

export const viewOwner = 'local';
export const viewIds = builtinKeys.map(
  (key) => builtinDefinition(viewOwner, key).id,
);
export const viewChange = 'views.changed';
export const viewFence = 'views.fenced';
export const viewGroupsChanged = 'views.groups-changed';
export const viewAccessLost = 'views.access-lost';
export const topologyChange = 'views.topology';
const jobType = 'views.reconcile';
const boundary = 'views.calendar';
const start = 'start';
const prefixPending = 'views.prefix-pending';
const prefixSettled = 'views.prefix-settled';
const prefixSuperseded = 'views.prefix-superseded';
const privateSubject = 'view-handoff';
// Reserved keys in the existing dirty queue, never item refs or job payloads.
const groupInputPrefix = '@groups:';
const allGroups = '*';

function inputToken(db: ReadDatabase) {
  const rows = db
    .select({ id: projectionState.viewId, input: projectionState.input })
    .from(projectionState)
    .innerJoin(views, eq(views.id, projectionState.viewId))
    .where(eq(views.ownerId, viewOwner))
    .orderBy(projectionState.viewId)
    .all();
  return 'i-' + rows.map(({ input }) => input).join('-');
}

export type ViewHandoff = {
  databaseId: string;
  publication: string;
  state: 'pending' | 'settled';
};

/** The head is the only candidate; even same-head serving writes invalidate it. */
export function readViewHandoff(
  db: ReadDatabase,
  publicationPosition: (db: ReadDatabase) => number | undefined,
): ViewHandoff | undefined {
  const fence = readViewReadFence(db);
  const row = readLogEntry(db, fence.head);
  if (
    row?.subjectKind !== privateSubject ||
    row.subjectId !== viewOwner ||
    (row.kind !== prefixPending && row.kind !== prefixSettled) ||
    row.data.revision !== 'r-' + fence.revision ||
    typeof row.data.publication !== 'string'
  )
    return;
  const position = publicationPosition(db);
  if (
    position === undefined ||
    row.data.basis !== 'b-' + position ||
    row.data.inputs !== inputToken(db)
  )
    return;
  return {
    databaseId: fence.databaseId,
    publication:
      row.data.publication === 'start'
        ? 'p-' + row.position
        : row.data.publication,
    state: row.kind === prefixPending ? 'pending' : 'settled',
  };
}

export const savedViews = (db: ReadDatabase, ownerId: string) =>
  db.select().from(views).where(eq(views.ownerId, ownerId)).all();
export const viewMember = (db: ReadDatabase, viewId: string, itemId: string) =>
  db
    .select()
    .from(membership)
    .where(
      and(
        eq(membership.viewId, viewId),
        eq(membership.itemKind, 'conversation'),
        eq(membership.itemId, itemId),
      ),
    )
    .get();
export const viewMembers = (db: ReadDatabase, viewId: string) =>
  db
    .select()
    .from(membership)
    .where(eq(membership.viewId, viewId))
    .orderBy(asc(membership.ordinal))
    .all();
const readPageSize = 32;
export const savedView = (db: ReadDatabase, viewId: string, ownerId: string) =>
  db
    .select()
    .from(views)
    .where(and(eq(views.id, viewId), eq(views.ownerId, ownerId)))
    .get();
export const viewMemberPage = (
  db: ReadDatabase,
  viewId: string,
  after: number,
) =>
  db
    .select()
    .from(membership)
    .where(and(eq(membership.viewId, viewId), gt(membership.ordinal, after)))
    .orderBy(membership.ordinal)
    .limit(readPageSize)
    .all();
export const viewGroupPage = (
  db: ReadDatabase,
  viewId: string,
  after: number,
) =>
  db
    .select()
    .from(viewGroups)
    .where(and(eq(viewGroups.viewId, viewId), gt(viewGroups.ordinal, after)))
    .orderBy(viewGroups.ordinal)
    .limit(readPageSize)
    .all();
export const viewOccurrencePage = (
  db: ReadDatabase,
  viewId: string,
  groupId: string,
  after: number,
) =>
  db
    .select()
    .from(viewGroupMembership)
    .where(
      and(
        eq(viewGroupMembership.viewId, viewId),
        eq(viewGroupMembership.groupId, groupId),
        gt(viewGroupMembership.ordinal, after),
      ),
    )
    .orderBy(viewGroupMembership.ordinal)
    .limit(readPageSize)
    .all();
export function groupedPlacements(
  db: ReadDatabase,
  viewId: string,
  replacements?: ReadonlySet<string>,
) {
  const placements = db
    .select({
      groupId: viewGroupMembership.groupId,
      itemKind: membership.itemKind,
      itemId: membership.itemId,
    })
    .from(viewGroupMembership)
    .innerJoin(
      membership,
      and(
        eq(membership.viewId, viewGroupMembership.viewId),
        eq(membership.itemKind, viewGroupMembership.itemKind),
        eq(membership.itemId, viewGroupMembership.itemId),
      ),
    )
    .where(
      and(
        eq(viewGroupMembership.viewId, viewId),
        replacements && inArray(viewGroupMembership.groupId, [...replacements]),
      ),
    )
    .orderBy(asc(membership.ordinal))
    .all();
  const byGroup = new Map<string, ItemRef[]>();
  for (const { groupId, ...ref } of placements) {
    const refs = byGroup.get(groupId) ?? [];
    refs.push(ref);
    byGroup.set(groupId, refs);
  }
  return db
    .select()
    .from(viewGroups)
    .where(eq(viewGroups.viewId, viewId))
    .orderBy(asc(viewGroups.ordinal))
    .all()
    .map(({ groupId: id }) => ({ id, items: byGroup.get(id) ?? [] }));
}

/** Scoped replacements use the occurrence order index, not a membership
 * join followed by an ordinal sort across the selected buckets. */
export function scopedGroupedPlacements(
  db: ReadDatabase,
  viewId: string,
  replacements: ReadonlySet<string>,
  check: () => void,
  oversized: () => never,
) {
  const groups = db
    .select({ id: viewGroups.groupId })
    .from(viewGroups)
    .where(eq(viewGroups.viewId, viewId))
    .orderBy(viewGroups.ordinal)
    .all();
  // Even a shortest built-in occurrence takes more than 76 encoded bytes.
  // Stop before materializing more IDs than a 4 MiB batch could fit.
  let room = 55200;
  return groups.map(({ id }) => {
    check();
    if (!replacements.has(id)) return { id, items: [] as string[] };
    // One scalar per bucket avoids allocating a driver row for every
    // occurrence. The outer aggregate preserves the indexed ordinal scan.
    const row = db.get<{ items: string; count: number }>(sql`
      SELECT json_group_array(item_id) AS items, count(*) AS count FROM (
        SELECT CASE WHEN item_kind = 'conversation' THEN item_id END AS item_id
        FROM view_group_membership INDEXED BY view_group_member_order
        WHERE view_id = ${viewId} AND group_id = ${id}
        ORDER BY ordinal
        LIMIT ${room}
      )
    `)!;
    if (row.count >= room) return oversized();
    room -= row.count;
    const items = JSON.parse(row.items) as (string | null)[];
    return { id, items };
  });
}

/** The ref index is also needed for changed refs now outside a replacement. */
export function viewBuckets(
  db: ReadDatabase,
  viewId: string,
  itemIds: readonly string[],
) {
  return db
    .select({
      itemId: viewGroupMembership.itemId,
      groupId: viewGroupMembership.groupId,
    })
    .from(viewGroupMembership)
    .where(
      and(
        eq(viewGroupMembership.viewId, viewId),
        eq(viewGroupMembership.itemKind, 'conversation'),
        inArray(viewGroupMembership.itemId, [...itemIds]),
      ),
    )
    .all();
}

export const viewSettled = (db: ReadDatabase, ownerId: string) =>
  db
    .select({ id: projectionState.viewId })
    .from(projectionState)
    .innerJoin(views, eq(views.id, projectionState.viewId))
    .where(
      and(
        eq(views.ownerId, ownerId),
        eq(projectionState.ready, true),
        eq(projectionState.input, projectionState.applied),
      ),
    )
    .limit(builtinKeys.length + 1)
    .all().length === builtinKeys.length;
/**
 * Every built-in view has finished building, though some may still be
 * applying newer input. False while any view is (re)building from scratch.
 */
export const viewsBuilt = (db: ReadDatabase, ownerId: string) =>
  db
    .select({ id: projectionState.viewId })
    .from(projectionState)
    .innerJoin(views, eq(views.id, projectionState.viewId))
    .where(and(eq(views.ownerId, ownerId), eq(projectionState.ready, true)))
    .limit(builtinKeys.length + 1)
    .all().length === builtinKeys.length;
const recentChanges = 32;
/**
 * Why views are not settled, for diagnostics only. Built-in view ids, counts
 * and registered change kinds; never item ids or content. Views can also fall
 * behind without a log row (a time zone change), so `recent` is evidence, not
 * proof, of what put them there.
 */
export function readViewLag(db: ReadDatabase) {
  const { head } = readLogHead(db);
  const recent: { kind: string; count: number }[] = [];
  for (const { kind } of readLogRange(
    db,
    Math.max(0, head - recentChanges),
    head,
  ).reverse()) {
    const run = recent.at(-1);
    if (run?.kind === kind) run.count++;
    else recent.push({ kind, count: 1 });
  }
  return {
    behind: db
      .select({
        view: projectionState.viewId,
        ready: projectionState.ready,
        input: projectionState.input,
        applied: projectionState.applied,
      })
      .from(projectionState)
      .innerJoin(views, eq(views.id, projectionState.viewId))
      .where(eq(views.ownerId, viewOwner))
      .orderBy(projectionState.viewId)
      .all()
      .filter(({ ready, input, applied }) => !ready || input !== applied),
    dirtyItems: db
      .select({ count: count() })
      .from(dirtyViewRefs)
      .where(sql`${dirtyViewRefs.itemId} NOT GLOB ${groupInputPrefix + '*'}`)
      .get()!.count,
    head,
    /** Newest first, with consecutive rows of one kind counted together. */
    recent,
  };
}
export type ViewLag = ReturnType<typeof readViewLag>;
export function savedDefinition(row: typeof views.$inferSelect) {
  return viewDefinition.parse({
    ...(row.json as object),
    id: row.id,
    ownerId: row.ownerId,
  });
}

const key = (ref: ItemRef) => ref.itemKind + ':' + ref.itemId;
type Member = ItemRef & { unread: boolean };
type Placement = {
  kind: 'enter' | 'move' | 'leave' | 'opened';
  ref: ItemRef;
  after: string;
};
/** Simulate the edit script so every anchor is already present when applied. */
export function placementDiff(
  previous: readonly Member[],
  next: readonly Member[],
  opened: ReadonlySet<string> = new Set(),
): Placement[] {
  const nextKeys = new Set(next.map(key));
  const priorKeys = new Set(previous.map(key));
  const changes: Placement[] = previous
    .filter((ref) => !nextKeys.has(key(ref)))
    .map((ref) => ({
      kind: opened.has(key(ref)) ? 'opened' : 'leave',
      ref,
      after: start,
    }));
  const surviving = previous.filter((ref) => nextKeys.has(key(ref))).map(key);
  let cursor = 0;
  const moved = new Set<string>();
  for (const [i, ref] of next.entries()) {
    while (moved.has(surviving[cursor] ?? '')) cursor++;
    const refKey = key(ref);
    if (surviving[cursor] === refKey) {
      cursor++;
      continue;
    }
    const exists = priorKeys.has(refKey);
    changes.push({
      kind: exists ? 'move' : 'enter',
      ref,
      after: i === 0 ? start : next[i - 1]!.itemId,
    });
    if (exists) moved.add(refKey);
  }
  return changes;
}
interface Ports {
  catalog: Catalog;
  read(db: ReadDatabase): ViewReadPort;
  refs(db: ReadDatabase): Iterable<ItemRef>;
  zone?(db: ReadDatabase): string;
  now?(): number;
  holdReconcile?(): string | undefined;
  publicationPosition?(db: ReadDatabase): number | undefined;
}
type Payload = { ref?: string | undefined };
export class ViewProjectionWriter {
  readonly #schema;
  readonly #structural = new WeakMap<DatabaseTransaction, Set<number>>();
  readonly #accessRisks = new WeakMap<
    DatabaseTransaction,
    Map<string, number[]>
  >();
  readonly #referenceChanges = new WeakMap<
    DatabaseTransaction,
    Map<string, boolean>
  >();
  readonly #fenced = new WeakSet<DatabaseTransaction>();
  readonly #queued = new WeakMap<DatabaseTransaction, Map<string, boolean>>();
  constructor(
    private database: ApplicationDatabase,
    private jobs: Jobs,
    private ports: Ports,
  ) {
    this.#schema = definitionSchema(
      new Map([
        ['eligible', ports.catalog],
        ['conversation', ports.catalog],
      ]),
    );
    database.changeLog.registerKind(viewChange, {
      event: [
        'enter',
        'move',
        'leave',
        'opened',
        'count',
        'settings',
        'field',
        'settled',
      ],
      after: 'id',
      view: 'id',
    });
    database.changeLog.registerKind(viewFence, {});
    for (const kind of [prefixPending, prefixSettled])
      database.changeLog.registerKind(kind, {
        inputs: 'id',
        revision: 'id',
        publication: 'id',
        basis: 'id',
      });
    database.changeLog.registerKind(prefixSuperseded, {});
    database.changeLog.registerKind(viewAccessLost, {});
    database.changeLog.registerKind(viewGroupsChanged, {
      view: 'id',
      replacements: 'ids',
      affectedRefs: 'ids',
      headings: 'ids',
      removed: 'ids',
      basis: 'id',
      property: 'id',
      proof: ['full', 'scoped'],
    });
    database.changeLog.registerKind(topologyChange, {
      transition: ['merge', 'split'],
      view: 'id',
      related: 'ids',
      witnesses: 'ids',
      destinations: 'ids',
      structuralPositions: 'ids',
    });
    jobs.defineJobType({
      type: jobType,
      payload: z.strictObject({ ref: z.string().optional() }),
      keyFor: (p) => jobType + ':' + viewOwner + ':' + (p.ref ?? 'build'),
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'live',
      retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 100 },
      onLeaseExpired: 'reclaim',
      handler: (ctx, payload) => {
        const hold = this.ports.holdReconcile?.();
        if (hold) return blocked(hold);
        // The payload identifies an obligation, not captured input. The
        // lease check and all owner reads run in the same writer transaction.
        ctx.commitIfCurrent(
          {
            accessIntact: () => true,
            notSuperseded: () => true,
            inputsUnchanged: () => true,
          },
          (tx) => this.#reconcile(tx, payload),
        );
      },
    });
    jobs.defineJobType({
      type: boundary,
      payload: z.strictObject({}),
      keyFor: () => boundary + ':' + viewOwner,
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'live',
      retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 100 },
      onLeaseExpired: 'reclaim',
      handler: (ctx) => {
        ctx.commitIfCurrent(
          {
            accessIntact: () => true,
            notSuperseded: () => true,
            inputsUnchanged: () => true,
          },
          (tx) => this.zoneChanged(tx),
        );
      },
    });
    database.transaction((tx) => {
      for (const k of builtinKeys) {
        const { id, ownerId, ...json } = this.#schema.parse(
          builtinDefinition(viewOwner, k),
        );
        tx.db
          .insert(views)
          .values({ id, ownerId, json, builtinKey: k })
          .onConflictDoNothing()
          .run();
        tx.db
          .insert(projectionState)
          .values({ viewId: id, ready: false, input: 0, applied: 0 })
          .onConflictDoNothing()
          .run();
      }
      this.#rebuild(tx, false);
      this.#scheduleBoundary(tx);
    });
  }
  beforePrefixPublication(tx: DatabaseTransaction) {
    if (!this.ports.publicationPosition) return;
    if (!viewSettled(tx.db, viewOwner)) {
      // Even a same-position replay with no view writes supersedes the old
      // publication. Do not turn independently outstanding work into a wait.
      if (
        readViewHandoff(tx.db, this.ports.publicationPosition)?.state ===
        'pending'
      )
        tx.recordChange({
          kind: prefixSuperseded,
          subjectKind: privateSubject,
          subjectId: viewOwner,
          viewHints: [],
          data: {},
        });
      return;
    }
    const inputs = inputToken(tx.db);
    this.#atCommitTail(tx, () => {
      if (viewSettled(tx.db, viewOwner) || inputToken(tx.db) === inputs) return;
      this.#recordHandoff(tx, prefixPending, 'start');
    });
  }
  #atCommitTail(tx: DatabaseTransaction, write: () => void) {
    // Observer and group invalidations are flushed by beforeCommit hooks. A
    // later log or serving write, including any later hook, breaks the proof.
    this.database.beforeCommit(tx, () => this.database.beforeCommit(tx, write));
  }
  #recordHandoff(tx: DatabaseTransaction, kind: string, publication: string) {
    const position = this.ports.publicationPosition?.(tx.db);
    if (position === undefined) return;
    tx.recordChange({
      kind,
      subjectKind: privateSubject,
      subjectId: viewOwner,
      viewHints: [], // Private provenance has no live projection.
      data: {
        inputs: inputToken(tx.db),
        revision: 'r-' + readViewReadFence(tx.db).revision,
        publication,
        basis: 'b-' + position,
      },
    });
  }
  #dateViews(db: ReadDatabase) {
    return savedViews(db, viewOwner).filter(
      (row) =>
        this.ports.catalog.get(savedDefinition(row).group ?? '')?.kind ===
        'date',
    );
  }
  #scheduleBoundary(tx: DatabaseTransaction, replace = true) {
    if (!this.#dateViews(tx.db).length) return;
    const now = this.ports.now?.() ?? Date.now();
    const schedule = replace ? this.jobs.replaceDeadline : this.jobs.enqueueAt;
    schedule.call(
      this.jobs,
      tx,
      {
        type: boundary,
        key: boundary + ':' + viewOwner,
        payload: {},
        priority: this.jobs.tuning.maxBasePriority,
      },
      nextLocalDay(now, this.ports.zone?.(tx.db) ?? 'UTC'),
    );
  }
  zoneChanged(tx: DatabaseTransaction) {
    for (const row of this.#dateViews(tx.db))
      this.#invalidateGroups(tx, row.id);
    this.#scheduleBoundary(tx);
  }
  referenceChanged(tx: DatabaseTransaction, kind: string, access = false) {
    let pending = this.#referenceChanges.get(tx);
    if (!pending) {
      pending = new Map();
      this.#referenceChanges.set(tx, pending);
      this.database.beforeCommit(tx, () => {
        const affected: string[] = [];
        for (const row of savedViews(tx.db, viewOwner)) {
          const def = this.ports.catalog.get(savedDefinition(row).group ?? '');
          if (def?.kind !== 'reference' || !pending!.has(def.targetKind))
            continue;
          this.#invalidateGroups(tx, row.id);
          if (pending!.get(def.targetKind)) affected.push(row.id);
        }
        if (affected.length && !this.#fenced.has(tx))
          this.#recordFence(tx, affected);
      });
    }
    pending.set(kind, access || pending.get(kind) === true);
  }
  #recordFence(tx: DatabaseTransaction, affected: string[]) {
    tx.recordChange({
      kind: viewFence,
      subjectKind: 'conversation',
      subjectId: viewOwner,
      viewHints: affected,
      data: {},
    });
  }
  referenceHeadingChanged(tx: DatabaseTransaction, target: ItemRef) {
    for (const row of savedViews(tx.db, viewOwner)) {
      const property = savedDefinition(row).group;
      const def = this.ports.catalog.get(property ?? '');
      if (
        property &&
        def?.kind === 'reference' &&
        def.targetKind === target.itemKind
      )
        this.#invalidateGroups(
          tx,
          row.id,
          groupId(property, ['reference', target.itemKind, target.itemId]),
        );
    }
  }
  #invalidateGroups(
    tx: DatabaseTransaction,
    viewId: string,
    group = allGroups,
  ) {
    tx.db
      .insert(dirtyViewRefs)
      .values({
        itemId: groupInputPrefix + viewId + ':' + group,
        opened: false,
      })
      .onConflictDoNothing()
      .run();
    tx.db
      .update(projectionState)
      .set({ input: sql`${projectionState.input} + 1` })
      .where(eq(projectionState.viewId, viewId))
      .run();
    this.#enqueue(tx, {});
  }
  #enqueue(tx: DatabaseTransaction, payload: Payload) {
    this.jobs.enqueue(tx, {
      type: jobType,
      key: jobType + ':' + viewOwner + ':' + (payload.ref ?? 'build'),
      payload,
      priority: this.jobs.tuning.maxBasePriority,
    });
  }
  #rebuild(tx: DatabaseTransaction, fence: boolean, viewId?: string) {
    tx.db
      .update(projectionState)
      .set({ ready: false, input: sql`${projectionState.input} + 1` })
      .where(
        viewId === undefined ? undefined : eq(projectionState.viewId, viewId),
      )
      .run();
    if (fence) this.#recordFence(tx, [...viewIds]);
    this.#enqueue(tx, {});
  }
  sourceChanged(tx: DatabaseTransaction) {
    if (this.#fenced.has(tx)) return;
    this.#fenced.add(tx);
    this.#rebuild(tx, true);
  }
  topology(
    tx: DatabaseTransaction,
    input: {
      kind: 'merge' | 'split';
      survivor: string;
      related: string[];
      witnesses: string[];
      destinations: string[];
    },
  ) {
    if (this.#fenced.has(tx) || !viewSettled(tx.db, viewOwner)) return;
    const structural = this.#structural.get(tx) ?? new Set<number>();
    for (const view of viewIds) {
      const related =
        input.kind === 'merge'
          ? input.related.filter((ref) => !!viewMember(tx.db, view, ref))
          : input.related;
      if (
        !related.length ||
        (input.kind === 'split' && !viewMember(tx.db, view, input.survivor))
      )
        continue;
      const positions = [input.survivor, ...related].flatMap(
        (ref) => this.#accessRisks.get(tx)?.get(ref) ?? [],
      );
      tx.recordChange({
        kind: topologyChange,
        subjectKind: 'conversation',
        subjectId: input.survivor,
        viewHints: [view],
        data: {
          transition: input.kind,
          view,
          related,
          witnesses: input.witnesses,
          destinations: input.destinations,
          structuralPositions: positions.map((position) => 'p-' + position),
        },
      });
      for (const position of positions) structural.add(position);
    }
    this.#structural.set(tx, structural);
  }

  changed(
    tx: DatabaseTransaction,
    ref: string,
    access: boolean,
    opened: boolean,
    position?: number,
  ) {
    let pending = this.#queued.get(tx);
    if (!pending) {
      pending = new Map();
      this.#queued.set(tx, pending);
      this.database.beforeCommit(tx, () => {
        const structural = this.#structural.get(tx);
        if (
          [...(this.#accessRisks.get(tx)?.values() ?? [])].some(
            (positions) =>
              !positions.length ||
              positions.some((position) => !structural?.has(position)),
          )
        )
          this.sourceChanged(tx);
        const risks = this.#accessRisks.get(tx);
        if (risks?.size) {
          const port = this.ports.read(tx.db);
          for (const [id, positions] of risks) {
            if (
              positions.length &&
              positions.every((position) => structural?.has(position))
            )
              continue;
            if (
              port.accessUnavailable?.({ itemKind: 'conversation', itemId: id })
            )
              tx.recordChange({
                kind: viewAccessLost,
                subjectKind: 'conversation',
                subjectId: id,
                viewHints: [...viewIds],
                data: {},
              });
          }
        }
        for (const [ref, opened] of pending!) {
          tx.db
            .update(projectionState)
            .set({ input: sql`${projectionState.input} + 1` })
            .run();
          tx.db
            .insert(dirtyViewRefs)
            .values({ itemId: ref, opened })
            .onConflictDoUpdate({
              target: dirtyViewRefs.itemId,
              set: { opened: sql`${dirtyViewRefs.opened} OR excluded.opened` },
            })
            .run();
          this.#enqueue(tx, { ref });
        }
      });
    }
    pending.set(ref, opened || pending.get(ref) === true);
    if (access) {
      const ids = this.#accessRisks.get(tx) ?? new Map<string, number[]>();
      ids.set(ref, [
        ...(ids.get(ref) ?? []),
        ...(position !== undefined ? [position] : []),
      ]);
      this.#accessRisks.set(tx, ids);
    }
  }
  patch(tx: DatabaseTransaction, viewId: string, patch: ViewPatch) {
    const row = savedViews(tx.db, viewOwner).find(({ id }) => id === viewId);
    if (!row) return { kind: 'missing' } as const;
    const before = savedDefinition(row);
    const { group, ...rest } = patch;
    const result = this.#schema.safeParse({
      ...before,
      ...rest,
      ...(group !== undefined ? { group: group ?? undefined } : {}),
    });
    if (!result.success) return { kind: 'invalid' } as const;
    const { id, ownerId, ...json } = result.data;
    if (ownerId !== viewOwner) throw new Error('Unexpected view owner');
    tx.db.update(views).set({ json }).where(eq(views.id, id)).run();
    if (patch.sort || patch.rowProperties || patch.pinnedPreviewProperties)
      this.#rebuild(tx, false, id);
    if (
      before.group !== result.data.group ||
      (result.data.group &&
        before.hideEmptyGroups !== result.data.hideEmptyGroups)
    )
      this.#invalidateGroups(tx, id);
    if (before.group !== result.data.group) {
      if (this.ports.catalog.get(result.data.group ?? '')?.kind === 'date')
        this.#scheduleBoundary(tx, false);
      if (!result.data.group) this.#logGroups(tx, id, []);
    }
    this.#log(tx, id, id, 'settings');
    return { kind: 'saved', definition: result.data } as const;
  }
  /** Field-only publication shares the owner transaction, without dirtying placement. */
  presentationChanged(tx: DatabaseTransaction, view: string, itemId: string) {
    this.#log(tx, view, itemId, 'field');
  }

  #log(
    tx: DatabaseTransaction,
    view: string,
    id: string,
    event: string,
    after = start,
  ) {
    tx.recordChange({
      kind: viewChange,
      subjectKind: 'conversation',
      subjectId: id,
      viewHints: [view],
      data: { view, event, after },
    });
  }
  #logGroups(
    tx: DatabaseTransaction,
    view: string,
    replacements: string[],
    proof?: {
      property: string;
      basis: string;
      affectedRefs: string[];
      headings: string[];
      removed: string[];
    },
  ) {
    tx.recordChange({
      kind: viewGroupsChanged,
      subjectKind: 'conversation',
      subjectId: view,
      viewHints: [view],
      data: {
        view,
        replacements,
        proof: proof ? 'scoped' : 'full',
        property: proof?.property ?? 'unscoped',
        basis: proof?.basis ?? 'fixed',
        affectedRefs: proof?.affectedRefs ?? [],
        headings: proof?.headings ?? [],
        removed: proof?.removed ?? [],
      },
    });
  }
  #reconcile(tx: DatabaseTransaction, payload: Payload) {
    const dirty = [];
    const groupsByView = new Map<string, Set<string>>();
    for (const entry of tx.db.select().from(dirtyViewRefs).all()) {
      if (!entry.itemId.startsWith(groupInputPrefix)) {
        dirty.push(entry);
        continue;
      }
      const [view, group] = entry.itemId
        .slice(groupInputPrefix.length)
        .split(':');
      const groups = groupsByView.get(view!) ?? new Set<string>();
      groups.add(group!);
      groupsByView.set(view!, groups);
    }
    if (
      payload.ref &&
      (!dirty.some((ref) => ref.itemId === payload.ref) ||
        tx.db
          .select()
          .from(projectionState)
          .where(eq(projectionState.ready, false))
          .get())
    )
      return;
    const handoff =
      this.ports.publicationPosition &&
      readViewHandoff(tx.db, this.ports.publicationPosition);
    if (handoff?.state === 'pending') {
      this.#atCommitTail(tx, () => {
        // Carry the proof only across this lease-checked reconciliation,
        // never across an independent invalidation transaction.
        this.#recordHandoff(
          tx,
          viewSettled(tx.db, viewOwner) ? prefixSettled : prefixPending,
          handoff.publication,
        );
      });
    }
    const dirtyIds = new Set(dirty.map((ref) => ref.itemId));
    const port = this.ports.read(tx.db);
    const values = new Map<string, ReturnType<ViewReadPort['read']>>();
    const cached: ViewReadPort = {
      visible: port.visible,
      read: (ref) => {
        const id = key(ref);
        const item = values.get(id) ?? port.read(ref);
        values.set(id, item);
        return item;
      },
    };
    const now = this.ports.now?.() ?? Date.now();
    const zone = this.ports.zone?.(tx.db) ?? 'UTC';
    for (const row of savedViews(tx.db, viewOwner)) {
      const state = tx.db
        .select()
        .from(projectionState)
        .where(eq(projectionState.viewId, row.id))
        .get()!;
      const rebuild = !state.ready;
      if (!rebuild && state.input === state.applied) continue;
      const ordinary =
        !rebuild && dirty.length === 1 ? dirty[0]!.itemId : undefined;
      const view: ViewDefinition = this.#schema.parse(savedDefinition(row));
      const before = viewMembers(tx.db, row.id);
      const previousGroups = groupedPlacements(tx.db, row.id);
      let next: Member[];
      if (!rebuild && !dirty.length) {
        next = before;
      } else if (!rebuild) {
        // Remove all dirty refs before probing so each comparison uses a
        // current position, including when several refs move together.
        next = before.filter(({ itemId }) => !dirtyIds.has(itemId));
        for (const { itemId } of dirty) {
          const target = { itemKind: 'conversation', itemId };
          const admitted = member(view, target, cached, this.ports.catalog);
          if (!admitted) continue;
          let low = 0;
          let high = next.length;
          while (low < high) {
            const mid = (low + high) >>> 1;
            const existing = next[mid]!;
            if (!cached.visible(existing)) {
              this.sourceChanged(tx);
              return;
            }
            if (
              order(
                view,
                this.ports.catalog,
                cached.read(existing),
                admitted.item,
              ) <= 0
            )
              low = mid + 1;
            else high = mid;
          }
          next.splice(low, 0, { ...target, unread: admitted.unread });
        }
      } else {
        next = Array.from(this.ports.refs(tx.db))
          .flatMap((ref) => {
            const found = member(view, ref, cached, this.ports.catalog);
            return found ? [found] : [];
          })
          .sort((a, b) => order(view, this.ports.catalog, a.item, b.item))
          .map(({ item, unread }) => ({ ...item.ref, unread }));
      }
      const opened = new Set<string>();
      if (row.builtinKey === 'catch-up')
        for (const change of dirty) {
          if (!change.opened) continue;
          const id = 'conversation:' + change.itemId;
          const item = values.get(id);
          const attention = item?.value('attention');
          const unreadNow = item?.value('hasActivitySinceOpened');
          if (
            item &&
            !item.suppressed &&
            attention?.state === 'set' &&
            attention.value === 'watch' &&
            unreadNow?.state === 'set' &&
            unreadNow.value === false
          )
            opened.add(id);
        }
      const changes = placementDiff(before, next, opened);
      const oldUnread = before.filter(({ unread }) => unread).length;
      const newUnread = next.filter(({ unread }) => unread).length;
      if (
        changes.length ||
        next.some((v, i) => v.unread !== before[i]?.unread)
      ) {
        const indexes = new Map(before.map((m, i) => [key(m), i]));
        const present = new Set(next.map(key));
        const rowFilter = (ref: ItemRef) =>
          and(
            eq(membership.viewId, row.id),
            eq(membership.itemKind, ref.itemKind),
            eq(membership.itemId, ref.itemId),
          );
        for (const old of before)
          if (!present.has(key(old)))
            tx.db.delete(membership).where(rowFilter(old)).run();
        // Vacate changing positions in a disjoint ordinal range first.
        for (const [ordinal, ref] of next.entries()) {
          const old = indexes.get(key(ref));
          if (old !== undefined && old !== ordinal)
            tx.db
              .update(membership)
              .set({ ordinal: before.length + next.length + old })
              .where(rowFilter(ref))
              .run();
        }
        for (const [ordinal, ref] of next.entries()) {
          const old = indexes.get(key(ref));
          if (old === undefined)
            tx.db
              .insert(membership)
              .values({ ...ref, ordinal, viewId: row.id })
              .run();
          else if (old !== ordinal || before[old]?.unread !== ref.unread)
            tx.db
              .update(membership)
              .set({ ordinal, unread: ref.unread })
              .where(rowFilter(ref))
              .run();
        }
        // For a single ordinary reorder only the changed row travels.
        const from =
          ordinary && before.findIndex((ref) => ref.itemId === ordinary);
        const to = ordinary && next.findIndex((ref) => ref.itemId === ordinary);
        const script =
          ordinary &&
          typeof from === 'number' &&
          typeof to === 'number' &&
          from >= 0 &&
          to >= 0 &&
          from !== to
            ? [
                {
                  kind: 'move',
                  ref: next[to]!,
                  after: next[to - 1]?.itemId ?? start,
                },
              ]
            : changes;
        for (const { ref, kind, after } of script)
          this.#log(tx, row.id, ref.itemId, kind, after);
      }
      const groups = view.group
        ? groupItems({
            catalog: this.ports.catalog,
            property: view.group,
            itemKind: view.itemKind,
            items: next.map((ref) => cached.read(ref)),
            referenceName: (ref) => port.referenceName?.(ref),
            now,
            zone,
            hideEmpty: view.hideEmptyGroups ?? true,
          })
        : [];
      const placements = groups.map(({ id, items }) => ({ id, items }));
      const changedGroups =
        JSON.stringify(previousGroups) !== JSON.stringify(placements);
      if (changedGroups) {
        tx.db.delete(viewGroups).where(eq(viewGroups.viewId, row.id)).run();
        for (const [ordinal, { id: groupId, items }] of groups.entries()) {
          tx.db
            .insert(viewGroups)
            .values({ viewId: row.id, groupId, ordinal })
            .run();
          for (const [ordinal, ref] of items.entries())
            tx.db
              .insert(viewGroupMembership)
              .values({
                viewId: row.id,
                groupId,
                itemKind: ref.itemKind,
                itemId: ref.itemId,
                ordinal,
              })
              .run();
        }
      }
      if (view.group) {
        const prior = new Map(
          previousGroups.map(({ id, items }) => [id, items]),
        );
        const headings = groupsByView.get(row.id);
        const current = new Set(placements.map(({ id }) => id));
        const affected = new Set(dirtyIds);
        const moved = new Set<string>();
        const replacements = placements.flatMap(({ id, items }) => {
          const before = new Set(prior.get(id)?.map(({ itemId }) => itemId));
          let changed = false;
          for (const { itemId } of items)
            if (!before.delete(itemId)) {
              changed = true;
              moved.add(itemId);
              if (headings?.has(id)) affected.add(itemId);
            }
          for (const itemId of before) {
            moved.add(itemId);
            if (headings?.has(id)) affected.add(itemId);
          }
          return changed || before.size || headings?.has(id) ? [id] : [];
        });
        const removed = [...prior.keys()].filter((id) => !current.has(id));
        for (const id of removed)
          for (const { itemId } of prior.get(id)!) {
            moved.add(itemId);
            if (headings?.has(id)) affected.add(itemId);
          }
        // A heading can appear or become empty without a row write. In that
        // case include the refs moved between that bucket and pending. Other
        // unexplained moves (e.g. an overdue calendar job) need full proof.
        const full =
          rebuild ||
          headings?.has(allGroups) === true ||
          [...moved].some((id) => !affected.has(id));
        const orderChanged =
          previousGroups.length !== placements.length ||
          placements.some(({ id }, i) => id !== previousGroups[i]?.id);
        // Distinct moves determine within-bucket order. Publish group records
        // only for membership, order of buckets, or a possible heading change.
        if (full || orderChanged || replacements.length) {
          this.#logGroups(
            tx,
            row.id,
            full ? [...current] : replacements,
            full
              ? undefined
              : {
                  property: view.group,
                  basis: groupingBasis(
                    this.ports.catalog.get(view.group),
                    now,
                    zone,
                  ),
                  affectedRefs: [...affected],
                  headings: replacements.filter((id) => headings?.has(id)),
                  removed,
                },
          );
        }
      }
      if (oldUnread !== newUnread || before.length !== next.length)
        this.#log(tx, row.id, row.id, 'count');
      // A full rebuild can apply a new row property configuration even if
      // membership and ordinals did not change.
      for (const ref of next)
        if (rebuild || dirtyIds.has(ref.itemId))
          this.#log(tx, row.id, ref.itemId, 'field');
      if (rebuild)
        tx.db
          .update(projectionState)
          .set({ ready: true })
          .where(eq(projectionState.viewId, row.id))
          .run();
    }
    tx.db.delete(dirtyViewRefs).run();
    tx.db
      .update(projectionState)
      .set({ applied: sql`${projectionState.input}` })
      .run();
    // Wake readers that held back with dirty inputs even if no row changed.
    this.#log(tx, viewIds[0]!, viewIds[0]!, 'settled');
  }
}
