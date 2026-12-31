import { retryContentRead } from './connection/async.js';
import {
  FirstRun,
  FirstRunLoading,
  useOnboarding,
} from './onboarding/first-run.js';
import { useProfileInvalidations } from './profile/profile-live.js';
import {
  ImportantChannels,
  ProfileSettings,
  type EditorGate,
} from './profile/editors.js';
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
import {
  QueryClientProvider,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { BackgroundServiceSettings } from './settings/background-service.js';
import { AiSettings } from './ai/settings.js';
import { appearanceKeys, type AppearanceValues } from '@accomplice/contract';
import { createClientCache } from './live/cache.js';
import { LiveView, useLiveView } from './live/use-live-view.js';
import { Appearance, timelinePreferences } from './motion/appearance.js';
import {
  TimelineHues,
  type TimelineEnvironment,
} from './live/conversation-timeline.js';
import { TimeZoneReporter } from './settings/time-zone.js';
import { AppearancePreference } from './settings/preference.js';
import { MotionPreference } from './motion/preference.js';
import { effectiveMotion, useReducedMotion } from './motion/reduced-motion.js';
import { RejectedEventLog } from './sources/rejected-events.js';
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
import { useProblems } from './shell/problems.js';
import { useSourceHealth } from './shell/source-health.js';

interface AppOptions {
  /** Deliberate injection only. Issue #30 owns the native HTTP implementation. */
  fetch?: typeof globalThis.fetch;
  native?: NativeClient;
  cache?: QueryClient;
  initialViewId?: string;
}

const sections = [
  'Profile',
  'Sources',
  'AI',
  'Keyboard',
  'Appearance',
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
  const databaseEpoch = useSyncExternalStore(
    view.databaseEpoch.subscribe,
    view.databaseEpoch.get,
  );
  const triageActive = useRef(false);
  const rendered = useLiveView(view, state.phase === 'ready' && state.healthy);
  const directory = useQuery(
    {
      queryKey: ['held-view-directory', state.session?.id, view.viewId],
      enabled:
        state.healthy &&
        !!state.session &&
        rendered.status === 'held' &&
        view.viewId !== 'scratch' &&
        !state.failure,
      queryFn: ({ signal }) =>
        retryContentRead(
          signal,
          (signal) => state.session!.client.listViews({ signal }),
          2,
        ),
      gcTime: 0,
      retry: false,
    },
    queries,
  );
  const [section, setSection] = useState<Section>();
  const [revisit, setRevisit] = useState(false);
  const onboardingSession = state.healthy ? state.session : undefined;
  const setup = useOnboarding(queries, state.session, state.healthy, revisit);

  // Unknown onboarding is not an unfinished checklist. Keep the shell and
  // Settings reachable until this session proves first run is needed.
  const firstRun = revisit || (!section && setup.data?.finishedAt === null);
  const firstRunRef = useRef(firstRun);
  firstRunRef.current = firstRun;
  const permission = useRef({
    access,
    session: state.session,
    held: rendered.status !== 'live',
    epoch: 0,
  });
  if (
    permission.current.access !== access ||
    permission.current.session !== state.session ||
    permission.current.held !== (rendered.status !== 'live')
  )
    permission.current = {
      access,
      session: state.session,
      held: rendered.status !== 'live',
      epoch: permission.current.epoch + 1,
    };
  const profileAccess = useProfileInvalidations(
    (firstRun && setup.data?.selectedSource === 'slack') ||
      section === 'Profile' ||
      section === 'Sources' ||
      (!firstRun && view.viewId !== 'scratch')
      ? onboardingSession
      : undefined,
  );
  const hues = useMemo(() => new TimelineHues(), [state.session?.id]);
  useLayoutEffect(() => {
    for (const [key, at] of access) hues.retire(key, at);
  }, [access, hues]);
  const accessEpoch = permission.current.epoch + profileAccess.epoch;
  const settingsGate = useRef<EditorGate>(undefined);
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
  const conversationList = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const warningButton = useRef<HTMLButtonElement>(null);
  const warningPanel = useRef<HTMLDivElement>(null);
  const restore = useRef<SettingsInvoker | undefined>(undefined);
  const settingsActive = section !== undefined;
  const active = useRef(settingsActive);
  active.current = settingsActive || firstRun;
  const openSettings = useCallback(
    (
      invoker: SettingsInvoker,
      fromWarning = false,
      initial: Section = 'Profile',
    ) => {
      if (
        active.current ||
        (triageActive.current && !fromWarning) ||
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
  const reachable =
    state.phase === 'ready' && state.healthy && rendered.status !== 'held'
      ? state.session
      : undefined;
  const sourceHealth = useSourceHealth(
    reachable,
    section === 'Sources' || firstRun,
  );
  const { importing, record: recordSource } = sourceHealth;
  const problems = useProblems({
    session: reachable,
    sources: sourceHealth,
    paused: section === 'AI' || firstRun,
    cache: queries,
  });
  const reduced = useReducedMotion();
  const { value } = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  const fields = useSyncExternalStore(
    appearance.state.subscribe,
    appearance.state.get,
  );
  const effectiveZone = useSyncExternalStore(
    timeZone.state.subscribe,
    timeZone.state.get,
  );
  const theme = Object.fromEntries(
    appearanceKeys.map((key) => [key, fields[key].value]),
  ) as AppearanceValues;
  // Until both are confirmed, and through a disconnect, the Dock keeps the icon it has.
  const iconConfirmed = fields.appIcon.available && fields.accent.available;
  useEffect(() => {
    if (iconConfirmed)
      void native.setAppIcon?.(theme.appIcon, theme.accent).catch(() => {});
  }, [native, iconConfirmed, theme.appIcon, theme.accent]);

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
    remember(
      native.listen('undo-choice', () => {
        if (listening) dispatcher.invoke(shellCommands.current, 'undo');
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
    if (
      triageActive.current ||
      firstRunRef.current ||
      settingsGate.current === 'pending'
    )
      return;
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
        available: () => !firstRunRef.current && !sheetOpen.current && !!portal,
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
  }, [dispatcher, section, sheet, snapshot, state.session, firstRun]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (firstRunRef.current) return;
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
    if (settingsGate.current === 'pending') return;
    settingsGate.current = undefined;
    preference.discardFailedSave();
    setSection(undefined);
  }, [preference]);

  function openSection(next: string) {
    const choice = sections.find((item) => item === next);
    if (!choice || section === choice || settingsGate.current === 'pending')
      return;
    settingsGate.current = undefined;
    if (!sharesMotion(section) && sharesMotion(choice)) preference.refresh();
    setSection(choice);
  }

  useLayoutEffect(() => {
    if (section) focusAvailable(settingsHeading.current);
    else if (restore.current !== undefined && !firstRun) restoreFocus();
  }, [section, firstRun]);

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
    if (
      target === 'settings' &&
      conversationList.current?.hasAttribute('aria-activedescendant') &&
      focusAvailable(conversationList.current)
    )
      return;
    if (target === 'warning' && focusAvailable(warningButton.current)) return;
    if (target instanceof HTMLElement && focusAvailable(target)) return;
    if (
      (target === 'warning' || target === 'settings') &&
      focusAvailable(settingsButton.current)
    )
      return;
    focusAvailable(heading.current);
  }

  const timeline: TimelineEnvironment = {
    preferences: timelinePreferences(
      appearance.getConversationPreferences(),
      effectiveZone,
    ),
    hues,
    profile: profileAccess,
    subscribePreviewAccess: (listener) => {
      const stops = [
        view.subscribeCache(listener),
        view.presentation.subscribe(listener),
        view.access.subscribe(listener),
        connection.state.subscribe(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    sources: {
      slack: {
        original: native.openSource,
        place: native.openSourcePlace,
      },
    },
  };

  return (
    <QueryClientProvider client={queries}>
      <ThemeScope
        mode={theme.themeMode}
        accent={theme.accent}
        density={theme.density}
        font={theme.typeface}
        reducedMotion={reduced}
      >
        <div
          hidden={settingsActive || firstRun}
          inert={settingsActive || firstRun}
        >
          <MacShell
            native={native}
            key={databaseEpoch}
            connection={state}
            attention={connection.attention}
            access={access}
            triageActive={triageActive}
            view={rendered}
            heldDirectory={
              state.healthy &&
              !state.failure &&
              !directory.isFetching &&
              !directory.isError
                ? directory.data?.views
                : undefined
            }
            selectView={connection.selectView}
            viewIdentity={view.viewId}
            openSource={native.openSource}
            openMarkdownLink={native.openMarkdownLink}
            timeline={timeline}
            readPreviewAccess={(key) => {
              const now = connection.state.get();
              if (now.phase === 'ready' && now.healthy && !active.current) {
                const admitted = view.readPreviewAccess(key);
                if (admitted?.session === now.session?.id) return admitted;
              }
            }}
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
            problems={problems}
            importing={importing}
            settingsActive={settingsActive || firstRun}
            heading={heading}
            list={conversationList}
            settingsButton={settingsButton}
            warningButton={warningButton}
            warningPanel={warningPanel}
            shortcuts={snapshot.value}
            commands={shellCommands}
            openSettings={() => openSettings('settings')}
            openPage={(page) => openSettings('warning', true, page)}
            retry={connection.retry}
            {...(native.resumeUpdate && {
              resumeUpdate: connection.resumeUpdate,
            })}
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
            showInApplications={() => {
              void native.showInApplications?.().catch(() => undefined);
            }}
          />
        </div>
        {firstRun &&
          (onboardingSession && setup.data ? (
            <FirstRun
              key={onboardingSession.id}
              value={setup.data}
              session={onboardingSession}
              cache={queries}
              accessEpoch={accessEpoch}
              profileHeld={profileAccess.held}
              profileRetry={profileAccess.retry}
              readFailed={setup.isError}
              importedCount={
                rendered.status === 'live'
                  ? rendered.projection.directory?.views.find(
                      ({ key }) => key === 'catch-up',
                    )?.counts.total
                  : undefined
              }
              accept={setup.accept}
              refresh={() => void setup.refetch()}
              revisit={revisit}
              leave={() => {
                setRevisit(false);
                restore.current = 'settings';
              }}
              finish={() => {
                setRevisit(false);
                connection.selectView('local-todo');
                restore.current = null;
              }}
              openSlack={() =>
                native.openSlackSetup?.() ??
                Promise.reject(new Error('Browser unavailable'))
              }
            />
          ) : (
            <FirstRunLoading
              failed={setup.isError || !onboardingSession}
              retry={() =>
                onboardingSession ? void setup.refetch() : connection.retry()
              }
            />
          ))}
        {section && !firstRun && (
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
                <>
                  <Sources
                    key={state.session.id}
                    client={state.session.client}
                    onSourceHealth={recordSource}
                    reportBusy={(busy) => {
                      settingsGate.current = busy ? 'pending' : undefined;
                    }}
                    renderImportant={(source) => (
                      <ImportantChannels
                        source={source}
                        accessEpoch={accessEpoch}
                        held={profileAccess.held}
                        accessRetry={profileAccess.retry}
                        session={state.session!}
                        report={(gate) => {
                          settingsGate.current = gate;
                        }}
                      />
                    )}
                    openSlack={() =>
                      native.openSlackSetup?.() ??
                      Promise.reject(new Error('Browser unavailable'))
                    }
                  />
                  <RejectedEventLog preference={appearance} />
                </>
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
                accessEpoch={accessEpoch}
                timeline={timeline}
                recoveredUpdate={state.recoveredUpdate}
                reportBusy={(busy) => {
                  settingsGate.current = busy ? 'pending' : undefined;
                }}
              />
            )}
            {section === 'Appearance' && (
              <Appearance
                appearance={appearance}
                motion={preference}
                timeZone={effectiveZone}
                reduced={reduced}
              />
            )}
            {section === 'Profile' &&
              (state.healthy && state.session ? (
                <ProfileSettings
                  key={state.session.id}
                  session={state.session}
                  accessEpoch={accessEpoch}
                  held={profileAccess.held}
                  accessRetry={profileAccess.retry}
                  report={(gate) => {
                    settingsGate.current = gate;
                  }}
                  getStarted={() => {
                    if (settingsGate.current !== 'pending') {
                      setRevisit(true);
                      setSection(undefined);
                    }
                  }}
                />
              ) : (
                <p role="status">
                  The local service is unavailable. Profile will reload when it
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
