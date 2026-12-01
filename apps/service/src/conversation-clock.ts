import type { WorkerClock } from '@accomplice/jobs';

/** An offset on the work clock only; Slack access still uses wall and monotonic time. */
export function conversationFixtureClock() {
  let offset = 0;
  const now = () => Date.now() + offset;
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
    advance(ms: number) {
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > 31 * 86_400_000)
        throw new TypeError('Invalid fixture clock advance');
      offset += ms;
      for (const arm of active) arm();
    },
  };
}
