import { useLayoutEffect, useMemo, useState } from 'react';
import type { Session } from '../live/use-live-view.js';

export function useProfileInvalidations(session: Session | undefined) {
  const [attempt, setAttempt] = useState(0);
  const subscription = useMemo(
    () => (session ? { session, attempt } : undefined),
    [session, attempt],
  );
  const [state, set] = useState<{
    epoch: number;
    subscription?: typeof subscription;
    live: boolean;
    failed?: boolean;
  }>({ epoch: 0, live: false });
  useLayoutEffect(() => {
    if (!subscription) return;
    const { session } = subscription;
    let active = true;
    const invalidate = (live?: boolean, failed = false) => {
      if (active)
        set((value) => ({
          epoch: value.epoch + 1,
          subscription,
          live: live ?? value.live,
          failed,
        }));
    };
    const stream = session.client.openViewStream({
      views: ['personal-profile'],
      onState: ({ status }) => invalidate(status === 'live'),
      onEvent: (event) => {
        if (event.type === 'count' || event.type === 'withdrawn') invalidate();
      },
    });
    void stream.completion.catch(() => invalidate(false, true));
    return () => {
      active = false;
      stream.close();
    };
  }, [subscription]);
  return {
    epoch: state.epoch,
    held:
      !!subscription && (state.subscription !== subscription || !state.live),
    retry:
      state.subscription === subscription && state.failed
        ? () => setAttempt((n) => n + 1)
        : undefined,
  };
}
