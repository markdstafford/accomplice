import { afterEach, expect, test, vi } from 'vitest';
import { waitFor } from './wait-for.test-support.js';

const options = {
  deadlineMs: 100,
  intervalMs: 20,
  description: 'fixture state',
};
afterEach(() => vi.useRealTimers());

test('samples again only while the state is missing and returns the observed value', async () => {
  vi.useFakeTimers();
  const probe = vi
    .fn<() => boolean | undefined>()
    .mockReturnValueOnce(undefined)
    .mockReturnValue(false);
  const result = waitFor(probe, options);
  expect(probe).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(19);
  expect(probe).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe(false);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

test('times out a stuck async probe and aborts its signal', async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const result = waitFor((current) => {
    signal = current;
    return new Promise(() => {});
  }, options);
  const rejected = expect(result).rejects.toThrow(
    'Timed out after 100 ms waiting for fixture state',
  );
  await vi.advanceTimersByTimeAsync(100);
  await rejected;
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('does not retry a failed probe', async () => {
  const probe = vi.fn().mockRejectedValue(new Error('malformed response'));
  await expect(waitFor(probe, options)).rejects.toThrow('malformed response');
  expect(probe).toHaveBeenCalledTimes(1);
});
