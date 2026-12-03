import { expect, test } from 'vitest';
import { marker, type StreamEvent, type ViewRow } from '@accomplice/contract';
import {
  applyViewEvent,
  commitViewBatch,
  installViewSnapshot,
  itemKey,
  resetViewBatch,
} from './reducer.js';

const row = (id: string, unread = true): ViewRow => ({
  itemRef: { kind: 'conversation', id },
  occurrenceId: id,
  unread,
  fields: { title: 'Synthetic ' + id },
});
const [a, b, c] = ['alpha', 'bravo', 'charlie'].map((id) => row(id)) as [
  ViewRow,
  ViewRow,
  ViewRow,
];
const viewId = 'local-catch-up';
const initial = () =>
  installViewSnapshot({
    viewId,
    items: [a, b],
    count: 2,
    marker: marker.parse('base'),
  });
const apply = (events: StreamEvent[]) =>
  events.reduce(applyViewEvent, initial());
const caught = {
  type: 'caught-up' as const,
  marker: marker.parse('current'),
  position: 8,
};

test('anchored placements stage until acknowledged and opened rows are distinguished from ordinary departures', () => {
  const state = apply([
    {
      type: 'view-entered',
      position: 2,
      viewId,
      itemRef: c.itemRef,
      row: c,
      after: a.itemRef,
    },
    {
      type: 'view-moved',
      position: 3,
      viewId,
      itemRef: b.itemRef,
      after: null,
    },
    {
      type: 'view-left',
      position: 4,
      viewId,
      itemRef: a.itemRef,
      reason: 'opened',
    },
    { type: 'preview-invalidated', position: 5, itemRef: a.itemRef },
  ]);
  expect(state.committed.items).toEqual([a, b]);
  expect(commitViewBatch(state, caught).committed.items).toEqual([b, c]);
  expect(
    commitViewBatch(state, caught).committed.opened?.has(itemKey(a.itemRef)),
  ).toBe(true);
  expect(
    commitViewBatch(state, caught).committed.invalidations?.get(
      itemKey(a.itemRef),
    ),
  ).toBe(5);
});

test('withdrawal immediately purges staged and confirmed rows and blocks older events after a replay retry', () => {
  const withdrawal = {
    type: 'withdrawn' as const,
    position: 7,
    itemRefs: [a.itemRef, c.itemRef],
    early: true,
  };
  const entered = {
    type: 'view-entered' as const,
    position: 6,
    viewId,
    itemRef: c.itemRef,
    row: c,
    after: b.itemRef,
  };
  const state = resetViewBatch(apply([entered, withdrawal]));
  expect(state.committed.items).toEqual([b]);
  expect(applyViewEvent(state, entered)).toBe(state);
  expect(state.withdrawnAt.get(itemKey(c.itemRef))).toBe(7);
});
