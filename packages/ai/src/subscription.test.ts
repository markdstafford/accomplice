import { describe, expect, test } from 'vitest';
import {
  billing,
  claudeCandidate,
  claudeRuntime,
  enabled,
  policyStatus,
  type Policy,
  type Selection,
  type SubscriptionState,
} from './subscription.js';
import { cost } from './rates.js';

const selection: Selection = {
  task: 'conversation-summary',
  revisionId: 'synthetic:1',
  routeVersion: 3,
};
const bare: Policy = {
  owner: 'owner',
  binding: 4,
  permission: true,
  permissionSource: 'workspace-policy',
  permissionObservedAt: 10,
  observedAt: 12,
  source: 'quota-settings',
  expiresAt: 100,
  allowance: 'available',
  extraUsage: 'disabled',
  usesCredits: false,
};
function state(policy: Policy | null = bare): SubscriptionState {
  return {
    version: 1,
    generation: 1,
    evidence: 2,
    policy,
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
    authorization: null,
    grant: { evidence: 2, binding: 4, selections: [selection] },
    recovery: null,
    pause: null,
    incident: null,
  };
}

describe('recorded Team billing exposure', () => {
  const cases = [
    ['available', 'disabled', ['included', 'unknown', 'unknown']],
    ['available', 'enabled', ['unknown', 'charged', 'unknown']],
    ['available', 'unknown', ['unknown', 'charged', 'unknown']],
    ['unavailable', 'disabled', ['unknown', 'unknown', 'unknown']],
    ['unavailable', 'enabled', ['unknown', 'charged', 'unknown']],
    ['unavailable', 'unknown', ['unknown', 'charged', 'unknown']],
    ['unknown', 'disabled', ['unknown', 'unknown', 'unknown']],
    ['unknown', 'enabled', ['unknown', 'charged', 'unknown']],
    ['unknown', 'unknown', ['unknown', 'charged', 'unknown']],
  ] as const;
  test.each(cases)(
    '%s allowance, extra usage %s, and each credit observation',
    (allowance, extraUsage, expected) => {
      expect(
        [false, true, null].map((usesCredits) =>
          billing({ allowance, extraUsage, usesCredits }),
        ),
      ).toEqual(expected);
    },
  );
});

test('enablement needs current affirmative evidence for the same immutable binding', () => {
  expect(enabled(state(), selection, 99)).toBe(true);
  for (const [policy, now, status] of [
    [null, 12, 'missing'],
    [{ ...bare, binding: 3 }, 12, 'mismatched'],
    [{ ...bare, permission: false }, 12, 'denied'],
    [bare, 100, 'expired'],
  ] as const) {
    const s = state(policy);
    expect(policyStatus(s, now)).toBe(status);
    expect(enabled(s, selection, now)).toBe(false);
  }
});

test.each(['charged', 'unknown'] as const)(
  '%s needs separate authorization for evidence, expiry and route',
  (category) => {
    const s = state({
      ...bare,
      extraUsage: 'enabled',
      usesCredits: category === 'charged',
    });
    expect(enabled(s, selection, 40)).toBe(false);
    s.authorization = {
      binding: 4,
      evidence: 2,
      selections: [selection],
      expiresAt: 80,
      category,
    };
    expect(enabled({ ...s, grant: null }, selection, 40)).toBe(false);
    expect(enabled(s, selection, 40)).toBe(true);
    expect(enabled(s, { ...selection, routeVersion: 4 }, 40)).toBe(false);
    expect(enabled({ ...s, evidence: 3 }, selection, 40)).toBe(false);
    expect(enabled(s, selection, 80)).toBe(false);
    s.authorization.expiresAt = 101;
    expect(enabled(s, selection, 40)).toBe(false);
  },
);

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
