import { expect, test } from 'vitest';
import { ConversationReservation } from './conversation-reservation.js';

test.each([
  [false, 0, 100],
  [false, 300, 100],
  [true, 0, 250],
  [true, 80, 170],
  [true, 300, 100],
] as const)(
  'last=%s, pre-offer work=%s: reservation budget is %s ms',
  (last, work, budget) => {
    const start = 10_000;
    let now = BigInt(start + work) * 1_000_000n;
    const worker = new ConversationReservation(undefined, () => now);
    const http = new ConversationReservation(worker.buffer, () => now);
    expect(worker.offer(start, last)).toBe(start + work);
    expect(http.remaining()).toBe(budget);
    now += BigInt(budget) * 1_000_000n;
    worker.wait();
    expect(http.claim()).toBe(false);
  },
);

test('claim, cancellation and expiry are terminal across both endpoints', () => {
  const now = () => 1_000_000n;
  const first = new ConversationReservation(undefined, now);
  const reader = new ConversationReservation(first.buffer, now);
  expect(first.offer(1, false)).toBe(1);
  expect(reader.claim()).toBe(true);
  reader.cancel();
  first.wait();
  expect(reader.claim()).toBe(false);

  const second = new ConversationReservation(undefined, now);
  second.cancel();
  expect(second.offer(1, true)).toBeUndefined();
  expect(second.claim()).toBe(false);
});

test('a deadline crossing between the check and claim does not admit bytes', () => {
  const worker = new ConversationReservation(undefined, () => 1_000_000n);
  worker.offer(1, false);
  const times = [100_999_999n, 101_000_000n];
  const reader = new ConversationReservation(worker.buffer, () =>
    times.shift()!,
  );
  expect(reader.claim()).toBe(false);
  worker.wait();
});
