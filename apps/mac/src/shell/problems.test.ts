import { expect, test } from 'vitest';
import type { Source } from '@accomplice/contract';
import type { Connection } from '../ai/labels.js';
import {
  bannerFor,
  currentProblems,
  hasEnded,
  savedKey,
  type AiHealth,
} from './problems.js';

const source = { id: 'slack-1' } as Source;
const slack = (owner = true) => ({
  source,
  warning: {
    detail: 'Slack is disconnected.',
    headline: 'Slack is disconnected.',
    owner,
  },
});
const well = { source, warning: undefined };
const provider = (
  id: string,
  reason: Connection['reason'],
  {
    disposition = 'owner',
    used = true,
    ...rest
  } = {} as Partial<Connection> & {
    disposition?: 'owner' | 'retrying';
    used?: boolean;
  },
): Connection => ({
  id,
  kind: 'api',
  label: id[0]!.toUpperCase() + id.slice(1) + ' API key',
  endpointId: 'endpoint-' + id,
  state: 'active',
  billing: 'pay-as-you-go',
  version: 1,
  capabilities: { listsModels: true },
  account: null,
  reason,
  nextCheckAtMs: null,
  health: reason && {
    disposition,
    checking: false,
    usedByEnabledCheck: used,
  },
  review: null,
  signIn: null,
  ...rest,
});
const dailyLimit: AiHealth['dailyLimit'] = {
  enabled: true,
  used: 312,
  limit: 1000,
  reached: false,
  resetAtMs: Date.parse('2026-07-02T07:00Z'),
  localDate: '2026-07-01',
  timeZone: 'America/Los_Angeles',
  checksPerConversation: 7,
};
const seen = (
  connections: Connection[],
  today: Partial<AiHealth['dailyLimit']> = {},
): AiHealth => ({ connections, dailyLimit: { ...dailyLimit, ...today } });
const banner = (...connections: Connection[]) =>
  bannerFor(
    currentProblems(well, seen(connections), 0).filter((p) => p.urgent),
  );
const effect = ' Some things may be missing or out of date.';

test('the list shows sources, then what the owner must fix, then the rest', () => {
  const problems = currentProblems(
    slack(),
    seen([
      provider('aster', 'not-responding', { disposition: 'retrying' }),
      provider('birch', null),
      provider('cedar', 'key-rejected'),
      provider('dahlia', null, { state: 'disconnected' }),
      provider('elm', 'sign-in-required', { used: false }),
    ]),
    0,
  );
  expect(problems.map(({ key }) => key)).toEqual([
    'source:slack-1',
    'provider:cedar',
    'provider:elm',
    'provider:aster',
  ]);
  expect(problems.map(({ urgent }) => urgent)).toEqual([
    true,
    true,
    false,
    false,
  ]);
});

test('the banner says what stopped and leads to one page, or to the list', () => {
  const one = provider('cedar', 'key-rejected');
  const two = provider('elm', 'account-changed');
  expect(banner(one)).toEqual({
    text: 'Cedar needs attention.' + effect,
    page: 'AI',
    keys: ['provider:cedar'],
  });
  expect(banner(two)?.text).toBe('Elm needs you to sign in again.' + effect);
  expect(banner(one, two)).toMatchObject({
    text: '2 AI providers have stopped.' + effect,
    page: 'AI',
  });
  // A provider that Accomplice keeps trying is neither counted nor dismissed.
  const waits = provider('aster', 'server-error', { disposition: 'retrying' });
  expect(banner(waits)).toBeUndefined();
  expect(banner(one, waits)?.keys).toEqual(['provider:cedar']);
  expect(bannerFor(currentProblems(slack(), seen([]), 0))).toMatchObject({
    text: 'Slack is disconnected.' + effect,
    page: 'Sources',
  });
  expect(bannerFor(currentProblems(slack(), seen([one]), 0))).toEqual({
    text: 'Slack and 1 AI provider have stopped.' + effect,
    page: undefined,
    keys: ['source:slack-1', 'provider:cedar'],
  });
});

test('only a good read that shows it working, or gone, ends a dismissed problem', () => {
  const healthy = { source, healthy: true };
  const ended = (key: string, connection?: Connection) =>
    hasEnded(key, healthy, connection && seen([connection]));
  expect(ended('provider:elm')).toBe(false);
  for (const reason of [
    'account-changed',
    'not-responding',
    'storage-unavailable',
    'review-required',
  ] as const)
    expect(ended('provider:elm', provider('elm', reason))).toBe(false);
  // Turning AI off, or using another provider, does not repair this one.
  expect(
    ended('provider:elm', provider('elm', 'key-rejected', { used: false })),
  ).toBe(false);
  expect(ended('provider:elm', provider('elm', null))).toBe(true);
  expect(ended('provider:elm', provider('fir', 'key-rejected'))).toBe(true);
  expect(
    ended('provider:elm', provider('elm', null, { state: 'disconnected' })),
  ).toBe(true);

  const held = (call: string, ready = false) =>
    provider('elm', 'review-required', { review: { call, ready } });
  const { key } = currentProblems(well, seen([held('call-1')]), 0)[0]!;
  expect(key).toBe('review:elm:call-1');
  expect(ended(key, held('call-1', true))).toBe(false);
  expect(ended(key, held('call-2'))).toBe(true);
  expect(ended(key, provider('elm', 'sign-in-required'))).toBe(true);

  // The service puts a colon in the ids of API providers.
  const id = '1b2c3d4e-0000-4000-8000-000000000001:connection';
  const rejected = provider(id, 'key-rejected');
  const [apiKey] = currentProblems(well, seen([rejected]), 0);
  expect(ended(apiKey!.key, rejected)).toBe(false);
  expect(ended(apiKey!.key, provider(id, null))).toBe(true);
  const review = (call: string) =>
    provider(id, 'review-required', { review: { call, ready: false } });
  const [apiReview] = currentProblems(well, seen([review('call-1')]), 0);
  expect(ended(apiReview!.key, review('call-1'))).toBe(false);
  expect(ended(apiReview!.key, review('call-2'))).toBe(true);
  for (const { key } of [apiKey!, apiReview!])
    expect(savedKey.test(key)).toBe(true);

  const slackEnded = (now: Parameters<typeof hasEnded>[1]) =>
    hasEnded('source:slack-1', now, undefined);
  expect(slackEnded({ source: undefined, healthy: undefined })).toBe(false);
  expect(slackEnded({ source, healthy: false })).toBe(false);
  expect(slackEnded(healthy)).toBe(true);
  expect(slackEnded({ source: null, healthy: true })).toBe(true);
});

test('the daily limit is one calm problem that ends with the day or with room', () => {
  const now = Date.parse('2026-07-01T20:00Z');
  const full = { used: 1000, reached: true };
  const stopped = [provider('cedar', 'key-rejected')];
  const problems = currentProblems(well, seen(stopped, full), now);
  expect(problems.map(({ key }) => key)).toEqual([
    'provider:cedar',
    'ai-daily-limit:2026-07-01',
  ]);
  expect(problems[1]).toMatchObject({
    text: "AI reached today's limit. It continues tomorrow at 12:00\u00a0AM.",
    page: 'AI',
    owner: false,
    urgent: false,
    always: true,
  });
  expect(bannerFor(problems.filter((p) => p.urgent))?.text).toBe(
    'Cedar needs attention.' + effect,
  );
  for (const today of [{}, { ...full, enabled: false }])
    expect(currentProblems(well, seen([], today), now)).toEqual([]);

  const { key } = problems[1]!;
  expect(savedKey.test(key)).toBe(true);
  const ended = (ai?: AiHealth) => hasEnded(key, { source, healthy: true }, ai);
  expect(ended()).toBe(false);
  expect(ended(seen([], full))).toBe(false);
  expect(ended(seen([], { ...full, enabled: false }))).toBe(false);
  expect(ended(seen([]))).toBe(true);
  expect(ended(seen([], { ...full, localDate: '2026-07-02' }))).toBe(true);
});
