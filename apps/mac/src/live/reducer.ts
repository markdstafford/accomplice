import { ViewProjectionMismatch } from '@accomplice/sdk';
import type {
  ItemRef,
  StreamEvent,
  ViewMarker,
  ViewRow,
  ViewSnapshot,
  ViewDirectory,
  ViewGroup,
} from '@accomplice/contract';

interface Projection {
  readonly items: readonly ViewRow[];
  readonly count: number | null;
  readonly directory?: ViewDirectory | undefined;
  readonly groups?: readonly ViewGroup[] | undefined;
  readonly opened?: ReadonlySet<string>;
  readonly transitions?: readonly Extract<
    StreamEvent,
    { type: 'view-transition' }
  >[];
  readonly positions?: ReadonlyMap<string, number>;
  readonly invalidations?: ReadonlyMap<string, number>;
}

type CaughtUp = Extract<StreamEvent, { type: 'caught-up' }>;
type Withdrawal = Extract<StreamEvent, { type: 'withdrawn' }>;
type Ordinary = Exclude<
  StreamEvent,
  CaughtUp | Withdrawal | { type: 'heartbeat' | 'snapshot-required' }
>;

export interface ViewState {
  readonly viewId: string;
  readonly marker: ViewMarker;
  readonly committed: Projection;
  readonly working: Projection;
  /** Content-free barriers survive retry, including for refs outside this view. */
  readonly withdrawnAt: ReadonlyMap<string, number>;
  readonly previewPurges?: ReadonlyMap<string, number>;
  readonly previewContentAt?: number;
  readonly previewEmojiAt?: number;
  readonly previewResetAt?: number;
  readonly previewHeld?: boolean;
  readonly ordinaryPosition: number;
  /** Full event identities only at the current ordinary position, grouped by ref. */
  readonly seen: ReadonlyMap<string, ReadonlySet<string>>;
}

export const itemKey = ({ kind, id }: ItemRef) => JSON.stringify([kind, id]);

export function installViewSnapshot(snapshot: ViewSnapshot): ViewState {
  const projection = {
    items: snapshot.items,
    count: snapshot.count,
    ...(snapshot.groups ? { groups: snapshot.groups } : {}),
    ...(snapshot.directory ? { directory: snapshot.directory } : {}),
  };
  validateGroups(snapshot.viewId, projection);
  return {
    viewId: snapshot.viewId,
    marker: snapshot.marker,
    committed: projection,
    working: projection,
    withdrawnAt: new Map(),
    ordinaryPosition: -1,
    seen: new Map(),
  };
}

/** Resume at the acknowledged marker, discarding partial ordinary updates, not purges. */
export function resetViewBatch(state: ViewState): ViewState {
  const { transitions, ...baseline } = state.committed;
  return {
    ...state,
    working: transitions ? baseline : state.committed,
    ordinaryPosition: -1,
    seen: new Map(),
  };
}

/** The SDK can acknowledge this checkpoint only after the caller commits the result. */
export function commitViewBatch(state: ViewState, event: CaughtUp): ViewState {
  const committed =
    state.viewId === 'scratch'
      ? { ...state.working, items: scratchOrder(state.working.items) }
      : orderGroupOccurrences(state.working);
  validateGroups(state.viewId, committed);
  return resetViewBatch({
    ...state,
    committed,
    marker: event.marker,
    ...(state.previewHeld &&
    event.position >= (state.previewContentAt ?? Infinity)
      ? { previewHeld: false }
      : {}),
  });
}

function orderGroupOccurrences(projection: Projection): Projection {
  if (!projection.groups) return projection;
  const indexes = new Map(
    projection.items.map(({ itemRef }, index) => [itemKey(itemRef), index]),
  );
  const index = (ref: ItemRef) => indexes.get(itemKey(ref)) ?? -1;
  let changed = false;
  const groups = projection.groups.map((group) => {
    if (
      group.items.every(
        (ref, i) => i === 0 || index(group.items[i - 1]!) < index(ref),
      )
    )
      return group;
    changed = true;
    return {
      ...group,
      items: group.items.slice().sort((a, b) => index(a) - index(b)),
    };
  });
  return changed ? { ...projection, groups } : projection;
}

function scratchOrder(items: readonly ViewRow[]): readonly ViewRow[] {
  // Scratch replay indices can all refer to the final projection even when
  // moves are delivered one at a time. This is not a generic sorting rule.
  return items
    .map((row) => {
      const rank = row.fields.rank;
      if (typeof rank !== 'number' || !Number.isSafeInteger(rank))
        throw new Error('Invalid scratch rank');
      return { row, rank };
    })
    .sort((a, b) => {
      const first = a.row.itemRef.id;
      const second = b.row.itemRef.id;
      return a.rank - b.rank || (first < second ? -1 : first > second ? 1 : 0);
    })
    .map(({ row }) => row);
}

function withdraw(state: ViewState, event: Withdrawal): ViewState {
  const keys = new Set(
    event.itemRefs
      .map(itemKey)
      .filter((key) => event.position > (state.withdrawnAt.get(key) ?? -1)),
  );
  if (keys.size === 0) return state;
  const withdrawnAt = new Map(state.withdrawnAt);
  const seen = new Map(state.seen);
  const previewPurges = state.previewPurges && new Map(state.previewPurges);
  for (const key of keys) {
    withdrawnAt.set(key, event.position);
    seen.delete(key);
    if ((previewPurges?.get(key) ?? Infinity) <= event.position)
      previewPurges?.delete(key);
  }
  const remaining = (projection: Projection) =>
    projection.items.filter((row) => !keys.has(itemKey(row.itemRef)));
  const committed = remaining(state.committed);
  const working = remaining(state.working);
  const maskCount =
    committed.length !== state.committed.items.length ||
    working.length !== state.working.items.length;
  const purge = (projection: Projection, items: readonly ViewRow[]) => {
    const opened = new Set(projection.opened);
    const invalidations = new Map(projection.invalidations);
    const positions = new Map(projection.positions);
    for (const key of keys) {
      opened.delete(key);
      invalidations.delete(key);
      positions.delete(key);
    }
    const transitions = projection.transitions?.filter(
      (t) =>
        !keys.has(itemKey(t.itemRef)) &&
        !t.related.some((r) => keys.has(itemKey(r))),
    );
    if (
      !projection.directory &&
      !projection.groups &&
      !projection.opened &&
      !projection.invalidations &&
      !projection.positions &&
      !projection.transitions
    )
      return maskCount ? { items, count: null } : projection;
    return {
      ...projection,
      items,
      count: null,
      directory: undefined,
      groups: undefined,
      opened,
      invalidations,
      positions,
      ...(transitions ? { transitions } : {}),
    };
  };
  return {
    ...state,
    withdrawnAt,
    ...(previewPurges && { previewPurges }),
    seen,
    committed: purge(state.committed, committed),
    working: purge(state.working, working),
  };
}

// The wire has no event ID. Canonicalize object keys so equal repeats match,
// without conflating two property frames at one position for the same item.
function identity(event: Ordinary) {
  return JSON.stringify(event, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
}

export function applyViewEvent(
  state: ViewState,
  event: StreamEvent,
): ViewState {
  switch (event.type) {
    case 'preview-content-invalidated':
      if (event.emojiOnly)
        return event.position <= (state.previewEmojiAt ?? -1)
          ? state
          : { ...state, previewEmojiAt: event.position };
      return event.position <= (state.previewContentAt ?? -1)
        ? state
        : {
            ...state,
            previewContentAt: event.position,
            ...(!event.soft && {
              previewHeld: true,
              previewResetAt: event.position,
            }),
          };
    case 'withdrawn':
      return withdraw(state, event);
    case 'caught-up':
    case 'snapshot-required':
    case 'heartbeat':
      return state;
  }
  if ('viewId' in event && event.viewId !== state.viewId) return state;
  if (event.position < state.ordinaryPosition) return state;
  const key = 'itemRef' in event ? itemKey(event.itemRef) : '';
  if (event.position <= (state.withdrawnAt.get(key) ?? -1)) return state;
  const index = key
    ? state.working.items.findIndex((row) => itemKey(row.itemRef) === key)
    : -1;
  if (
    index < 0 &&
    ![
      'entered',
      'count',
      'view-entered',
      'view-directory',
      'view-groups',
      'preview-invalidated',
      'view-moved',
      'view-left',
      'view-row',
      'view-transition',
    ].includes(event.type)
  )
    return state;
  if (
    (event.type === 'entered' ||
      event.type === 'view-entered' ||
      event.type === 'view-row') &&
    itemKey(event.row.itemRef) !== key
  )
    throw new ViewProjectionMismatch('Stream row reference mismatch');

  const seen = new Map(
    event.position === state.ordinaryPosition ? state.seen : undefined,
  );
  const previous = seen.get(key);
  const fingerprint = identity(event);
  if (previous?.has(fingerprint)) return state;
  seen.set(key, new Set(previous).add(fingerprint));
  return {
    ...state,
    ...(event.type === 'preview-invalidated' &&
      event.purge &&
      event.position > (state.previewPurges?.get(key) ?? -1) && {
        previewPurges: new Map(state.previewPurges).set(key, event.position),
      }),
    ordinaryPosition: event.position,
    seen,
    working: applyOrdinary(state.working, event, index),
  };
}

function validateGroups(viewId: string, projection: Projection) {
  const groups = projection.groups;
  const def = projection.directory?.views.find(
    ({ definition }) => definition.id === viewId,
  )?.definition;
  if (def && !!def.group !== !!groups)
    throw new ViewProjectionMismatch('Grouping settings and placements differ');
  if (!groups) return;
  const items = new Map(
    projection.items.map(({ itemRef }, i) => [itemKey(itemRef), i]),
  );
  const used = new Set<string>();
  const groupIds = new Set<string>();
  for (const { id, count, items: refs } of groups) {
    if (groupIds.has(id) || count !== refs.length)
      throw new ViewProjectionMismatch('Invalid group count or identity');
    groupIds.add(id);
    let last = -1;
    for (const ref of refs) {
      const key = itemKey(ref);
      const index = items.get(key);
      if (index === undefined || index <= last)
        throw new ViewProjectionMismatch('Invalid group placement');
      last = index;
      used.add(key);
    }
  }
  if (items.size !== projection.items.length || items.size !== used.size)
    throw new ViewProjectionMismatch(
      'Group coverage differs from view membership',
    );
}

function applyGroups(
  working: Projection,
  event: Extract<StreamEvent, { type: 'view-groups' }>,
): Projection {
  const { order, replacements } = event;
  if (!order) {
    if (replacements.length)
      throw new ViewProjectionMismatch('Unexpected group replacements');
    return { ...working, groups: undefined };
  }
  const ids = new Set(order);
  const updates = new Map(replacements.map((group) => [group.id, group]));
  if (
    ids.size !== order.length ||
    updates.size !== replacements.length ||
    replacements.some(({ id }) => !ids.has(id))
  )
    throw new ViewProjectionMismatch('Invalid group order');
  const prior = new Map(working.groups?.map((group) => [group.id, group]));
  return {
    ...working,
    groups: order.map((id) => {
      const group = updates.get(id) ?? prior.get(id);
      if (!group)
        throw new ViewProjectionMismatch('Group replacement was not present');
      return group;
    }),
  };
}

function applyOrdinary(
  working: Projection,
  event: Ordinary,
  index: number,
): Projection {
  if (event.type === 'view-transition')
    return { ...working, transitions: [...(working.transitions ?? []), event] };
  if (event.type === 'view-groups') return applyGroups(working, event);
  if (event.type === 'view-directory')
    return { ...working, directory: event.directory };
  if (event.type === 'preview-invalidated')
    return {
      ...working,
      invalidations: new Map(working.invalidations).set(
        itemKey(event.itemRef),
        event.position,
      ),
    };
  if (event.type === 'view-left') {
    const key = itemKey(event.itemRef);
    const opened = new Set(working.opened);
    if (event.reason === 'opened') opened.add(key);
    else opened.delete(key);
    return {
      ...working,
      opened,
      items: working.items.filter((row) => itemKey(row.itemRef) !== key),
    };
  }
  if (event.type === 'view-row') {
    return index === -1
      ? working
      : {
          ...working,
          items: working.items.map((row, i) => (i === index ? event.row : row)),
        };
  }
  if (event.type === 'view-entered' || event.type === 'view-moved') {
    const key = itemKey(event.itemRef);
    const row =
      event.type === 'view-entered' ? event.row : working.items[index];
    if (!row)
      throw new ViewProjectionMismatch('Moved occurrence was not present');
    const items = working.items.filter((r) => itemKey(r.itemRef) !== key);
    const anchor = event.after && itemKey(event.after);
    const after =
      anchor === null
        ? -1
        : items.findIndex((r) => itemKey(r.itemRef) === anchor);
    if (anchor !== null && after < 0)
      throw new ViewProjectionMismatch('Anchor was not present');
    items.splice(after + 1, 0, row);
    const opened = new Set(working.opened);
    opened.delete(key);
    return {
      ...working,
      items,
      opened,
      positions: new Map(working.positions).set(key, event.position),
    };
  }
  if (event.type === 'count') return { ...working, count: event.count };
  const items = [...working.items];
  const previous = index === -1 ? undefined : items.splice(index, 1)[0];
  switch (event.type) {
    case 'left':
      break;
    case 'entered':
      items.splice(event.index, 0, event.row);
      break;
    case 'moved':
    case 'property': {
      const row = previous!;
      items.splice(event.type === 'moved' ? event.index : index, 0, {
        ...row,
        fields: { ...row.fields, ...event.fields },
      });
      break;
    }
  }
  return { ...working, items };
}
