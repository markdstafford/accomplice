import { expect, test } from 'vitest';
import {
  conversationAsks,
  conversationQuery,
  conversationResponseFor,
  ask,
} from './conversations.js';

const outstanding = {
  id: 'ask-one',
  since: 123,
  kind: 'decision',
  asker: {
    itemKind: 'participant',
    itemId: '00000000-0000-4000-8000-000000000001',
  },
  text: 'Choose a rollout size',
  status: 'outstanding',
  restored: false,
  mergeOrigin: false,
};

test('decodes only the ordered opt-in selectors', () => {
  const selectors = [
    'asks',
    'generated,asks',
    'lifecycle,asks',
    'generated,lifecycle,asks',
  ] as const;
  expect(new Set(selectors.map(conversationResponseFor)).size).toBe(4);
  for (const properties of selectors)
    expect(conversationQuery.parse({ properties })).toEqual({ properties });
  expect(
    conversationQuery.safeParse({ properties: 'asks,generated' }).success,
  ).toBe(false);
});

test('keeps pending, assessed empty, and ranked asks distinct', () => {
  expect(
    conversationAsks.safeParse({
      state: 'pending',
      stale: false,
      checking: false,
    }).success,
  ).toBe(true);
  expect(
    conversationAsks.safeParse({
      state: 'pending',
      stale: false,
      checking: true,
    }).success,
  ).toBe(false);
  expect(
    conversationAsks.safeParse({
      state: 'empty',
      stale: false,
      checking: true,
      handled: [],
    }).success,
  ).toBe(false);
  expect(ask.safeParse({ ...outstanding, status: 'handled' }).success).toBe(
    false,
  );
  expect(
    ask.safeParse({ ...outstanding, status: 'handled', handledReason: 'moot' })
      .success,
  ).toBe(true);
  expect(ask.safeParse({ ...outstanding, handledReason: 'moot' }).success).toBe(
    false,
  );
  const ranked = {
    state: 'set',
    stale: true,
    checking: true,
    handled: [],
    value: [outstanding],
  };
  expect(
    conversationAsks.safeParse({ ...ranked, headlineAskId: outstanding.id })
      .success,
  ).toBe(true);
  expect(
    conversationAsks.safeParse({
      ...ranked,
      headlineAskId: 'not-the-first-ask',
    }).success,
  ).toBe(false);
});
