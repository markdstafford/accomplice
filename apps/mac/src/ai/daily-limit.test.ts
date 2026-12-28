import { expect, test } from 'vitest';
import {
  conversationsText,
  explanation,
  limitIn,
  resetText,
  type DailyLimit,
} from './daily-limit.js';

test.each([
  ['1', 1],
  ['1000', 1000],
  ['1,000', 1000],
  ['  12,345,678 ', 12_345_678],
  ['999999999', 999_999_999],
  ['999,999,999', 999_999_999],
  ['1000000000', undefined],
  ['0', undefined],
  ['-1', undefined],
  ['+1', undefined],
  ['1.5', undefined],
  ['1e3', undefined],
  ['1,0000', undefined],
  [',100', undefined],
  ['1,000,', undefined],
  ['\u0661', undefined],
  ['many', undefined],
  ['', undefined],
])('%j is the limit %s', (text, limit) => {
  expect(limitIn(text)).toBe(limit);
});

test.each([
  [1000, 7, 'About 140 conversations a day'],
  [1000, 12.34, 'About 81 conversations a day'],
  [999_999_999, 7, 'About 140,000,000 conversations a day'],
  [14, 7, 'About 2 conversations a day'],
  [10, 7, 'About 1 conversation a day'],
  [7, 7, 'About 1 conversation a day'],
  [6, 7, 'Less than 1 conversation a day'],
])('%i checks at %d each: %s', (limit, each, text) => {
  expect(conversationsText(limit, each)).toBe(text);
});
test('the average has two digits', () => {
  expect(explanation(7)).toContain('takes about 7 on average.');
  expect(explanation(8.349)).toContain('takes about 8.3 on average.');
  expect(explanation(12.7)).toContain('takes about 13 on average.');
});

const at = (zone: string, reset: string, now: string) =>
  resetText(
    { resetAtMs: Date.parse(reset), timeZone: zone } as DailyLimit,
    Date.parse(now),
  ).replaceAll('\u00a0', ' ');
test('the reset is told in the time zone that the days are counted in', () => {
  const tomorrow = 'tomorrow at 12:00 AM';
  // Tokyo starts July 2 while it is still July 1 almost everywhere else.
  expect(at('Asia/Tokyo', '2026-07-01T15:00Z', '2026-07-01T14:59Z')).toBe(
    tomorrow,
  );
  expect(
    at('America/Los_Angeles', '2026-07-02T07:00Z', '2026-07-01T14:59Z'),
  ).toBe(tomorrow);
  // In Santiago this day starts at 1 AM.
  expect(at('America/Santiago', '2026-09-06T04:00Z', '2026-09-05T12:00Z')).toBe(
    'on Sep 6 at 1:00 AM',
  );
  // Samoa had no December 30 in 2011.
  expect(at('Pacific/Apia', '2011-12-30T10:00Z', '2011-12-30T01:00Z')).toBe(
    'on Dec 31 at 12:00 AM',
  );
  // The day is over, and the next read has not come yet.
  expect(at('UTC', '2026-07-02T00:00Z', '2026-07-02T00:01Z')).toBe(
    'on Jul 2 at 12:00 AM',
  );
});
