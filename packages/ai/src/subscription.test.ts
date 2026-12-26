import { expect, test } from 'vitest';
import {
  claudeCandidate,
  claudeRuntime,
  enabled,
  type Selection,
  type SubscriptionState,
} from './subscription.js';
import { cost } from './rates.js';

const selection: Selection = {
  task: 'conversation-summary',
  revisionId: 'synthetic:1',
  routeVersion: 3,
};
function state(): SubscriptionState {
  return {
    version: 1,
    generation: 1,
    evidence: 2,
    binding: {
      ...claudeRuntime,
      plan: 'team',
      model: claudeCandidate,
      revision: 4,
      identity: 'fixture',
      label: 'Fixture',
    },
    check: null,
    disabled: false,
    previouslyEnabled: [],
    grant: { evidence: 2, binding: 4, selections: [selection] },
    pause: null,
    incident: null,
  };
}

test('only the granted selection on the current binding is enabled', () => {
  const s = state();
  expect(enabled(s, selection)).toBe(true);
  expect(enabled(s, { ...selection, routeVersion: 4 })).toBe(false);
  expect(enabled({ ...s, evidence: 3 }, selection)).toBe(false);
  expect(enabled({ ...s, grant: null }, selection)).toBe(false);
  expect(
    enabled({ ...s, binding: { ...s.binding!, revision: 5 } }, selection),
  ).toBe(false);
});

test('Team list-price estimates are exact-model, measured and never actual charges', () => {
  const target = {
    kind: 'subscription',
    connectionId: 'claude-team',
    bindingRevision: 1,
  } as const;
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
  const ignoredCharge = { currency: 'USD', amount: 9 };
  const pricedModel = 'claude-haiku-4-5-20251001';
  expect(cost(target, pricedModel, usage, ignoredCharge, true)).toEqual({
    costKind: 'estimate',
    amount: 35,
    currency: 'USD',
  });
  expect(
    cost(target, claudeCandidate, usage, ignoredCharge, true).costKind,
  ).toBe('unknown');
  expect(
    cost(target, pricedModel, { ...usage, cacheWrite: null }, undefined, true)
      .costKind,
  ).toBe('unknown');
  expect(cost(target, pricedModel, usage, ignoredCharge, false).costKind).toBe(
    'unknown',
  );
});
