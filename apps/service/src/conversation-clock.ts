import type { WorkerClock } from '@accomplice/jobs';

/**
 * Jobs use an offset clock. A reconciliation fixture can also pin its target
 * clock between explicit steps. Slack access still uses wall and monotonic time.
 */
export function conversationFixtureClock(start?: number) {
  let offset = 0;
  let reconciliationOffset = 0;
  const skew = start === undefined ? 0 : start - Date.now();
  const now = () => Date.now() + skew + offset;
  const logicalNow = () =>
    start === undefined ? now() : start + offset + reconciliationOffset;
  const active = new Set<() => void>();
  const clock: WorkerClock = {
    now,
    timer(delay, fn) {
      const due = now() + delay;
      let handle: ReturnType<typeof setTimeout>;
      const arm = () => {
        clearTimeout(handle);
        handle = setTimeout(
          () => {
            active.delete(arm);
            fn();
          },
          Math.max(0, Math.min(2_147_483_647, Math.ceil(due - now()))),
        );
      };
      active.add(arm);
      arm();
      return () => {
        active.delete(arm);
        clearTimeout(handle);
      };
    },
  };
  return {
    clock,
    logicalNow,
    advance(ms: number, reconciliationOnly = false) {
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > 31 * 86_400_000)
        throw new TypeError('Invalid fixture clock advance');
      if (reconciliationOnly) {
        if (start === undefined)
          throw new Error('Reconciliation clock disabled');
        // Expire a provider slice without also expiring the Jobs claim.
        reconciliationOffset += ms;
        return;
      }
      offset += ms;
      for (const arm of active) arm();
    },
  };
}
