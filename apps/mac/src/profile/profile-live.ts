import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Session } from '../live/use-live-view.js';
import { State } from '../connection/state.js';

type ProfileNotice = { epoch: number; live: boolean; failed: boolean };
export type ProfileAccess = {
  epoch: number;
  held: boolean;
  read: () => ProfileNotice;
  subscribe: (listener: () => void) => () => void;
  retry: (() => void) | undefined;
};

export function useProfileInvalidations(
  session: Session | undefined,
): ProfileAccess {
  const [attempt, setAttempt] = useState(0);
  const epoch = useRef(0);
  const store = useMemo(
    () =>
      new State<ProfileNotice>({
        epoch: epoch.current,
        live: false,
        failed: false,
      }),
    [session, attempt],
  );
  const state = useSyncExternalStore(store.subscribe, store.get);
  useLayoutEffect(() => {
    if (!session) return;
    let active = true;
    const invalidate = (live?: boolean, failed = false) => {
      if (active)
        store.set({
          epoch: ++epoch.current,
          live: live ?? store.get().live,
          failed,
        });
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
      invalidate(false);
      active = false;
      stream.close();
    };
  }, [session, store]);
  return {
    epoch: state.epoch,
    held: !!session && !state.live,
    read: store.get,
    subscribe: store.subscribe,
    retry: state.failed ? () => setAttempt((n) => n + 1) : undefined,
  };
}
