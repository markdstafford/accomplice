import type { ItemRef } from '@accomplice/contract';
import { itemKey } from './reducer.js';

export type Decision = 'done' | 'mute';
export interface TriageQueue {
  readonly refs: readonly ItemRef[];
  readonly cursor: number;
  readonly outcomes: ReadonlyMap<string, Decision>;
}
export const currentItem = (queue: TriageQueue) => queue.refs[queue.cursor];
export function captureQueue(refs: readonly ItemRef[]): TriageQueue {
  return {
    refs: [...new Map(refs.map((ref) => [itemKey(ref), ref])).values()],
    cursor: 0,
    outcomes: new Map(),
  };
}
export function moveQueue(queue: TriageQueue, delta: -1 | 1): TriageQueue {
  if (!currentItem(queue)) return queue;
  const cursor = Math.max(0, queue.cursor + delta);
  return cursor === queue.cursor ? queue : { ...queue, cursor };
}
export function confirmDecision(
  queue: TriageQueue,
  ref: ItemRef,
  outcome: Decision,
  advance: boolean,
): TriageQueue {
  const key = itemKey(ref);
  if (!queue.refs.some((candidate) => itemKey(candidate) === key)) return queue;
  const current = currentItem(queue);
  return {
    ...queue,
    cursor:
      advance && current && key === itemKey(current)
        ? queue.cursor + 1
        : queue.cursor,
    outcomes: new Map(queue.outcomes).set(key, outcome),
  };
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
  for (const key of removed) outcomes.delete(key);
  return { refs, cursor, outcomes };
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
