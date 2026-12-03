import { TopicsSettings } from './topics/settings.js';
import {
  Button,
  Dialog,
  OverlayScope,
  SettingsPage,
  ThemeScope,
  shellGeometry,
} from '@accomplice/ui';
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
import { BackgroundServiceSettings } from './settings/background-service.js';
import { AiSettings } from './ai/settings.js';
import { appearanceKeys, type AppearanceValues } from '@accomplice/contract';
import { createClientCache } from './live/cache.js';
import { LiveView, useLiveView } from './live/use-live-view.js';
import { Appearance } from './motion/appearance.js';
import { TimeZoneReporter } from './settings/time-zone.js';
import { AppearancePreference } from './settings/preference.js';
import { MotionPreference } from './motion/preference.js';
import { effectiveMotion, useReducedMotion } from './motion/reduced-motion.js';
import { Sources } from './sources/sources.js';
import { MacShell } from './shell/mac-shell.js';
import { activeModal, focusAvailable } from './shell/focus.js';
import {
  ShortcutDispatch,
  interactiveOverlay,
  type Commands,
} from './keyboard/dispatch.js';
import { hintFor, hintText } from './keyboard/hints.js';
import { ShortcutPreference } from './keyboard/preference.js';
import { KeyboardSettings } from './keyboard/settings.js';
import { ShortcutList } from './keyboard/shortcut-list.js';
import { useSourceHealth } from './shell/source-health.js';

interface AppOptions {
  /** Deliberate injection only. Issue #30 owns the native HTTP implementation. */
  fetch?: typeof globalThis.fetch;
  native?: NativeClient;
  cache?: QueryClient;
  initialViewId?: string;
}

const sections = [
  'Sources',
  'AI',
  'Appearance',
  'Keyboard',
  'Topics',
  'Background Service',
] as const;
type Section = (typeof sections)[number];
const sharesMotion = (section: Section | undefined) =>
  section === 'AI' || section === 'Appearance';

type SettingsInvoker = HTMLElement | 'warning' | 'settings' | null;

export function App({
  fetch,
  native = nativeClient,
  cache,
  initialViewId = 'local-todo',
}: AppOptions) {
  const [queries] = useState(() => cache ?? createClientCache());
  const { view, connection, preference, appearance, shortcuts, timeZone } =
    useMemo(() => {
      const view = new LiveView(initialViewId, queries);
      const timeZone = new TimeZoneReporter();
      const appearance = new AppearancePreference(
        undefined,
        (serial, response) => {
          shortcuts.accept(serial, response);
          timeZone.accept(response);
        },
      );
      const shortcuts = new ShortcutPreference(appearance);
      return {
        view,
        connection: new ConnectionController(native, view, fetch),
        appearance,
        shortcuts,
        timeZone,
        preference: new MotionPreference(queries, undefined, appearance.read),
      };
    }, [queries, native, fetch, initialViewId]);
  const state = useSyncExternalStore(
    connection.state.subscribe,
    connection.state.get,
  );
  const access = useSyncExternalStore(view.access.subscribe, view.access.get);
  const triageActive = useRef(false);
  const rendered = useLiveView(view, state.phase === 'ready' && state.healthy);
  const [section, setSection] = useState<Section>();
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const [sheet, setSheet] = useState(false);
  const sheetOpen = useRef(false);
  const sheetInvoker = useRef<HTMLElement | null>(null);
  const sheetToKeyboard = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const shellCommands = useRef<Commands>({});
  const appCommands = useRef<Commands>({});
  const [dispatcher] = useState(() => new ShortcutDispatch());
  const { snapshot } = useSyncExternalStore(
    shortcuts.state.subscribe,
    shortcuts.state.get,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const settingsHeading = useRef<HTMLHeadingElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const warningButton = useRef<HTMLButtonElement>(null);
  const warningPanel = useRef<HTMLDivElement>(null);
  const restore = useRef<SettingsInvoker | undefined>(undefined);
  const settingsActive = section !== undefined;
  const active = useRef(settingsActive);
  active.current = settingsActive;
  const openSettings = useCallback(
    (
      invoker: SettingsInvoker,
      fromWarning = false,
      initial: Section = 'Sources',
    ) => {
      if (
        active.current ||
        triageActive.current ||
        sheetOpen.current ||
        (fromWarning ? activeModal() : interactiveOverlay())
      )
        return;
      active.current = true;
      restore.current = invoker;
      setSection(initial);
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
        if (listening) dispatcher.invoke(appCommands.current, 'settings');
      }),
    );
    remember(
      native.listen('open-shortcuts', () => {
        if (listening) dispatcher.invoke(appCommands.current, 'shortcuts');
      }),
    );
    const close = () => {
      connection.close();
      preference.dispose();
      appearance.connect(undefined, false);
      shortcuts.connect(undefined, false);
      timeZone.connect(undefined);
    };
    window.addEventListener('pagehide', close);
    window.addEventListener('focus', connection.focus);
    window.addEventListener('focus', timeZone.observe);
    document.addEventListener('visibilitychange', timeZone.observe);
    const zoneTimer = window.setInterval(timeZone.observe, 60_000);
    connection.open();
    return () => {
      listening = false;
      window.removeEventListener('pagehide', close);
      window.removeEventListener('focus', connection.focus);
      window.removeEventListener('focus', timeZone.observe);
      document.removeEventListener('visibilitychange', timeZone.observe);
      window.clearInterval(zoneTimer);
      for (const stop of stops) stop();
      close();
    };
  }, [
    appearance,
    connection,
    dispatcher,
    native,
    preference,
    shortcuts,
    timeZone,
  ]);
  useLayoutEffect(() => {
    timeZone.connect(state.healthy ? state.session : undefined);
    shortcuts.connect(state.session, state.healthy);
    appearance.connect(state.session, state.healthy);
    preference.connect(state.session, state.healthy);
  }, [
    appearance,
    preference,
    shortcuts,
    timeZone,
    state.session,
    state.healthy,
  ]);

  function currentInvoker(): SettingsInvoker {
    const target = document.activeElement;
    if (
      target === warningButton.current ||
      (target && warningPanel.current?.contains(target))
    )
      return 'warning';
    if (target === settingsButton.current) return 'settings';
    return target instanceof HTMLElement ? target : null;
  }

  function closeSheet() {
    sheetOpen.current = false;
    setSheet(false);
  }

  function goToKeyboard() {
    if (triageActive.current) return;
    sheetToKeyboard.current = true;
    if (!active.current) restore.current = sheetInvoker.current;
    active.current = true;
    setSection('Keyboard');
    closeSheet();
  }

  useLayoutEffect(() => {
    appCommands.current = {
      settings: {
        available: () =>
          !active.current && !sheetOpen.current && !triageActive.current,
        run: () => openSettings(currentInvoker()),
      },
      shortcuts: {
        available: () => !sheetOpen.current && !!portal,
        run: () => {
          sheetInvoker.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          sheetToKeyboard.current = false;
          sheetOpen.current = true;
          setSheet(true);
        },
      },
    };
  }, [openSettings, portal]);

  useLayoutEffect(() => {
    dispatcher.clear();
  }, [dispatcher, section, sheet, snapshot, state.session]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      dispatcher.keydown(event, shortcuts.state.get().snapshot.value, {
        ...shellCommands.current,
        ...appCommands.current,
      });
    }
    const observer = new MutationObserver(() => {
      if (dispatcher.pending && interactiveOverlay()) dispatcher.clear();
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-state'],
      subtree: true,
      childList: true,
    });
    window.addEventListener('keydown', keydown);
    window.addEventListener('blur', dispatcher.clear);
    document.addEventListener('focusin', dispatcher.clear);
    document.addEventListener('focusout', dispatcher.clear);
    document.addEventListener('compositionstart', dispatcher.clear);
    document.addEventListener('visibilitychange', dispatcher.clear);
    return () => {
      observer.disconnect();
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('blur', dispatcher.clear);
      document.removeEventListener('focusin', dispatcher.clear);
      document.removeEventListener('focusout', dispatcher.clear);
      document.removeEventListener('compositionstart', dispatcher.clear);
      document.removeEventListener('visibilitychange', dispatcher.clear);
    };
  }, [dispatcher, shortcuts]);

  useEffect(() => {
    void native
      .updateShortcutHints?.({
        settings: hintText(hintFor(snapshot.value, 'settings')),
        shortcuts: hintText(hintFor(snapshot.value, 'shortcuts')),
      })
      .catch(() => {});
  }, [native, snapshot.value]);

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
            access={access}
            triageActive={triageActive}
            view={rendered}
            selectView={connection.selectView}
            viewIdentity={view.viewId}
            openSource={native.openSource}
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
            shortcuts={snapshot.value}
            commands={shellCommands}
            openSettings={() => openSettings('settings')}
            openSources={() => openSettings('warning', true)}
            retry={connection.retry}
            openBackground={() =>
              openSettings(currentInvoker(), false, 'Background Service')
            }
            openLoginItems={() =>
              void native
                .openLoginItems?.()
                .catch(() =>
                  openSettings(currentInvoker(), false, 'Background Service'),
                )
            }
          />
        </div>
        {section && (
          <SettingsPage
            title={'Settings › ' + section}
            sections={
              state.background && state.background !== 'development'
                ? sections
                : sections.slice(0, -1)
            }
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
            {section === 'Background Service' && (
              <BackgroundServiceSettings
                state={state}
                native={native}
                recheck={connection.focus}
                heading={settingsHeading}
              />
            )}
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
            {section === 'Topics' &&
              (state.healthy && state.session ? (
                <TopicsSettings
                  key={state.session.id}
                  client={state.session.client}
                />
              ) : (
                <p role="status">
                  The local service is unavailable. Topics will reload when it
                  reconnects.
                </p>
              ))}
            {section === 'Keyboard' && (
              <KeyboardSettings
                key={state.session?.id}
                preference={shortcuts}
                connected={state.healthy}
                heading={settingsHeading}
              />
            )}
          </SettingsPage>
        )}
        <OverlayScope target={portal}>
          <Dialog
            open={sheet}
            title="Keyboard shortcuts"
            closeLabel="Close"
            onOpenChange={(open) => {
              if (!open) closeSheet();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              focusAvailable(search.current);
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (
                !sheetToKeyboard.current &&
                focusAvailable(sheetInvoker.current)
              )
                return;
              focusAvailable(
                active.current ? settingsHeading.current : heading.current,
              );
            }}
          >
            <ShortcutList value={snapshot.value} search={search} />
            {!triageActive.current && (
              <Button onClick={goToKeyboard}>Keyboard settings</Button>
            )}
          </Dialog>
          <div ref={setPortal} />
        </OverlayScope>
      </ThemeScope>
    </QueryClientProvider>
  );
}
