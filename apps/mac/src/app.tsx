import * as Dialog from '@radix-ui/react-dialog';
import { shellGeometry } from '@accomplice/ui';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ConnectionController } from './connection/controller.js';
import { nativeClient, type NativeClient } from './connection/native.js';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { AiSettings } from './ai/settings.js';
import { createClientCache } from './live/cache.js';
import { LiveView, useLiveView } from './live/use-live-view.js';
import { Appearance } from './motion/appearance.js';
import { MotionPreference } from './motion/preference.js';
import { effectiveMotion, useReducedMotion } from './motion/reduced-motion.js';
import { Sources } from './sources/sources.js';
import { MacShell } from './shell/mac-shell.js';
import { activeModal, focusAvailable } from './shell/focus.js';
import { useSourceHealth } from './shell/source-health.js';

interface AppOptions {
  /** Deliberate injection only. Issue #30 owns the native HTTP implementation. */
  fetch?: typeof globalThis.fetch;
  native?: NativeClient;
  cache?: QueryClient;
}

type SettingsInvoker = HTMLElement | 'warning' | 'settings' | null;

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
  const [settings, setSettings] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const enteringAppearance = useRef(false);
  const [appearance, setAppearance] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'appearance' | 'ai'>(
    'appearance',
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const warningButton = useRef<HTMLButtonElement>(null);
  const warningPanel = useRef<HTMLDivElement>(null);
  const sourcesHeading = useRef<HTMLHeadingElement>(null);
  const restore = useRef<SettingsInvoker>(null);
  const settingsActive = settings || appearance;
  const active = useRef(settingsActive);
  active.current = settingsActive;
  const openSettings = useCallback(
    (invoker: SettingsInvoker, sources = false) => {
      if (active.current || activeModal()) return;
      restore.current = invoker;
      setShowSources(sources);
      setSettings(true);
    },
    [],
  );
  const [previewShares, setPreviewShares] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const { warning, record: recordSource } = useSourceHealth(
    state.phase === 'ready' && state.healthy && rendered.status !== 'held'
      ? state.session
      : undefined,
    rendered.status === 'live' ? rendered.generation : undefined,
    settings && showSources,
  );
  const reduced = useReducedMotion();
  const { value } = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  useEffect(() => {
    let listening = true;
    const stops: (() => void)[] = [];
    function remember(pending: Promise<() => void>) {
      void pending
        .then((stop) => {
          if (listening) stops.push(stop);
          else stop();
        })
        .catch(() => {});
    }
    remember(
      native.listen('service-power', (event) => {
        if (listening) connection.power(event);
      }),
    );
    remember(
      native.listen('open-settings', () => {
        if (!listening) return;
        const target = document.activeElement;
        openSettings(
          target === warningButton.current ||
            (target && warningPanel.current?.contains(target))
            ? 'warning'
            : target === settingsButton.current
              ? 'settings'
              : target instanceof HTMLElement
                ? target
                : null,
        );
      }),
    );
    const close = () => {
      connection.close();
      preference.dispose();
    };
    window.addEventListener('pagehide', close);
    connection.open();
    return () => {
      listening = false;
      window.removeEventListener('pagehide', close);
      for (const stop of stops) stop();
      close();
    };
  }, [connection, native, openSettings, preference]);
  useEffect(() => {
    preference.connect(state.session, state.healthy);
  }, [preference, state.session, state.healthy]);

  // The Settings list hands off to the Appearance and AI dialog without
  // restoring focus in between.
  function openSection(section: 'appearance' | 'ai') {
    enteringAppearance.current = true;
    setSettings(false);
    setSettingsSection(section);
    setAppearance(true);
    preference.refresh();
  }

  function restoreFocus() {
    if (active.current || activeModal()) return;
    const target = restore.current;
    restore.current = null;
    if (target === 'warning' && focusAvailable(warningButton.current)) return;
    if (target instanceof HTMLElement && focusAvailable(target)) return;
    if (
      (target === 'warning' || target === 'settings') &&
      focusAvailable(settingsButton.current)
    )
      return;
    focusAvailable(heading.current);
  }

  return (
    <QueryClientProvider client={queries}>
      <MacShell
        connection={state}
        view={rendered}
        motion={effectiveMotion(value, reduced)}
        motionPreferenceKey={JSON.stringify([
          value.style,
          value.speeds.slide,
          value.speeds.lift,
          value.speeds.crossfade,
          reduced,
        ])}
        reduced={reduced}
        previewShare={
          previewShares.get(view.viewId) ?? shellGeometry.previewShare
        }
        onPreviewShare={(share) =>
          setPreviewShares((shares) => new Map(shares).set(view.viewId, share))
        }
        warning={warning?.detail}
        settingsActive={settingsActive}
        heading={heading}
        settingsButton={settingsButton}
        warningButton={warningButton}
        warningPanel={warningPanel}
        openSettings={() => openSettings('settings')}
        openSources={() => openSettings('warning', true)}
        retry={connection.retry}
      />
      <Dialog.Root open={settings} onOpenChange={setSettings}>
        <Dialog.Portal>
          <Dialog.Overlay className="appearance-overlay" />
          <Dialog.Content
            className="appearance"
            aria-modal="true"
            onOpenAutoFocus={(event) => {
              if (showSources && sourcesHeading.current) {
                event.preventDefault();
                sourcesHeading.current.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (enteringAppearance.current)
                enteringAppearance.current = false;
              else restoreFocus();
            }}
          >
            <Dialog.Title>Settings</Dialog.Title>
            <Dialog.Description>
              Manage Accomplice and your connected tools.
            </Dialog.Description>
            {!showSources && (
              <>
                <button onClick={() => setShowSources(true)}>Sources</button>
                <button onClick={() => openSection('ai')}>AI</button>
                <button onClick={() => openSection('appearance')}>
                  Appearance
                </button>
              </>
            )}
            {showSources && (
              <button onClick={() => setShowSources(false)}>
                Back to Settings
              </button>
            )}
            {showSources &&
              (state.healthy && state.session ? (
                <Sources
                  key={state.session.id}
                  client={state.session.client}
                  headingRef={sourcesHeading}
                  onSourceHealth={recordSource}
                  openSlack={() =>
                    native.openSlackSetup?.() ??
                    Promise.reject(new Error('Browser unavailable'))
                  }
                />
              ) : (
                <>
                  <h2 ref={sourcesHeading} tabIndex={-1}>
                    Sources
                  </h2>
                  <p role="status">
                    Local Accomplice service is unavailable. Source status is
                    not up to date.
                  </p>
                </>
              ))}
            <Dialog.Close asChild>
              <button type="button">Done</button>
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Appearance
        open={appearance}
        setOpen={setAppearance}
        preference={preference}
        reduced={reduced}
        section={settingsSection}
        chooseSection={setSettingsSection}
        ai={
          appearance &&
          settingsSection === 'ai' && (
            <AiSettings
              key={state.session?.id}
              session={state.session}
              healthy={state.phase === 'ready' && state.healthy}
              cache={queries}
            />
          )
        }
        restoreFocus={restoreFocus}
      />
    </QueryClientProvider>
  );
}
