import { realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { resolveClaudeExecutable } from './claude-installation.js';

vi.mock('node:fs/promises', () => ({ realpath: vi.fn() }));
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(
    (ms, value, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve(value);
        }, ms);
        signal.addEventListener('abort', abort, { once: true });
      }),
  ),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

test.each(['returns', 'still missing', 'cancelled'] as const)(
  'discovery %s after its first pass finds both launchers absent',
  async (outcome) => {
    vi.useFakeTimers();
    const absent = Object.assign(new Error('fixture update gap'), {
      code: 'ENOENT',
    });
    const lookup = vi.mocked(realpath);
    lookup.mockRejectedValue(absent);
    const home = '/fixture-home';
    const first = home + '/.local/bin/claude';
    const brew = '/fixture-brew/claude';
    const stop = new AbortController();
    const resolve = resolveClaudeExecutable(home, stop.signal, brew);
    const result = resolve.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.mock.calls).toEqual([[first], [brew]]);
    expect(delay).toHaveBeenCalledExactlyOnceWith(500, undefined, {
      signal: stop.signal,
    });
    if (outcome === 'cancelled') {
      stop.abort();
      expect(await result).toBe(stop.signal.reason);
      await vi.advanceTimersByTimeAsync(500);
      expect(lookup).toHaveBeenCalledTimes(2);
    } else {
      if (outcome === 'returns') lookup.mockResolvedValueOnce(process.execPath);
      await vi.advanceTimersByTimeAsync(499);
      expect(lookup).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      if (outcome === 'returns') {
        expect(await result).toMatchObject({ executable: process.execPath });
        expect(lookup.mock.calls).toEqual([[first], [brew], [first]]);
      } else {
        expect(await result).toBeNull();
        expect(lookup.mock.calls).toEqual([[first], [brew], [first], [brew]]);
      }
    }
    expect(delay).toHaveBeenCalledOnce();
  },
);
