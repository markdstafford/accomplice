import {
  marker,
  viewSnapshot,
  type StreamEvent,
  type ViewRow,
} from '@accomplice/contract';
import { expect, test } from 'vitest';
import {
  applyViewEvent,
  commitViewBatch,
  installViewSnapshot,
  itemKey,
  resetViewBatch,
} from './reducer.js';

const ref = (id: string, kind = 'scratch') => ({ id, kind });
const row = (id: string, rank: number, title = id): ViewRow => ({
  itemRef: ref(id),
  fields: { title, rank },
});
const snapshot = (items: readonly ViewRow[], viewId = 'scratch') =>
  viewSnapshot.parse({ items, count: items.length, viewId, marker: 'before' });
const entered = (
  position: number,
  item: ViewRow,
  index = 0,
  viewId = 'scratch',
): StreamEvent => ({
  type: 'entered',
  viewId,
  position,
  itemRef: item.itemRef,
  row: item,
  index,
});
const withdrawn = (
  position: number,
  ...itemRefs: ReturnType<typeof ref>[]
): StreamEvent => ({
  type: 'withdrawn',
  position,
  itemRefs,
  early: true,
});
const caughtUp = (position: number) => ({
  type: 'caught-up' as const,
  position,
  marker: marker.parse('after'),
});

test('ordinary updates stage fields, placement and counts until an explicit commit', () => {
  const initial = installViewSnapshot(
    snapshot([row('a', 1), row('b', 2)], 'other'),
  );
  const frames: StreamEvent[] = [
    entered(1, row('c', 99), 1, 'other'),
    entered(2, row('c', 99, 'upserted'), 0, 'other'),
    {
      type: 'moved',
      viewId: 'other',
      position: 3,
      itemRef: ref('b'),
      index: 0,
      fields: { detail: 'moved' },
    },
    {
      type: 'property',
      position: 4,
      itemRef: ref('a'),
      fields: { title: 'edited' },
    },
    { type: 'left', viewId: 'other', position: 5, itemRef: ref('c') },
    { type: 'count', viewId: 'other', position: 6, count: 2 },
  ];
  const batch = frames.reduce(applyViewEvent, initial);
  expect(batch.committed).toBe(initial.committed);
  expect(batch.marker).toBe(initial.marker);
  const committed = commitViewBatch(batch, caughtUp(6));
  expect(committed.marker).toBe('after');
  expect(committed.committed).toEqual({
    items: [
      { ...row('b', 2), fields: { ...row('b', 2).fields, detail: 'moved' } },
      row('a', 1, 'edited'),
    ],
    count: 2,
  });
  expect(committed.working).toBe(committed.committed);
});

test('one position allows distinct frames and suppresses equivalent wire repeats', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)]));
  const changed = applyViewEvent(initial, {
    type: 'property',
    position: 2,
    itemRef: ref('a'),
    fields: { x: 1, y: 2 },
  });
  const changedAgain = applyViewEvent(changed, {
    type: 'property',
    position: 2,
    itemRef: ref('a'),
    fields: { x: 3 },
  });
  expect(
    applyViewEvent(changedAgain, {
      type: 'property',
      position: 2,
      itemRef: ref('a'),
      fields: { y: 2, x: 1 },
    }),
  ).toBe(changedAgain);
  const counted = applyViewEvent(changedAgain, {
    type: 'count',
    position: 2,
    viewId: 'scratch',
    count: 1,
  });
  expect(counted.working.items[0]?.fields).toMatchObject({ x: 3, y: 2 });
  expect(counted.working.count).toBe(1);
  expect(applyViewEvent(counted, entered(1, row('earlier', 3)))).toBe(counted);
});

test('withdrawal purges both projections and fingerprints without advancing an ordinary watermark', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1), row('b', 2)]));
  const edited = applyViewEvent(initial, {
    type: 'property',
    position: 4,
    itemRef: ref('a'),
    fields: { title: 'do not retain' },
  });
  const purge = applyViewEvent(
    edited,
    withdrawn(8, ref('a'), ref('a', 'other')),
  );
  expect(purge.marker).toBe(initial.marker);
  expect(purge.committed).toEqual({ items: [row('b', 2)], count: null });
  expect(purge.working).toEqual(purge.committed);
  expect(purge.seen.has(itemKey(ref('a')))).toBe(false);
  expect(purge.withdrawnAt.get(itemKey(ref('a', 'other')))).toBe(8);
  const lower = applyViewEvent(purge, {
    type: 'property',
    position: 5,
    itemRef: ref('b'),
    fields: { title: 'permitted' },
  });
  expect(lower.working.items).toEqual([row('b', 2, 'permitted')]);
  expect(lower.committed.items).toEqual([row('b', 2)]);
});

test('partial replay cannot resurrect a purge and replays legitimate re-entry on retry', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)]));
  const purge = withdrawn(8, ref('a'));
  const partial = [purge, entered(9, row('a', 4, 'restored'))].reduce(
    applyViewEvent,
    initial,
  );
  const reset = resetViewBatch(partial);
  expect(reset.working).toEqual({ items: [], count: null });
  expect(reset.marker).toBe(initial.marker);
  expect(applyViewEvent(reset, purge)).toBe(reset);
  expect(applyViewEvent(reset, entered(8, row('a', 7, 'stale')))).toBe(reset);
  expect(
    applyViewEvent(reset, {
      type: 'moved',
      position: 9,
      viewId: 'scratch',
      itemRef: ref('a'),
      index: 0,
    }),
  ).toBe(reset);

  const frames: StreamEvent[] = [
    purge,
    entered(9, row('a', 4, 'restored')),
    {
      type: 'property',
      position: 10,
      itemRef: ref('a'),
      fields: { title: 'current' },
    },
    { type: 'count', position: 10, viewId: 'scratch', count: 1 },
  ];
  const commit = commitViewBatch(
    frames.reduce(applyViewEvent, reset),
    caughtUp(10),
  );
  expect(commit.committed).toEqual({
    items: [row('a', 4, 'current')],
    count: 1,
  });
  expect(
    commitViewBatch(frames.reduce(applyViewEvent, commit), caughtUp(10)),
  ).toEqual(commit);
});

test('withdrawal supersedes an item purge before legitimate re-entry', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)]));
  const purged = applyViewEvent(initial, {
    type: 'preview-invalidated',
    position: 7,
    itemRef: ref('a'),
    purge: true,
  });
  expect(purged.previewPurges?.get(itemKey(ref('a')))).toBe(7);
  const dropped = applyViewEvent(purged, withdrawn(8, ref('a')));
  expect(dropped.withdrawnAt.get(itemKey(ref('a')))).toBe(8);
  const restored = commitViewBatch(
    applyViewEvent(dropped, entered(9, row('a', 1))),
    { type: 'caught-up', position: 9, marker: initial.marker },
  );
  expect(restored.committed.items).toEqual([row('a', 1)]);
  expect(restored.previewPurges?.has(itemKey(ref('a')))).toBe(false);
});

test('off-view withdrawal leaves the count alone and a replacement snapshot clears barriers', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)]));
  const outside = ref('a', 'other');
  const offView = applyViewEvent(initial, withdrawn(10, outside));
  expect(offView.committed).toBe(initial.committed);
  expect(offView.working).toBe(initial.working);
  expect(
    applyViewEvent(offView, entered(8, { ...row('a', 2), itemRef: outside })),
  ).toBe(offView);
  const replacement = installViewSnapshot(
    snapshot([row('a', 5, 'replacement')]),
  );
  expect(replacement.withdrawnAt.size).toBe(0);
  expect(replacement.committed.items).toEqual([row('a', 5, 'replacement')]);
});

test('scratch commits the projection rank and ID order despite simultaneous final indices', () => {
  const initial = installViewSnapshot(
    snapshot([row('a', 1), row('b', 2), row('c', 3), row('d', 4)]),
  );
  // The service sends each move's index relative to its final projection.
  // Sequential splices yield c,a,d,b here; the service snapshot is c,d,a,b.
  const frames: StreamEvent[] = [
    {
      type: 'moved',
      viewId: 'scratch',
      position: 5,
      itemRef: ref('a'),
      index: 2,
      fields: { rank: 5 },
    },
    {
      type: 'moved',
      viewId: 'scratch',
      position: 6,
      itemRef: ref('b'),
      index: 3,
      fields: { rank: 5 },
    },
    { type: 'count', viewId: 'scratch', position: 7, count: 4 },
  ];
  // a/b share rank; the service snapshot breaks the tie by ascending id.
  const expected = snapshot([
    row('c', 3),
    row('d', 4),
    row('a', 5),
    row('b', 5),
  ]);
  const batch = frames.reduce(applyViewEvent, initial);
  expect(batch.working.items.map((item) => item.itemRef.id)).toEqual([
    'c',
    'a',
    'd',
    'b',
  ]);
  expect(commitViewBatch(batch, caughtUp(7)).committed).toEqual({
    items: expected.items,
    count: expected.count,
  });
});

test('control frames and events for other views do not change the projection', () => {
  const state = installViewSnapshot(snapshot([row('a', 1)]));
  for (const event of [
    caughtUp(20),
    { type: 'heartbeat', position: 20 },
    { type: 'snapshot-required', position: 1, reason: 'ahead-of-head' },
    { type: 'count', position: 1, viewId: 'another', count: 99 },
  ] as const) {
    expect(applyViewEvent(state, event)).toBe(state);
  }
});

test('cosmetic wording invalidation keeps the current list and document until the new read', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)], 'local-all'));
  const cosmetic = applyViewEvent(initial, {
    type: 'preview-content-invalidated',
    position: 2,
    soft: true,
  });
  expect(cosmetic.committed).toBe(initial.committed);
  expect(cosmetic.previewContentAt).toBe(2);
  expect(cosmetic.previewHeld).toBeUndefined();
  expect(cosmetic.previewResetAt).toBeUndefined();
  const loss = applyViewEvent(cosmetic, {
    type: 'preview-content-invalidated',
    position: 3,
  });
  expect(loss.previewHeld).toBe(true);
  const newer = applyViewEvent(loss, {
    type: 'preview-content-invalidated',
    position: 4,
    soft: true,
  });
  expect(newer.previewHeld).toBe(true);
  expect(newer.previewResetAt).toBe(3);
  expect(commitViewBatch(newer, caughtUp(4)).previewHeld).toBe(false);
});

test('artwork proof loss does not purge the readable document or change the ordinary refresh stamp', () => {
  const initial = installViewSnapshot(snapshot([row('a', 1)], 'local-all'));
  const loss = applyViewEvent(initial, {
    type: 'preview-content-invalidated',
    position: 2,
    emojiOnly: true,
  });
  expect(loss.previewEmojiAt).toBe(2);
  expect(loss.previewContentAt).toBeUndefined();
  expect(loss.previewHeld).toBeUndefined();
  expect(loss.committed).toBe(initial.committed);
});
