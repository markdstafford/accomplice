import { expect, test } from 'vitest';
import { unknownAclRetryAt } from './disposition.js';

test('unknown ACL rechecks keep their committed cadence without catching up on missed ticks', () => {
  const due = 1_800_000_000_000;
  expect(unknownAclRetryAt(due, due + 1)).toBe(due + 30_000);
  expect(unknownAclRetryAt(due + 30_000, due + 30_001)).toBe(due + 60_000);
  expect(unknownAclRetryAt(due, due + 91_000)).toBe(due + 120_000);
});
