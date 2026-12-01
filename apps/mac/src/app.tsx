import { SettingsPage, ThemeScope, shellGeometry } from '@accomplice/ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ConnectionController } from './connection/controller.js';
import { nativeClient, type NativeClient } from './connection/native.js';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { AiSettings } from './ai/settings.js';
import { appearanceKeys, type AppearanceValues } from '@accomplice/contract';
import { createClientCache } from './live/cache.js';
import { LiveView, useLiveView } from './live/use-live-view.js';
import { Appearance } from './motion/appearance.js';
import { AppearancePreference } from './settings/preference.js';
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

const sections = ['Sources', 'AI', 'Appearance', 'Keyboard'] as const;
type Section = (typeof sections)[number];
const sharesMotion = (section: Section | undefined) =>
  section === 'AI' || section === 'Appearance';

type SettingsInvoker = HTMLElement | 'warning' | 'settings' | null;

export function App({ fetch, native = nativeClient, cache }: AppOptions) {
  const [queries] = useState(() => cache ?? createClientCache());
  const { view, connection, preference, appearance } = useMemo(() => {
    const view = new LiveView('scratch', queries);
    const appearance = new AppearancePreference();
    return {
      view,
      connection: new ConnectionController(native, view, fetch),
      appearance,
      preference: new MotionPreference(queries, undefined, appearance.read),
    };
  }, [queries, native, fetch]);
  const state = useSyncExternalStore(
    connection.state.subscribe,
    connection.state.get,
  );
  const rendered = useLiveView(view, state.phase === 'ready' && state.healthy);
  const [section, setSection] = useState<Section>();
  const heading = useRef<HTMLHeadingElement>(null);
  const settingsHeading = useRef<HTMLHeadingElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const warningButton = useRef<HTMLButtonElement>(null);
  const warningPanel = useRef<HTMLDivElement>(null);
  const restore = useRef<SettingsInvoker | undefined>(undefined);
  const settingsActive = section !== undefined;
  const active = useRef(settingsActive);
  active.current = settingsActive;
  const openSettings = useCallback((invoker: SettingsInvoker) => {
    if (active.current || activeModal()) return;
    active.current = true;
    restore.current = invoker;
    setSection('Sources');
  }, []);
  const [previewShares, setPreviewShares] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const { warning, record: recordSource } = useSourceHealth(
    state.phase === 'ready' && state.healthy && rendered.status !== 'held'
      ? state.session
      : undefined,
    rendered.status === 'live' ? rendered.generation : undefined,
    section === 'Sources',
  );
  const reduced = useReducedMotion();
  const { value } = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  const fields = useSyncExternalStore(
    appearance.state.subscribe,
    appearance.state.get,
  );
  const theme = Object.fromEntries(
    appearanceKeys.map((key) => [key, fields[key].value]),
  ) as AppearanceValues;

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
      appearance.connect(undefined, false);
    };
    window.addEventListener('pagehide', close);
    connection.open();
    return () => {
      listening = false;
      window.removeEventListener('pagehide', close);
      for (const stop of stops) stop();
      close();
    };
  }, [appearance, connection, native, openSettings, preference]);
  useLayoutEffect(() => {
    appearance.connect(state.session, state.healthy);
    preference.connect(state.session, state.healthy);
  }, [appearance, preference, state.session, state.healthy]);

  const closeSettings = useCallback(() => {
    preference.discardFailedSave();
    setSection(undefined);
  }, [preference]);

  function openSection(next: string) {
    const choice = sections.find((item) => item === next);
    if (!choice || section === choice) return;
    if (!sharesMotion(section) && sharesMotion(choice)) preference.refresh();
    setSection(choice);
  }

  useLayoutEffect(() => {
    if (section) focusAvailable(settingsHeading.current);
    else if (restore.current !== undefined) restoreFocus();
  }, [section]);

  useEffect(() => {
    if (!settingsActive) return;
    function escape(event: KeyboardEvent) {
      // Radix's document-level dismiss handlers are upstream of window.
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        activeModal()
      )
        return;
      event.preventDefault();
      closeSettings();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [settingsActive, closeSettings]);

  function restoreFocus() {
    if (active.current || activeModal()) return;
    const target = restore.current;
    restore.current = undefined;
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
      <ThemeScope
        mode={theme.themeMode}
        accent={theme.accent}
        density={theme.density}
        font={theme.typeface}
        reducedMotion={reduced}
      >
        <div hidden={settingsActive} inert={settingsActive}>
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
              setPreviewShares((shares) =>
                new Map(shares).set(view.viewId, share),
              )
            }
            warning={warning?.detail}
            settingsActive={settingsActive}
            heading={heading}
            settingsButton={settingsButton}
            warningButton={warningButton}
            warningPanel={warningPanel}
            openSettings={() => openSettings('settings')}
            openSources={() => openSettings('warning')}
            retry={connection.retry}
          />
        </div>
        {section && (
          <SettingsPage
            title={'Settings › ' + section}
            sections={sections}
            current={section}
            select={openSection}
            back={closeSettings}
            heading={settingsHeading}
            nativeDrag
          >
            {section === 'Sources' &&
              (state.healthy && state.session ? (
                <Sources
                  key={state.session.id}
                  client={state.session.client}
                  onSourceHealth={recordSource}
                  openSlack={() =>
                    native.openSlackSetup?.() ??
                    Promise.reject(new Error('Browser unavailable'))
                  }
                />
              ) : (
                <p role="status">
                  Local Accomplice service is unavailable. Source status is not
                  up to date.
                </p>
              ))}
            {section === 'AI' && (
              <AiSettings
                key={state.session?.id}
                session={state.session}
                healthy={state.phase === 'ready' && state.healthy}
                cache={queries}
              />
            )}
            {section === 'Appearance' && (
              <Appearance
                appearance={appearance}
                motion={preference}
                reduced={reduced}
              />
            )}
            {section === 'Keyboard' && (
              <p>Keyboard shortcut settings are coming later.</p>
            )}
          </SettingsPage>
        )}
      </ThemeScope>
    </QueryClientProvider>
  );
}
