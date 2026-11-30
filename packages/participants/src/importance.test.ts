import { expect, test } from 'vitest';
import {
  defaultImportanceTuning,
  importanceRule,
  replyTurns,
  validateTuning,
  type ReplyMessage,
} from './importance.js';
const tuning = defaultImportanceTuning;
const h = 3_600_000,
  now = 2_000_000_000_000;
const m = (
  id: string,
  at: number,
  author: string | null,
  extra: Partial<ReplyMessage> = {},
): ReplyMessage => ({
  id,
  author,
  stream: 'dm',
  channel: false,
  mentionsSelf: false,
  timestamp: (at / 1000).toFixed(6),
  ...extra,
});

test('consecutive accounts resolved to the same participant form one turn; only the next self message answers', () => {
  const at = now - 4 * h;
  const count = replyTurns(
    [
      m('a', at, 'peer'),
      m('b', at + 1000, 'peer'),
      m('c', at + 2000, 'peer'),
      m('reply', at + 3000, 'self'),
      m('another', at + 4000, 'peer'),
      m('unknown', at + 5000, null),
      m('too-late', at + 6000, 'self'),
      m('recent', at + 7000, 'peer'),
    ],
    'self',
    now,
  );
  expect(count.counts.get('peer')).toEqual({
    eligible: 2,
    answered: 1,
    medianMs: 1000,
  });
  expect(count.nextAt).toBe(at + 7000 + tuning.horizonMs);
  expect(count.counts.has('self')).toBe(false);
});

test('native timestamps order messages below millisecond precision', () => {
  const s = now / 1000 - 10;
  const counts = replyTurns(
    [
      m('z', 0, 'peer', { timestamp: s + '.000001' }),
      m('a', 0, 'self', { timestamp: s + '.000002' }),
    ],
    'self',
    now,
  );
  expect(counts.counts.get('peer')).toEqual({
    eligible: 1,
    answered: 1,
    medianMs: 0.001,
  });
});

test('channel streams require a visible in-window self post or structured mention', () => {
  const at = now - tuning.windowMs;
  const unrelated = Array.from({ length: 7 }, (_, i) =>
    m('unrelated-' + i, now - 5 * h + i * 1000, 'manager', {
      channel: true,
      stream: 'hidden-' + i,
    }),
  );
  const stream = [
    m('signal', at, 'other', { channel: true, mentionsSelf: true }),
    m('opportunity', now - 4 * h, 'manager', { channel: true }),
    m('reply', now - 3 * h, 'self', { channel: true }),
  ];
  expect(replyTurns(unrelated, 'self', now).counts.size).toBe(0);
  expect(
    replyTurns([...unrelated, ...stream], 'self', now).counts.get('manager'),
  ).toEqual({ eligible: 1, answered: 1, medianMs: h });
  expect(
    replyTurns(
      [...unrelated, ...stream.slice(0, 2)],
      'self',
      now + 1,
    ).counts.get('manager'),
  ).toBeUndefined();
  expect(
    replyTurns([...unrelated, ...stream.slice(1, 2)], 'self', now).counts.get(
      'manager',
    ),
  ).toBeUndefined();
});

test('the exact horizon matures a final turn and separates a later burst', () => {
  const at = now - tuning.horizonMs;
  expect(replyTurns([m('1', at, 'peer')], 'self', now - 1).counts.size).toBe(0);
  expect(
    replyTurns([m('1', at, 'peer')], 'self', now).counts.get('peer')?.eligible,
  ).toBe(1);
  expect(
    replyTurns(
      [m('1', at, 'peer'), m('2', now, 'peer')],
      'self',
      now,
    ).counts.get('peer')?.eligible,
  ).toBe(1);
});

test('uses sparse baselines, clamps movement, and never scores self behavior', () => {
  const unanswered = { eligible: 5, answered: 1, medianMs: 30 * h },
    quick = { eligible: 10, answered: 7, medianMs: h };
  expect(
    importanceRule('person', false, ['manager', 'vip'], undefined, now).result,
  ).toBe('high');
  expect(
    importanceRule('person', false, ['manager'], unanswered, now).result,
  ).toBe('medium');
  expect(importanceRule('person', false, [], quick, now).result).toBe('medium');
  expect(importanceRule('person', false, ['vip'], quick, now).result).toBe(
    'high',
  );
  expect(importanceRule('bot', false, [], unanswered, now).result).toBe('low');
  expect(importanceRule('person', true, [], quick, now)).toMatchObject({
    eligible: 0,
    result: 'low',
    selfBehaviorExcluded: true,
  });
  expect(importanceRule('person', true, ['manager'], quick, now).result).toBe(
    'high',
  );
  expect(() => validateTuning({ ...tuning, downRate: tuning.upRate })).toThrow(
    'Invalid',
  );
});
