import { expect, it } from 'vitest';
import type {
  TopicLabel,
  TopicStatus,
  TopicWeight,
} from '@accomplice/contract';
import { weights } from './weight.js';

const cases = [
  ['active', ['owner'], 'high'],
  ['upcoming', ['owner'], 'medium'],
  ['archived', ['owner'], 'low'],
  ['active', ['contributor'], 'medium'],
  ['upcoming', ['contributor'], 'medium'],
  ['archived', ['contributor'], 'low'],
  ['active', ['following'], 'medium'],
  ['upcoming', ['following'], 'low'],
  ['archived', ['following'], 'low'],
  ['active', [], 'low'],
  ['upcoming', [], 'low'],
  ['archived', [], 'low'],
] satisfies [TopicStatus, TopicLabel[], TopicWeight][];

it.each(cases)('computes %s with %j', (status, labels, expected) => {
  expect(weights(status, labels, null)).toEqual({
    computedWeight: expected,
    effectiveWeight: expected,
    weightOverride: null,
  });
  for (const override of ['low', 'medium', 'high'] as const)
    expect(weights(status, labels, override).effectiveWeight).toBe(override);
});
it('uses the strongest label regardless of order', () => {
  expect(
    weights('active', ['following', 'contributor', 'owner'], null)
      .effectiveWeight,
  ).toBe('high');
});
