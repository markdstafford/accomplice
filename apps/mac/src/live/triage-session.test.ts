import { expect, test } from 'vitest';
import { itemKey } from './reducer.js';
import {
  captureQueue,
  reconcileDecision,
  type Decision,
  type TriageQueue,
  currentItem,
  moveQueue,
  rememberTitles,
  tallyQueue,
  withdrawFromQueue,
} from './triage-session.js';

const ref = (id: string) => ({ kind: 'conversation', id });
const [a, b, c] = ['a', 'b', 'c'].map(ref) as [
  ReturnType<typeof ref>,
  ReturnType<typeof ref>,
  ReturnType<typeof ref>,
];
const keys = (...refs: ReturnType<typeof ref>[]) => new Set(refs.map(itemKey));
const capture = (...refs: ReturnType<typeof ref>[]) =>
  captureQueue(refs.map((itemRef) => ({ itemRef, fields: {} })));
const confirmDecision = (
  queue: TriageQueue,
  item: ReturnType<typeof ref>,
  choice: Decision,
  navigate: boolean,
) =>
  reconcileDecision(
    queue,
    {
      kind: 'apply',
      receiptId: choice,
      items: [
        {
          ref: item,
          activeChoice: { kind: choice, actionId: choice },
          scopeVersion: 'scope',
          checking: false,
        },
      ],
      choice,
      selection: { ref: item, intent: 'advance' },
    },
    navigate,
  );

test('capture is distinct and ordered; decisions replace one outcome; completion has no second pass', () => {
  let state = capture(a, a, b, c);
  expect(state.refs).toEqual([a, b, c]);
  expect(moveQueue(state, -1)).toBe(state);
  state = confirmDecision(state, a, 'done', true);
  expect(currentItem(state)).toBe(b);
  state = moveQueue(state, -1);
  state = confirmDecision(state, a, 'mute', true);
  expect(tallyQueue(state)).toEqual({ done: 0, muted: 1, undecided: 2 });
  state = moveQueue(moveQueue(state, 1), 1);
  expect(currentItem(state)).toBeUndefined();
  expect(moveQueue(state, -1)).toBe(state);
  state = reconcileDecision(
    state,
    {
      kind: 'undo',
      undoneId: 'mute',
      receiptId: 'restore',
      items: [
        {
          ref: a,
          activeChoice: { kind: 'done', actionId: 'done' },
          scopeVersion: 'scope',
          checking: false,
        },
        {
          ref: ref('not queued'),
          activeChoice: { kind: 'mute', actionId: 'external' },
          scopeVersion: 'scope',
          checking: false,
        },
      ],
      selection: { ref: a, intent: 'return' },
    },
    true,
  );
  expect(currentItem(state)).toBe(a);
  expect(tallyQueue(state)).toEqual({ done: 1, muted: 0, undecided: 2 });
  state = reconcileDecision(
    state,
    {
      kind: 'clear',
      undoneId: 'done',
      receiptId: 'clear',
      items: [
        { ref: a, activeChoice: null, scopeVersion: 'scope', checking: false },
      ],
      selection: { ref: a, intent: 'stay' },
    },
    true,
  );
  expect(currentItem(state)).toBe(a);
  expect(tallyQueue(state)).toEqual({ done: 0, muted: 0, undecided: 3 });
  expect(tallyQueue(capture())).toEqual({
    done: 0,
    muted: 0,
    undecided: 0,
  });
});

test('withdrawal removes a decision, jumps to the original successor, and ignores late confirmations', () => {
  let state = confirmDecision(capture(a, b, c), a, 'done', true);
  state = withdrawFromQueue(state, keys(a, b));
  expect(currentItem(state)).toBe(c);
  expect(confirmDecision(state, a, 'mute', true)).toBe(state);
  expect(tallyQueue(state)).toEqual({ done: 0, muted: 0, undecided: 1 });
  state = moveQueue(state, 1);
  expect(currentItem(withdrawFromQueue(state, keys(c)))).toBeUndefined();
});

test('a receipt records an outcome after navigation without advancing a different item', () => {
  const queue = moveQueue(capture(a, b), 1);
  const confirmed = confirmDecision(queue, a, 'done', false);
  expect(currentItem(confirmed)).toBe(b);
  expect(tallyQueue(confirmed)).toEqual({ done: 1, muted: 0, undecided: 1 });
});

test('only captured, still authorized items keep a title', () => {
  const queue = captureQueue([{ itemRef: a, fields: { title: 'Original' } }]);
  expect(queue.titles.get(itemKey(a))).toBe('Original');
  const updates = new Map([
    [itemKey(a), 'Renamed'],
    [itemKey(b), 'New match'],
  ]);
  const decided = confirmDecision(
    rememberTitles(queue, updates),
    a,
    'done',
    true,
  );
  expect([...decided.titles]).toEqual([[itemKey(a), 'Renamed']]);
  const withdrawn = withdrawFromQueue(decided, keys(a));
  expect(withdrawn.titles.size).toBe(0);
  expect(rememberTitles(withdrawn, updates)).toBe(withdrawn);
});
