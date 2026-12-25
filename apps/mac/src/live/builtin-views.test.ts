import { expect, test } from 'vitest';
import { marker, type StreamEvent, type ViewRow } from '@accomplice/contract';
import {
  applyViewEvent,
  commitViewBatch,
  installViewSnapshot,
  itemKey,
  resetViewBatch,
} from './reducer.js';

import {
  actedOccurrence,
  displayRows,
  occurrenceKey,
  pickOccurrence,
} from './occurrences.js';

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

test('groups commit with final placements; duplicate occurrences never double count', () => {
  const groups = [
    {
      id: 'g-launch',
      label: 'Launch',
      count: 2,
      items: [a.itemRef, b.itemRef],
    },
    { id: 'g-docs', label: 'Docs', count: 1, items: [a.itemRef] },
  ];
  const state = installViewSnapshot({
    viewId,
    items: [a, b],
    count: 2,
    groups,
    marker: marker.parse('prior'),
  });
  const left: StreamEvent = {
    type: 'view-left',
    viewId,
    position: 6,
    itemRef: a.itemRef,
    reason: 'ordinary',
  };
  const edit: StreamEvent = {
    type: 'view-groups',
    viewId,
    position: 7,
    order: ['g-launch'],
    replacements: [{ ...groups[0]!, count: 1, items: [b.itemRef] }],
  };
  const placed = applyViewEvent(state, left);
  expect(() => commitViewBatch(placed, caught)).toThrow(
    'Invalid group placement',
  );
  const staged = applyViewEvent(placed, edit);
  expect(applyViewEvent(staged, edit)).toBe(staged);
  expect(staged.committed.groups).toEqual(groups);
  const committed = commitViewBatch(staged, caught);
  expect(committed.committed.groups).toEqual(edit.replacements);
  const flatten = (rows: ViewRow[], grouped: typeof groups) =>
    displayRows(rows, grouped).map((row) => ({
      key: occurrenceKey(row),
      item: itemKey(row.itemRef),
    }));
  const before = flatten([a, b], groups);
  const after = flatten([b], edit.replacements);
  expect(pickOccurrence(before[0]!.key, before, after)).toBe(after[0]!.key);
  expect(pickOccurrence(before[0]!.key, before, before, true)).toBe(
    before[1]!.key,
  );
  const keptInDocs = flatten(
    [a, b],
    [{ ...groups[0]!, count: 1, items: [b.itemRef] }, groups[1]!],
  );
  expect(pickOccurrence(before[0]!.key, before, keptInDocs)).toBe(
    keptInDocs[1]!.key,
  );
  // A different occurrence of alpha is never "next", even if it is
  // immediately after the acted-on slot.
  const [alpha, bravo, alphaAgain] = before as [
    (typeof before)[number],
    (typeof before)[number],
    (typeof before)[number],
  ];
  const origin = { item: alpha.item, occurrence: alpha.key };
  const charlie = { key: 'new', item: itemKey(c.itemRef) };
  expect(
    actedOccurrence(
      origin,
      [alpha, alphaAgain, bravo],
      [alphaAgain, bravo],
      'advance',
    ),
  ).toBe(bravo.key);
  expect(
    actedOccurrence(
      origin,
      [bravo, alpha, alphaAgain],
      [bravo, alphaAgain],
      'advance',
    ),
  ).toBe(bravo.key);
  expect(
    actedOccurrence(origin, before, [alphaAgain, charlie], 'advance'),
  ).toBe(charlie.key);
  expect(actedOccurrence(origin, before, [alphaAgain], 'advance')).toBe(
    alphaAgain.key,
  );
  expect(actedOccurrence(origin, before, [alphaAgain, bravo], 'stay')).toBe(
    alphaAgain.key,
  );
  expect(actedOccurrence(origin, before, [alphaAgain, alpha], 'return')).toBe(
    alpha.key,
  );
  expect(actedOccurrence(origin, before, [bravo], 'return')).toBeUndefined();
  expect(actedOccurrence(origin, before, [], 'advance')).toBeUndefined();
});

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

test('distinct moves reorder admitted occurrences without replacing their groups', () => {
  const groups = [
    { id: 'g-both', label: 'Both', count: 2, items: [a.itemRef, b.itemRef] },
    { id: 'g-alpha', label: 'Alpha', count: 1, items: [a.itemRef] },
  ];
  const state = installViewSnapshot({
    viewId,
    items: [a, b],
    count: 2,
    groups,
    marker: marker.parse('prior'),
  });
  const moved = applyViewEvent(state, {
    type: 'view-moved',
    viewId,
    itemRef: b.itemRef,
    position: 7,
    after: null,
  });
  expect(moved.committed.groups).toEqual(groups);
  expect(commitViewBatch(moved, caught).committed.groups).toEqual([
    { ...groups[0], items: [b.itemRef, a.itemRef] },
    groups[1],
  ]);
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
