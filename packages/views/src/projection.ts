import { and, eq, gt, asc, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Jobs } from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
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
import { groupItems, nextLocalDay } from './grouping.js';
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
export const viewMemberPage = (
  db: ReadDatabase,
  viewId: string,
  after: number,
  limit: number,
) =>
  db
    .select()
    .from(membership)
    .where(and(eq(membership.viewId, viewId), gt(membership.ordinal, after)))
    .orderBy(asc(membership.ordinal))
    .limit(limit)
    .all();
export function groupedPlacements(db: ReadDatabase, viewId: string) {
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
    .where(eq(viewGroupMembership.viewId, viewId))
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
    .all().length === builtinKeys.length;
export function savedDefinition(row: typeof views.$inferSelect) {
  return viewDefinition.parse({
    ...(row.json as object),
    id: row.id,
    ownerId: row.ownerId,
  });
}

const key = (ref: ItemRef) => ref.itemKind + ':' + ref.itemId;
type Member = ItemRef & { unread: boolean };
const ordinalGap = 65_536;
const ordinalCeiling = Math.floor(Number.MAX_SAFE_INTEGER / 4);

/** Keep clean placements fixed when there is room between their ranks.
 * The rank is private storage, not the item's current index in the view. */
function placementOrdinals(
  before: readonly (Member & { ordinal: number })[],
  next: readonly Member[],
  dirty: ReadonlySet<string>,
  rebuild: boolean,
): number[] {
  const spread = () => next.map((_, index) => ordinalGap * (index + 1));
  if (rebuild) return spread();
  const retained = new Map(
    before.flatMap((ref) =>
      dirty.has(ref.itemId) ? [] : [[key(ref), ref.ordinal] as const],
    ),
  );
  const ranks: number[] = [];
  let left = -1;
  for (const [index, ref] of next.entries()) {
    const right = retained.get(key(ref));
    if (right === undefined) continue;
    const count = index - ranks.length;
    if (right - left <= count) return spread();
    const step = Math.floor((right - left) / (count + 1));
    for (let i = 1; i <= count; i++) ranks.push(left + step * i);
    ranks.push(right);
    left = right;
  }
  if (left + (next.length - ranks.length) * ordinalGap > ordinalCeiling)
    return spread();
  while (ranks.length < next.length) {
    left += ordinalGap;
    ranks.push(left);
  }
  return ranks;
}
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
  retainAtStartup?(db: ReadDatabase): boolean;
  refs(db: ReadDatabase): Iterable<ItemRef>;
  prepareGroups?(
    tx: DatabaseTransaction,
    property: string,
    refs: readonly ItemRef[],
    read: ViewReadPort,
  ): boolean;
  zone?(db: ReadDatabase): string;
  now?(): number;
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
    database.changeLog.registerKind(viewAccessLost, {});
    database.changeLog.registerKind(viewGroupsChanged, {
      view: 'id',
      replacements: 'ids',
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
      if (
        !this.ports.retainAtStartup?.(tx.db) ||
        !viewSettled(tx.db, viewOwner)
      )
        this.#rebuild(tx, false);
      this.#scheduleBoundary(tx);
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
  #invalidateGroups(tx: DatabaseTransaction, viewId: string) {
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
        const dirty = [...pending!];
        if (dirty.length) {
          tx.db
            .update(projectionState)
            .set({ input: sql`${projectionState.input} + 1` })
            .run();
          for (let offset = 0; offset < dirty.length; offset += 100)
            tx.db
              .insert(dirtyViewRefs)
              .values(
                dirty.slice(offset, offset + 100).map(([itemId, opened]) => ({
                  itemId,
                  opened,
                })),
              )
              .onConflictDoUpdate({
                target: dirtyViewRefs.itemId,
                set: {
                  opened: sql`${dirtyViewRefs.opened} OR excluded.opened`,
                },
              })
              .run();
          // Reconcile already drains the whole dirty set. Don't create
          // a claim for every member of an acknowledged batch.
          this.#enqueue(tx, dirty.length === 1 ? { ref: dirty[0]![0] } : {});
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
  #logGroups(tx: DatabaseTransaction, view: string, replacements: string[]) {
    tx.recordChange({
      kind: viewGroupsChanged,
      subjectKind: 'conversation',
      subjectId: view,
      viewHints: [view],
      data: { view, replacements },
    });
  }
  #reconcile(tx: DatabaseTransaction, payload: Payload) {
    const dirty = tx.db.select().from(dirtyViewRefs).all();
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
    const dirtyIds = new Set(dirty.map((ref) => ref.itemId));
    const port = this.ports.read(tx.db);
    const values = new Map<string, ReturnType<ViewReadPort['read']>>();
    const cached: ViewReadPort = {
      visible: port.visible,
      ...(port.allVisible && { allVisible: port.allVisible }),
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
      } else if (!rebuild && dirty.length <= 16) {
        // A bounded accepted cut usually changes a few rows. Re-evaluating
        // every survivor's properties for such a cut makes import cost
        // proportional to the whole installation on every page.
        next = before.filter(({ itemId }) => !dirtyIds.has(itemId));
        if (
          !ordinary &&
          !(cached.allVisible?.(next) ?? next.every(cached.visible))
        ) {
          this.sourceChanged(tx);
          return;
        }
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
        const refs = rebuild
          ? this.ports.refs(tx.db)
          : [
              ...before.filter(({ itemId }) => !dirtyIds.has(itemId)),
              ...dirty.map(({ itemId }) => ({
                itemKind: 'conversation',
                itemId,
              })),
            ];
        next = Array.from(refs)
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
        const installed = new Map(before.map((m) => [key(m), m]));
        const ranks = placementOrdinals(before, next, dirtyIds, rebuild);
        const temporary =
          Math.max(before.at(-1)?.ordinal ?? -1, ranks.at(-1) ?? -1) + 1;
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
        for (const [i, ref] of next.entries()) {
          const old = installed.get(key(ref));
          if (old && old.ordinal !== ranks[i])
            tx.db
              .update(membership)
              .set({ ordinal: temporary + i })
              .where(rowFilter(ref))
              .run();
        }
        for (const [i, ref] of next.entries()) {
          const ordinal = ranks[i]!;
          const old = installed.get(key(ref));
          if (old === undefined)
            tx.db
              .insert(membership)
              .values({ ...ref, ordinal, viewId: row.id })
              .run();
          else if (old.ordinal !== ordinal || old.unread !== ref.unread)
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
      const groupReads =
        view.group && this.ports.prepareGroups?.(tx, view.group, next, cached)
          ? this.ports.read(tx.db)
          : cached;
      const groups = view.group
        ? groupItems({
            catalog: this.ports.catalog,
            property: view.group,
            itemKind: view.itemKind,
            items: next.map((ref) => groupReads.read(ref)),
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
          for (const ref of items)
            tx.db
              .insert(viewGroupMembership)
              .values({
                viewId: row.id,
                groupId,
                itemKind: ref.itemKind,
                itemId: ref.itemId,
              })
              .run();
        }
      }
      if (view.group) {
        const prior = new Map(
          previousGroups.map(({ id, items }) => [id, items]),
        );
        // Reference labels aren't persisted or reconstructible at old markers.
        // A refresh makes the current names obligations even if the order stayed put.
        const refreshNames =
          this.ports.catalog.get(view.group)?.kind === 'reference';
        const replacements = placements
          .filter(
            ({ id, items }) =>
              rebuild ||
              refreshNames ||
              JSON.stringify(prior.get(id)) !== JSON.stringify(items),
          )
          .map(({ id }) => id);
        // A grouped empty view still needs order [] when grouping is installed.
        this.#logGroups(tx, row.id, replacements);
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
