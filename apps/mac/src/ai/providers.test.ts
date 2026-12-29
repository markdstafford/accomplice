import { describe, expect, test } from 'vitest';
import { signInResult } from './connect-form.js';
import type { Connection, Profile, Step } from './labels.js';
import {
  areas,
  billingLine,
  disconnectEffect,
  modelLabel,
  modelName,
  providerNames,
  providerStop,
} from './providers.js';

const connection = (value: Partial<Connection> = {}): Connection => ({
  id: 'claude',
  kind: 'claude-subscription',
  label: 'Claude',
  endpointId: null,
  state: 'active',
  billing: 'subscription',
  version: 1,
  capabilities: { listsModels: true },
  account: 'sam@example.com · Example Co',
  reason: null,
  nextCheckAtMs: null,
  health: null,
  review: null,
  signIn: null,
  ...value,
});
const api = (value: Partial<Connection> = {}) =>
  connection({
    id: 'router',
    kind: 'api',
    label: 'OpenRouter API key',
    endpointId: 'endpoint',
    billing: 'pay-as-you-go',
    account: null,
    keyEnding: '91c0',
    ...value,
  });
const used = {
  disposition: 'retrying',
  checking: false,
  usedByEnabledCheck: true,
} as const;
const now = 1_000_000;
const minutes = (count: number) => now + count * 60_000;

describe('what a stopped provider says', () => {
  const again = 'Accomplice will try again';
  test.each([
    ['sign-in-required', 'Claude signed you out.', 'sign-in'],
    ['account-changed', 'Claude needs you to sign in again.', 'sign-in'],
    [
      'account-unverified',
      'Claude needs attention. Accomplice could not verify this account.',
      'check',
    ],
    [
      'version-unsupported',
      'Claude needs attention. Accomplice needs Claude Code 2.1.328 or later. Install or update it, then choose Check connection.',
      'check',
    ],
    [
      'isolation-unverified',
      "Claude needs attention. Accomplice can't confirm that Claude Code is safe to use. This can happen after Claude Code updates. Update Accomplice, then choose Check connection.",
      'check',
    ],
    [
      'connection-unchecked',
      'Claude needs attention. Check the connection before using this model.',
      'check',
    ],
    [
      'key-rejected',
      'Claude needs attention. The provider rejected the API key or its permissions.',
      'replace-key',
    ],
    [
      'key-missing',
      'Claude needs attention. Add an API key for this provider.',
      'replace-key',
    ],
    [
      'allowance-reached',
      `Claude reached its usage or spending limit. ${again} soon.`,
      'retry',
    ],
    ['rate-limited', `Claude is limiting requests. ${again} soon.`, undefined],
    [
      'not-responding',
      "Claude isn't answering. Accomplice will keep trying.",
      'retry',
    ],
    [
      'server-error',
      'Claude reported an error. Accomplice will keep trying.',
      'retry',
    ],
    [
      'provider-rejected',
      'Claude rejected requests. Accomplice will check again automatically.',
      'retry',
    ],
    [
      'storage-unavailable',
      "Accomplice can't save answers from Claude right now. Checks will resume when it can.",
      undefined,
    ],
  ] as const)('%s', (reason, text, repair) => {
    const stopped = connection({ reason, health: used });
    expect(providerStop(stopped, providerNames([stopped]), now)).toMatchObject({
      text,
      repair,
    });
  });

  test('a stop and a failed sign-in name the version that is needed', () => {
    const stopped = connection({
      reason: 'version-unsupported',
      requiredVersion: '2.1.328',
      signIn: {
        attempt: 'one',
        state: 'failed',
        expiresAtMs: null,
        account: null,
        reason: 'version-unsupported',
      },
    });
    expect(providerStop(stopped, providerNames([stopped]), now)).toMatchObject({
      status: 'Claude Code needed',
      text: 'Claude needs attention. Accomplice needs Claude Code 2.1.328 or later. Install or update it, then choose Check connection.',
    });
    expect(signInResult(stopped)).toBe(
      'Accomplice needs Claude Code 2.1.328 or later. Install or update it, then try signing in again.',
    );
  });

  test('a sign-in that found Claude Code unsafe says what can help', () => {
    expect(
      signInResult(
        connection({
          signIn: {
            attempt: 'one',
            state: 'failed',
            expiresAtMs: null,
            account: null,
            reason: 'isolation-unverified',
          },
        }),
      ),
    ).toBe(
      "Accomplice can't confirm that Claude Code is safe to use. This can happen after Claude Code updates. Update Accomplice, then try signing in again.",
    );
  });

  test('only a Claude account names Claude Code', () => {
    const stopped = api({ reason: 'version-unsupported' });
    expect(providerStop(stopped, providerNames([stopped]), now)!.text).toBe(
      'OpenRouter needs attention. This program version is not supported.',
    );
    const isolated = api({ reason: 'isolation-unverified' });
    expect(providerStop(isolated, providerNames([isolated]), now)!.text).toBe(
      'OpenRouter needs attention. This connection cannot safely send this check.',
    );
    expect(
      signInResult(
        connection({
          signIn: {
            attempt: 'one',
            state: 'failed',
            expiresAtMs: null,
            account: null,
            reason: 'version-unsupported',
          },
        }),
      ),
    ).toBe(
      'Accomplice needs Claude Code 2.1.328 or later. Install or update it, then try signing in again.',
    );
  });

  test.each([
    ['allowance-reached', 'Claude reached its usage or spending limit.'],
    ['rate-limited', 'Claude is limiting requests.'],
    ['not-responding', "Claude isn't answering."],
    ['server-error', 'Claude reported an error.'],
    ['provider-rejected', 'Claude rejected requests.'],
  ] as const)('%s promises nothing when no check uses it', (reason, text) => {
    const stopped = connection({
      reason,
      nextCheckAtMs: minutes(5),
      health: { ...used, usedByEnabledCheck: false },
    });
    expect(providerStop(stopped, providerNames([stopped]), now)).toMatchObject({
      text,
      headline: text,
    });
  });

  test.each([
    [minutes(0.5), '1 minute'],
    [minutes(2), '2 minutes'],
    [minutes(60), '1 hour'],
    [minutes(17 * 60 + 5), '17 hours'],
    [minutes(5 * 24 * 60), '5 days'],
  ])('a limit says when it ends', (nextCheckAtMs, time) => {
    const stopped = connection({
      reason: 'allowance-reached',
      nextCheckAtMs,
      health: used,
    });
    const { text } = providerStop(stopped, providerNames([stopped]), now)!;
    expect(text).toContain(`${again} in ${time}.`);
  });

  test('a check time that has passed is soon', () => {
    const stopped = api({
      reason: 'rate-limited',
      nextCheckAtMs: now - 1,
      health: used,
    });
    expect(providerStop(stopped, providerNames([stopped]), now)!.text).toBe(
      `OpenRouter is limiting requests. ${again} soon.`,
    );
  });

  test('a held request is checked before it can be reviewed', () => {
    for (const [ready, repair] of [
      [false, 'check'],
      [true, 'review'],
    ] as const) {
      const held = connection({
        reason: 'review-required',
        review: { call: 'call', ready },
      });
      expect(providerStop(held, providerNames([held]), now)!.repair).toBe(
        repair,
      );
    }
  });
});

describe('names', () => {
  const titles = (...connections: Connection[]) =>
    [...providerNames(connections).values()].map(({ title }) => title);
  test('one of a kind needs only its name', () => {
    expect(titles(connection(), api())).toEqual([
      'Anthropic subscription',
      'OpenRouter API key',
    ]);
  });
  test('the first thing that differs tells two apart', () => {
    expect(
      titles(
        connection(),
        connection({ id: 'home', account: 'sam@home.example' }),
      ),
    ).toEqual([
      'Anthropic subscription · sam@example.com',
      'Anthropic subscription · sam@home.example',
    ]);
    expect(
      titles(
        connection(),
        connection({ id: 'other', account: 'sam@example.com · Second Co' }),
      ),
    ).toEqual([
      'Anthropic subscription · sam@example.com · Example Co',
      'Anthropic subscription · sam@example.com · Second Co',
    ]);
    expect(titles(api(), api({ id: 'second', keyEnding: '4f2a' }))).toEqual([
      'OpenRouter API key · Key ending 91c0',
      'OpenRouter API key · Key ending 4f2a',
    ]);
    expect(titles(api(), api({ id: 'second' }))).toEqual([
      'OpenRouter API key 1',
      'OpenRouter API key 2',
    ]);
  });
  test('a model names its account before its provider', () => {
    const names = providerNames([
      connection(),
      connection({ id: 'home', account: 'sam@home.example' }),
    ]);
    expect(modelLabel('claude-haiku-5-5', names.get('home'))).toBe(
      'Haiku 5.5 · sam@home.example · Anthropic subscription',
    );
  });
  test('only an exact Claude name is written out', () => {
    expect(
      [
        'claude-opus-5',
        'claude-haiku-4-5-20251001',
        'anthropic/claude-haiku-5-5',
        'kimi-k3.1',
      ].map(modelName),
    ).toEqual([
      'Opus 5',
      'claude-haiku-4-5-20251001',
      'anthropic/claude-haiku-5-5',
      'kimi-k3.1',
    ]);
  });
});

test('the billing line says which key is in use, and when there is none', () => {
  const endpoint = (credentialId: string | null) => [
    { id: 'endpoint', credentialId },
  ];
  expect(billingLine(connection(), [])).toBe(
    'Subscription · sam@example.com · Example Co',
  );
  expect(billingLine(api(), endpoint('key'))).toBe(
    'Pay as you go · Key ending 91c0',
  );
  const unknown = api();
  delete unknown.keyEnding;
  expect(billingLine(unknown, endpoint('key'))).toBe('Pay as you go');
  expect(billingLine(unknown, endpoint(null))).toBe(
    'Pay as you go · No API key',
  );
});

describe('what disconnecting does', () => {
  const profile = (id: string, connectionId: string) =>
    ({
      id,
      current: {
        model: 'claude-haiku-5-5',
        target: { kind: 'remote', connectionId },
      },
    }) as Profile;
  const main = profile('main', 'claude');
  const other = profile('other', 'router');
  const second = profile('second', 'claude');
  const names = providerNames([connection(), api()]);
  /** Every check follows the main model, except the areas named here. */
  const checks = (own: Record<string, Profile>) =>
    areas.flatMap(({ name, steps }) =>
      steps.map(
        (step) =>
          ({
            ...step,
            followsMain: !own[name],
            profileId: (own[name] ?? main).id,
          }) as Step,
      ),
    );
  const effect = (
    id: string,
    enabled: boolean,
    own: Record<string, Profile> = {},
  ) =>
    disconnectEffect(
      id,
      {
        enabled,
        main,
        profiles: [main, other, second],
        checks: checks(own),
      },
      names,
    );
  test('losing the main model turns AI off, or leaves it off', () => {
    expect(effect('claude', true)).toBe(
      'AI turns off. To resume checks, choose another model to use for everything, then turn on AI.',
    );
    expect(effect('claude', false)).toBe(
      'AI stays off. Choose another model to use for everything before turning on AI.',
    );
    expect(effect('claude', true, { Topics: second })).toContain(
      ' Topics will use the next model you choose for everything.',
    );
  });
  test('losing only exceptions names what they use instead, on or off', () => {
    for (const enabled of [true, false])
      expect(
        effect('router', enabled, { Grouping: other, Topics: other }),
      ).toBe(
        'Grouping and Topics will use Haiku 5.5 · Anthropic subscription instead.',
      );
  });
  test('an unused provider says so', () => {
    expect(effect('router', true)).toBe('No checks use it.');
  });
});
