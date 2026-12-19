import type { ItemRef, ViewRow } from '@accomplice/contract';
import { itemKey } from './reducer.js';
import type { ChoiceResult } from './attention-actions.js';

export type Decision = 'done' | 'mute';
export interface TriageQueue {
  readonly refs: readonly ItemRef[];
  readonly cursor: number;
  readonly outcomes: ReadonlyMap<string, Decision>;
  readonly titles: ReadonlyMap<string, string>;
}
type CaptureRow = Pick<ViewRow, 'itemRef' | 'fields'>;

export function projectedTitles(rows: readonly CaptureRow[]) {
  const titles = new Map<string, string>();
  for (const { itemRef, fields } of rows)
    if (typeof fields.title === 'string')
      titles.set(itemKey(itemRef), fields.title);
  return titles;
}

export const currentItem = (queue: TriageQueue) => queue.refs[queue.cursor];
export function captureQueue(rows: readonly CaptureRow[]): TriageQueue {
  return {
    refs: [
      ...new Map(
        rows.map(({ itemRef }) => [itemKey(itemRef), itemRef]),
      ).values(),
    ],
    cursor: 0,
    outcomes: new Map(),
    titles: projectedTitles(rows),
  };
}

export function rememberTitles(
  queue: TriageQueue,
  updates: ReadonlyMap<string, string>,
): TriageQueue {
  let titles: Map<string, string> | undefined;
  for (const ref of queue.refs) {
    const key = itemKey(ref);
    const title = updates.get(key);
    if (title !== undefined && title !== queue.titles.get(key))
      (titles ??= new Map(queue.titles)).set(key, title);
  }
  return titles ? { ...queue, titles } : queue;
}
export function moveQueue(queue: TriageQueue, delta: -1 | 1): TriageQueue {
  if (!currentItem(queue)) return queue;
  const cursor = Math.max(0, queue.cursor + delta);
  return cursor === queue.cursor ? queue : { ...queue, cursor };
}
export function reconcileDecision(
  queue: TriageQueue,
  result: ChoiceResult,
  navigate: boolean,
): TriageQueue {
  const outcomes = new Map(queue.outcomes);
  const queued = new Set(queue.refs.map(itemKey));
  if (
    !result.items.some(({ ref }) => queued.has(itemKey(ref))) &&
    !queued.has(itemKey(result.selection.ref))
  )
    return queue;
  for (const { ref, activeChoice } of result.items) {
    const key = itemKey(ref);
    if (!queued.has(key)) continue;
    if (activeChoice) outcomes.set(key, activeChoice.kind);
    else outcomes.delete(key);
  }
  const origin = itemKey(result.selection.ref);
  const index = queue.refs.findIndex((ref) => itemKey(ref) === origin);
  let cursor = queue.cursor;
  if (navigate && index >= 0) {
    if (result.selection.intent === 'return') cursor = index;
    if (result.selection.intent === 'advance' && cursor === index) cursor++;
  }
  return { ...queue, cursor, outcomes };
}
export function withdrawFromQueue(
  queue: TriageQueue,
  removed: ReadonlySet<string>,
): TriageQueue {
  const refs = queue.refs.filter((ref) => !removed.has(itemKey(ref)));
  if (refs.length === queue.refs.length) return queue;
  const cursor =
    queue.cursor -
    queue.refs.slice(0, queue.cursor).filter((ref) => removed.has(itemKey(ref)))
      .length;
  const outcomes = new Map(queue.outcomes);
  const titles = new Map(queue.titles);
  for (const key of removed) {
    outcomes.delete(key);
    titles.delete(key);
  }
  return { refs, cursor, outcomes, titles };
}
export function tallyQueue(queue: TriageQueue) {
  let done = 0,
    muted = 0;
  for (const value of queue.outcomes.values()) {
    if (value === 'done') done++;
    else muted++;
  }
  return { done, muted, undecided: queue.refs.length - done - muted };
}
