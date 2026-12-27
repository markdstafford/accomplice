import { expect, test } from 'vitest';
import { cost } from './rates.js';

test('a subscription call shows a list price only for a known model, and never a charge', () => {
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
  const ignoredCharge = { currency: 'USD', amount: 9 };
  const priced = 'claude-haiku-4-5-20251001';
  const price = (model: string, tokens: typeof usage, eligible: boolean) =>
    cost('subscription', model, tokens, ignoredCharge, eligible);
  expect(price(priced, usage, true)).toEqual({
    costKind: 'estimate',
    amount: 35,
    currency: 'USD',
  });
  expect(price('claude-haiku-5-5', usage, true).costKind).toBe('unknown');
  expect(
    price(priced, { ...usage, cacheWrite: null as never }, true).costKind,
  ).toBe('unknown');
  expect(price(priced, usage, false).costKind).toBe('unknown');
});
