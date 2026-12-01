import { expect, test } from 'vitest';
import { defaultGrouping as tuning } from '../tuning.js';
import {
  eventKey,
  qualifiesReference,
  qualifiesSimilarity,
} from './signals.js';
import { admitSignals, isRecurring } from '../guards/guards.js';

test('reference limits are inclusive, count units once, and ignore citations after the newer witness', () => {
  const a = { unit: 'a', message: 'a1', at: 0 },
    b = { unit: 'b', message: 'b1', at: tuning.referenceWindowMs };
  const few = [
    a,
    b,
    { ...a, message: 'a2' },
    ...Array.from({ length: 4 }, (_, i) => ({
      unit: String(i),
      message: 'm' + i,
      at: 1,
    })),
  ];
  expect(qualifiesReference(a, b, few, tuning)).toBe(true);
  expect(
    qualifiesReference(
      a,
      b,
      [...few, { unit: 'late', message: 'late', at: b.at + 1 }],
      tuning,
    ),
  ).toBe(true);
  expect(
    qualifiesReference(
      a,
      b,
      [...few, { unit: 'extra', message: 'x', at: 1 }],
      tuning,
    ),
  ).toBe(false);
  expect(qualifiesReference(a, { ...b, at: b.at + 1 }, few, tuning)).toBe(
    false,
  );
});
test('similarity boundaries and guards do not prevent independent explicit evidence', () => {
  expect(
    qualifiesSimilarity(0.65, tuning.similarityWindowMs, true, tuning),
  ).toBe(true);
  expect(
    qualifiesSimilarity(0.65, tuning.similarityWindowMs + 1, true, tuning),
  ).toBe(false);
  expect(qualifiesSimilarity(Infinity, 0, true, tuning)).toBe(false);
  expect(qualifiesSimilarity(0.99, 0, false, tuning)).toBe(false);
  const similarity = { code: 'similarity' as const, left: 'A', right: 'B' };
  const inbound = {
    code: 'slack_link' as const,
    left: 'A',
    right: 'B',
    hubRight: false,
  };
  expect(admitSignals([similarity], { kind: 'agent' }, {})).toEqual({
    admitted: [],
    codes: ['automated_start'],
  });
  expect(
    admitSignals([similarity, inbound], { kind: 'agent' }, {}).admitted,
  ).toEqual([inbound, similarity]);
  expect(admitSignals([{ ...inbound, hubRight: true }], {}, {})).toEqual({
    admitted: [],
    codes: ['hub'],
  });
  expect(
    isRecurring(
      'Weekly reminder',
      ['Weekly reminder', 'weekly reminder', 'Weekly   reminder'],
      tuning,
    ),
  ).toBe(true);
  expect(eventKey({ namespace: 'amp', identifier: 'thread' })).toBeUndefined();
  expect(
    eventKey({ namespace: 'amp', identifier: 'thread', nativeEvent: 'reply' }),
  ).not.toBe(
    eventKey({ namespace: 'amp', identifier: 'other', nativeEvent: 'reply' }),
  );
});
