import {
  focusManager,
  onlineManager,
  QueryObserver,
  skipToken,
} from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { createClientCache } from './cache.js';

test.each(
  [
    ['view', 1, 'scratch'],
    ['motion', 1],
  ].map((key) => [key] as const),
)(
  '%j does not refetch, retry, or garbage-collect on its own',
  async (queryKey) => {
    vi.useFakeTimers();
    const cache = createClientCache();
    const queryFn = vi.fn(async () => 'must not replace cached data');
    cache.mount();
    let unsubscribe: (() => void) | undefined;
    try {
      cache.setQueryData(queryKey, 'committed');
      // A plain, unobserved entry cannot be refetched or collected.
      const options = cache.getQueryDefaults(queryKey);
      expect(options).toMatchObject({
        queryFn: skipToken,
        retry: false,
        gcTime: Infinity,
      });
      await cache.refetchQueries({ queryKey, exact: true });
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
      expect(cache.getQueryData(queryKey)).toBe('committed');

      // Even an observer with a fetcher inherits the no-refetch policy.
      const observer = new QueryObserver(cache, { queryKey, queryFn });
      unsubscribe = observer.subscribe(() => {});
      focusManager.setFocused(false);
      await cache.invalidateQueries({ queryKey, exact: true });
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(queryFn).not.toHaveBeenCalled();
      expect(cache.getQueryData(queryKey)).toBe('committed');
    } finally {
      unsubscribe?.();
      cache.unmount();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
      vi.useRealTimers();
    }
  },
);
