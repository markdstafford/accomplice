import { expect, test } from 'vitest';
import { viewProperty } from './views.js';

test('property display wording does not change the underlying state or references', () => {
  const pending = {
    property: 'summary',
    state: 'pending',
    fallbackText: '👩🏽‍💻'.repeat(160),
  };
  expect(viewProperty.parse(pending)).toEqual(pending);
  expect(
    viewProperty.safeParse({ ...pending, fallbackText: '👩🏽‍💻'.repeat(161) })
      .success,
  ).toBe(false);
  expect(
    viewProperty.safeParse({ ...pending, property: 'state' }).success,
  ).toBe(false);
  const places = {
    property: 'places',
    state: 'set',
    stale: false,
    value: [{ itemKind: 'source-place', itemId: 'internal-ref' }],
    displayLabels: { names: ['#launch'], more: 0 },
  };
  expect(viewProperty.parse(places)).toEqual(places);
  for (const displayLabels of [
    { names: ['#launch', ' ', 'another'], more: 0 },
    { names: ['#launch'], more: -1 },
  ])
    expect(viewProperty.safeParse({ ...places, displayLabels }).success).toBe(
      false,
    );
  expect(viewProperty.safeParse({ ...places, property: 'state' }).success).toBe(
    false,
  );
});
