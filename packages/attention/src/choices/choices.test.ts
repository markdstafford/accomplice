import { expect, test } from 'vitest';
import { mergeCoverage } from './merge.js';
import { arrivedAfterChoice } from './new-asks.js';

test('only full coverage has a winner and only writer sequence orders choices', () => {
  const a = { actionId: 'done', sequence: 1, messageId: 'a', occurredAt: 10 };
  const b = { actionId: 'mute', sequence: 2, messageId: 'b', occurredAt: 1 };
  expect(mergeCoverage(['a', 'b', 'c'], [a, b])).toEqual({
    winner: undefined,
    partial: true,
  });
  expect(mergeCoverage(['a', 'b'], [a, b])).toEqual({
    winner: b,
    partial: false,
  });
  expect(mergeCoverage(['a'], [a, b])).toEqual({ winner: a, partial: false });
  expect(mergeCoverage(['c'], [a, b])).toEqual({
    winner: undefined,
    partial: false,
  });
});

test('admission time, edits and restorations cannot move an ask beyond the choice boundary', () => {
  const choice = { occurredAt: 50, historyPosition: 10 };
  const ask = {
    kind: 'message',
    id: 'm',
    firstArrival: 50,
    restored: false,
    edited: false,
  } as const;
  expect(arrivedAfterChoice(ask, choice, 10)).toBe(false);
  expect(arrivedAfterChoice(ask, choice, undefined)).toBe(false);
  expect(arrivedAfterChoice(ask, choice, 11)).toBe(true);
  expect(arrivedAfterChoice({ ...ask, firstArrival: 49 }, choice, 11)).toBe(
    false,
  );
  expect(arrivedAfterChoice({ ...ask, restored: true }, choice, 11)).toBe(
    false,
  );
  expect(arrivedAfterChoice({ ...ask, edited: true }, choice, 11)).toBe(false);
});
