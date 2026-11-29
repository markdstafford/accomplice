import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ConnectionController } from './connection/controller.js';
import { nativeClient, type NativeClient } from './connection/native.js';
import type { QueryClient } from '@tanstack/react-query';
import { createClientCache } from './live/cache.js';
import { ScratchList } from './live/scratch-list.js';
import { LiveView, useLiveView } from './live/use-live-view.js';
import { Appearance } from './motion/appearance.js';
import { MotionPreference } from './motion/preference.js';
import { effectiveMotion, useReducedMotion } from './motion/reduced-motion.js';

const messages = {
  connecting: 'Connecting to Accomplice…',
  starting: 'Starting Accomplice…',
  ready: '',
  reconnecting: 'Reconnecting…',
  'not-installed': 'Accomplice service isn’t installed.',
  unavailable: 'Accomplice service is unavailable.',
};

interface AppOptions {
  /** Deliberate injection only. Issue #30 owns the native HTTP implementation. */
  fetch?: typeof globalThis.fetch;
  native?: NativeClient;
  cache?: QueryClient;
}

export function App({ fetch, native = nativeClient, cache }: AppOptions) {
  const [queries] = useState(() => cache ?? createClientCache());
  const { view, connection, preference } = useMemo(() => {
    const view = new LiveView('scratch', queries);
    return {
      view,
      connection: new ConnectionController(native, view, fetch),
      preference: new MotionPreference(queries),
    };
  }, [queries, native, fetch]);
  const state = useSyncExternalStore(
    connection.state.subscribe,
    connection.state.get,
  );
  const rendered = useLiveView(view, state.phase === 'ready' && state.healthy);
  const [appearance, setAppearance] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const reduced = useReducedMotion();
  const { choice } = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  useEffect(() => {
    let active = true;
    const stops: (() => void)[] = [];
    function remember(pending: Promise<() => void>) {
      void pending
        .then((stop) => {
          if (active) stops.push(stop);
          else stop();
        })
        .catch(() => {});
    }
    remember(
      native.listen('service-power', (event) => {
        if (active) connection.power(event);
      }),
    );
    remember(
      native.listen('open-appearance', () => {
        if (!active) return;
        if (
          document.activeElement instanceof HTMLElement &&
          !document.activeElement.closest('[role="dialog"]')
        )
          restore.current = document.activeElement;
        setAppearance(true);
        preference.refresh();
      }),
    );
    const close = () => {
      connection.close();
      preference.dispose();
    };
    window.addEventListener('pagehide', close);
    connection.open();
    return () => {
      active = false;
      window.removeEventListener('pagehide', close);
      for (const stop of stops) stop();
      close();
    };
  }, [connection, native, preference]);
  useEffect(() => {
    preference.connect(state.session, state.healthy);
  }, [preference, state.session, state.healthy]);

  const terminal =
    state.phase === 'unavailable' || state.phase === 'not-installed';
  const message =
    state.phase === 'ready' && rendered.status === 'held'
      ? messages.reconnecting
      : messages[state.phase];
  return (
    <div className="window">
      <aside aria-hidden="true" className="sidebar" />
      <main>
        <h1 ref={heading} tabIndex={-1}>
          Accomplice
        </h1>
        <p
          role="status"
          aria-live="polite"
          className={message ? undefined : 'sr-only'}
        >
          {message || 'Accomplice is ready.'}
        </p>
        {state.guidance && <p>{state.guidance}</p>}
        {terminal && (
          <button type="button" onClick={connection.retry}>
            Retry
          </button>
        )}
        <ScratchList
          key={state.session?.id}
          view={rendered}
          style={effectiveMotion(choice, reduced)}
        />
      </main>
      <Appearance
        open={appearance}
        setOpen={setAppearance}
        preference={preference}
        reduced={reduced}
        restoreFocus={() => {
          const target = restore.current;
          restore.current = null;
          (target?.isConnected && target !== document.body
            ? target
            : heading.current
          )?.focus();
        }}
      />
    </div>
  );
}
