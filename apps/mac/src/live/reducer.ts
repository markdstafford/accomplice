import type {
  ItemRef,
  StreamEvent,
  ViewMarker,
  ViewRow,
  ViewSnapshot,
} from '@accomplice/contract';

interface Projection {
  readonly items: readonly ViewRow[];
  readonly count: number | null;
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
  readonly ordinaryPosition: number;
  /** Full event identities only at the current ordinary position, grouped by ref. */
  readonly seen: ReadonlyMap<string, ReadonlySet<string>>;
}

export const itemKey = ({ kind, id }: ItemRef) => JSON.stringify([kind, id]);

export function installViewSnapshot(snapshot: ViewSnapshot): ViewState {
  const projection = { items: snapshot.items, count: snapshot.count };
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
  return {
    ...state,
    working: state.committed,
    ordinaryPosition: -1,
    seen: new Map(),
  };
}

/** The SDK can acknowledge this checkpoint only after the caller commits the result. */
export function commitViewBatch(state: ViewState, event: CaughtUp): ViewState {
  const committed =
    state.viewId === 'scratch'
      ? { ...state.working, items: scratchOrder(state.working.items) }
      : state.working;
  return resetViewBatch({ ...state, committed, marker: event.marker });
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
  for (const key of keys) {
    withdrawnAt.set(key, event.position);
    seen.delete(key);
  }
  const remaining = (projection: Projection) =>
    projection.items.filter((row) => !keys.has(itemKey(row.itemRef)));
  const committed = remaining(state.committed);
  const working = remaining(state.working);
  const maskCount =
    committed.length !== state.committed.items.length ||
    working.length !== state.working.items.length;
  return {
    ...state,
    withdrawnAt,
    seen,
    committed: maskCount ? { items: committed, count: null } : state.committed,
    working: maskCount ? { items: working, count: null } : state.working,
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
  if (index < 0 && event.type !== 'entered' && event.type !== 'count')
    return state;
  if (event.type === 'entered' && itemKey(event.row.itemRef) !== key)
    throw new Error('Stream row reference mismatch');

  const seen = new Map(
    event.position === state.ordinaryPosition ? state.seen : undefined,
  );
  const previous = seen.get(key);
  const fingerprint = identity(event);
  if (previous?.has(fingerprint)) return state;
  seen.set(key, new Set(previous).add(fingerprint));
  return {
    ...state,
    ordinaryPosition: event.position,
    seen,
    working: applyOrdinary(state.working, event, index),
  };
}

function applyOrdinary(
  working: Projection,
  event: Ordinary,
  index: number,
): Projection {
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
