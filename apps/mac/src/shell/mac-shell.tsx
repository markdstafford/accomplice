import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  ActionFailure,
  Banner,
  Button,
  Menu,
  clampWidth,
  Icon,
  IconButton,
  OverlayScope,
  HoverPopover,
  PaneFrame,
  PopoverSection,
  PreviewPane,
  SearchPlaceholder,
  ShellContent,
  ShellCount,
  ShellFrame,
  ShellIndicator,
  ShellStatus,
  ShellToolbar,
  shellGeometry,
  shellIcons,
  Splitter,
  TriageViewTag,
  viewIcons,
  useShellWidth,
  ViewSwitcher,
  type HoverPopoverMode,
  type Notice,
  type RowMotionPlayback,
} from '@accomplice/ui';
import type { NativeClient } from '../connection/native.js';
import { ReleaseUpdate, useReleaseUpdate } from './release-update.js';
import type { ConnectionState } from '../connection/controller.js';
import { ViewSettings } from '../live/view-settings.js';
import { ScratchList } from '../live/scratch-list.js';
import type { TimelineEnvironment } from '../live/conversation-timeline.js';
import { TriageMode, type TriageEntry } from '../live/triage-mode.js';
import { captureQueue } from '../live/triage-session.js';
import type { AttentionActions } from '../live/attention-actions.js';
import type {
  ReadPreviewAccess,
  ViewPresentation,
} from '../live/use-live-view.js';
import {
  defaultPreviewWidth,
  shortcutAction,
  type ShortcutOverrides,
  type ViewPatch,
  type ViewDirectory,
} from '@accomplice/contract';
import { useQuery } from '@tanstack/react-query';
import type { ProblemPage, Problems } from './problems.js';
import type { ImportState } from './source-health.js';
import { aiReadiness } from '../ai/readiness.js';
import type { Commands } from '../keyboard/dispatch.js';
import { controlHint } from '../keyboard/hints.js';
import { shellActions } from './actions.js';
import { activeModal, focusAvailable, useRemovalFocus } from './focus.js';
import { ContentFallback, contentState } from './content-state.js';
import { useViewsColumn } from './views-column.js';

const geometry = shellGeometry;

const pageLabel: Record<ProblemPage, string> = {
  Sources: 'Open Sources',
  AI: 'Open AI settings',
};
const mostListed = 3;
function ProblemList({
  problems,
  openPage,
}: {
  problems: Problems['problems'];
  openPage: (page: ProblemPage) => void;
}) {
  return (['Sources', 'AI'] as const).map((page) => {
    const here = problems.filter((problem) => problem.page === page);
    const listed = here.filter(({ always }) => !always);
    const always = here.filter(({ always }) => always);
    return (
      here.length > 0 && (
        <PopoverSection key={page} title={page}>
          {listed.slice(0, mostListed).map(({ key, text }) => (
            <p key={key}>{text}</p>
          ))}
          {listed.length > mostListed && (
            <p>+{listed.length - mostListed} more</p>
          )}
          {always.map(({ key, text }) => (
            <p key={key}>{text}</p>
          ))}
          <Button onClick={() => openPage(page)}>{pageLabel[page]}</Button>
        </PopoverSection>
      )
    );
  });
}

export function MacShell({
  native,
  connection,
  attention,
  view,
  heldDirectory,
  selectView,
  viewIdentity,
  openSource,
  openMarkdownLink,
  timeline,
  readPreviewAccess,
  motion,
  motionPreferenceKey,
  reduced,
  previewShare,
  onPreviewShare,
  problems: { problems, banner, dismiss },
  importing,
  settingsActive,
  heading,
  list,
  settingsButton,
  warningButton,
  warningPanel,
  openSettings,
  openPage,
  openBackground,
  openLoginItems,
  resumeUpdate,
  showInApplications,
  retry,
  shortcuts,
  commands,
  access,
  triageActive,
}: {
  native?: NativeClient;
  connection: ConnectionState;
  attention?: AttentionActions | undefined;
  view: ViewPresentation;
  heldDirectory?: ViewDirectory['views'] | undefined;
  selectView?: (id: string) => void;
  viewIdentity?: string;
  openSource?: ((url: string) => Promise<void>) | undefined;
  openMarkdownLink?: ((url: string) => Promise<void>) | undefined;
  timeline: TimelineEnvironment;
  readPreviewAccess?: ReadPreviewAccess | undefined;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  reduced: boolean;
  previewShare: number;
  onPreviewShare: (share: number) => void;
  problems: Problems;
  importing: ImportState | null | undefined;
  settingsActive: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  list: RefObject<HTMLDivElement | null>;
  settingsButton: RefObject<HTMLButtonElement | null>;
  warningButton: RefObject<HTMLButtonElement | null>;
  warningPanel: RefObject<HTMLDivElement | null>;
  openSettings: () => void;
  openPage: (page: ProblemPage) => void;
  openBackground?: () => void;
  openLoginItems?: () => void;
  resumeUpdate?: () => void;
  showInApplications?: () => void;
  retry: () => void;
  shortcuts: ShortcutOverrides;
  commands: RefObject<Commands>;
  access: ReadonlyMap<string, number>;
  triageActive: RefObject<boolean>;
}) {
  const moreTrigger = (
    <IconButton
      label="More"
      icon={viewIcons.more}
      ref={settingsButton}
      variant="ghost"
    />
  );
  const width = useShellWidth();
  const stacked = width <= geometry.stackAt;
  const directory =
    view.status === 'live' ? view.projection.directory?.views : heldDirectory;
  const livePreset =
    view.status === 'live'
      ? directory?.find((p) => p.definition.id === view.viewId)
      : undefined;
  // An admitted definition is panel state, not authority for any rows.
  // Keep the same view's controls mounted while its data is held back.
  const sessionId = connection.session?.id;
  const [kept, setKept] = useState<{
    session: typeof sessionId;
    preset: NonNullable<typeof livePreset>;
  }>();
  if (livePreset && (kept?.preset !== livePreset || kept.session !== sessionId))
    setKept({ session: sessionId, preset: livePreset });
  const preset =
    livePreset ??
    ((view.status !== 'live' || !directory) &&
    kept &&
    kept.session === sessionId &&
    kept.preset.definition.id === viewIdentity
      ? kept.preset
      : undefined);
  const viewToken = preset?.definition.id;
  const empty = view.status === 'live' && view.projection.items.length === 0;
  // Views that had items in this session, so an empty one can say it is clear.
  const filled = useRef(new Set<string>());
  const filledKey = `${sessionId}:${viewIdentity}`;
  useLayoutEffect(() => {
    if (view.status === 'live' && !empty) filled.current.add(filledKey);
  });
  const ai = useQuery({
    queryKey: ['ai', sessionId, 'readiness'],
    enabled:
      empty &&
      preset?.key === 'todo' &&
      connection.healthy &&
      !!connection.session &&
      !settingsActive,
    queryFn: async ({ signal }) =>
      aiReadiness(
        await connection.session!.client.getAiConfiguration({ signal }),
      ),
    refetchInterval: 30_000,
    retry: false,
  });
  const state = contentState(
    connection,
    view,
    directory && {
      key: preset?.key,
      name: preset?.definition.name,
      importing,
      ai: ai.data ?? (ai.isError ? null : undefined),
      cleared: filled.current.has(filledKey),
    },
  );
  const [triageEntry, setTriageEntry] = useState<TriageEntry>();
  const triage =
    triageEntry &&
    triageEntry.sessionId === connection.session?.id &&
    triageEntry.viewId === viewIdentity
      ? triageEntry
      : undefined;
  const [triageDone, setTriageDone] = useState(false);
  const pendingViewFocus = useRef<string | null>(null);
  const triageCommands = useRef<Commands>({});
  const [selectFirstVersion, resetSelection] = useState(0);
  const returningFromTriage = useRef(false);
  triageActive.current = !!triage;
  useLayoutEffect(() => {
    if (triageEntry && !triage) setTriageEntry(undefined);
    if (!triage) setTriageDone(false);
    if (!triage && returningFromTriage.current) {
      returningFromTriage.current = false;
      if (view.status !== 'live')
        pendingViewFocus.current = viewIdentity ?? null;
      focusContent();
    }
  }, [triageEntry, triage, heading]);
  function exitTriage() {
    resetSelection((n) => n + 1);
    returningFromTriage.current = true;
    setTriageEntry(undefined);
  }
  function toggleTriage() {
    if (triage) {
      exitTriage();
      return;
    }
    if (!preset || !connection.session || view.status !== 'live') return;
    setViewMenu(false);
    setTriageEntry({
      initial: captureQueue(view.projection.items),
      viewId: view.viewId,
      name: preset.definition.name,
      generation: view.generation,
      sessionId: connection.session.id,
      baseline: access,
    });
  }
  const afterMenu = useRef<'settings' | 'viewSettings' | null>(null);
  const [viewMenu, setViewMenu] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [draft, setDraft] = useState<{ id: string; share: number }>();
  const [saveFailure, setSaveFailure] = useState<{
    id: string;
    patch: ViewPatch;
  }>();
  const [savingSettings, setSavingSettings] = useState<string>();
  const savedSession = useRef(connection.session);
  const activeView = useRef(viewToken);
  const saving = useRef(new Map<string, ViewPatch[]>());
  savedSession.current = connection.session;
  activeView.current = viewToken;
  useLayoutEffect(() => {
    setDraft(undefined);
    setViewMenu(false);
    setSaveFailure(undefined);
  }, [viewIdentity, connection.session?.id]);
  useLayoutEffect(() => {
    if (view.status === 'live' && directory && !livePreset) setViewMenu(false);
  }, [view.status, directory, livePreset]);
  function patch(patch: ViewPatch) {
    const session = connection.session;
    if (!session || !viewToken) return;
    const key = session.id + ':' + viewToken;
    const inFlight = saving.current.get(key);
    if (inFlight) {
      inFlight.push(patch);
      return;
    }
    const queue: ViewPatch[] = [patch];
    saving.current.set(key, queue);
    setSavingSettings(viewToken);
    const save = async () => {
      let intent = queue.shift();
      while (intent && savedSession.current === session) {
        const current = () =>
          savedSession.current === session && activeView.current === viewToken;
        if (current()) setSaveFailure(undefined);
        try {
          await session.client.patchView({
            params: { viewId: viewToken },
            body: intent,
          });
        } catch {
          if (current()) setSaveFailure({ id: viewToken, patch: intent });
        }
        intent = queue.shift();
      }
      saving.current.delete(key);
      if (savedSession.current === session)
        setSavingSettings((id) => (id === viewToken ? undefined : id));
    };
    void save();
  }
  const itemCommands = useRef<Commands>({});
  const [later, setLater] = useState<{ id: number; message: string }>();
  const laterId = useRef(0);
  const serviceDown =
    state.kind === 'notice' ||
    state.kind === 'replacement' ||
    state.kind === 'update-start' ||
    (state.kind === 'error' && state.serviceDown);
  const showWarning = !settingsActive && !serviceDown && problems.length > 0;
  const showBanner = showWarning && !!banner;
  const notice: Notice | undefined = later && {
    id: `later-${later.id}`,
    message: later.message,
    duration: 5000,
    onDismiss: () => setLater(undefined),
  };
  const [warningMode, setWarningMode] = useState<HoverPopoverMode>('closed');
  const warningOpen = warningMode === 'pinned';
  const updates = useReleaseUpdate(native);
  const shellAvailable = !settingsActive && !(showWarning && warningOpen);
  useLayoutEffect(() => {
    if (!shellAvailable) setLater(undefined);
  }, [shellAvailable]);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);

  const previewId = useId();
  const [previewShown, setPreviewShown] = useState(true);
  const [preview, setPreview] = useState<HTMLElement | null>(null);
  const previewPort = useRef<HTMLElement | null>(null);
  const attachPreview = useCallback((node: HTMLElement | null) => {
    previewPort.current = node;
    setPreview(node);
  }, []);
  const [listPane, setListPane] = useState<HTMLDivElement | null>(null);
  const movement = useRef<((delta: 1 | -1) => void) | null>(null);
  const warningHadFocus = useRef(false);
  const previewHandleHadFocus = useRef(false);
  const attachWarning = useRemovalFocus(warningHadFocus, warningButton);
  const attachWarningPanel = useRemovalFocus(warningHadFocus, warningPanel);
  const attachBanner = useRemovalFocus<HTMLDivElement>(warningHadFocus);
  const attachHandle = useRemovalFocus<HTMLDivElement>(previewHandleHadFocus);
  const focusedRetry = useRef<HTMLButtonElement | null>(null);

  // On launch or reload there is no previous view to hand focus to the list.
  // Consume this opportunity once, even if the first result is empty or an error.
  const initialFocusPending = useRef(true);
  useLayoutEffect(() => {
    if (!initialFocusPending.current) return;
    if (settingsActive || triage || document.activeElement !== document.body) {
      initialFocusPending.current = false;
      return;
    }
    if (state.kind === 'loading') return;
    initialFocusPending.current = false;
    if (state.kind === 'live' && preset) focusAvailable(list.current);
  }, [state.kind, settingsActive, triage, preset]);

  function focusContent() {
    if (pendingViewFocus.current || !focusAvailable(list.current))
      focusAvailable(heading.current);
  }
  function navigateView(id: string) {
    if (id === viewIdentity) {
      focusContent();
      return;
    }
    pendingViewFocus.current = id;
    focusAvailable(heading.current);
    selectView?.(id);
  }
  useLayoutEffect(() => {
    const pending = pendingViewFocus.current;
    if (!pending) return;
    // A view may load asynchronously. Only transfer focus if the user left it
    // on the heading while the old list was replaced.
    if (
      settingsActive ||
      triage ||
      document.activeElement !== heading.current ||
      state.kind === 'error'
    ) {
      pendingViewFocus.current = null;
    } else if (view.status === 'live' && view.viewId === pending) {
      pendingViewFocus.current = null;
      focusContent();
    }
  });

  function openView(id: string) {
    const entry = directory?.find(({ definition }) => definition.id === id);
    // To do and pinned views have their own entries in the left column.
    setBrowse(!!entry && entry.key !== 'todo' && !entry.definition.pinned);
    navigateView(id);
  }
  function showAll() {
    const all = directory?.find((entry) => entry.key === 'all');
    if (!all) return;
    setBrowse(true);
    navigateView(all.definition.id);
  }
  const views = useViewsColumn({
    width,
    focusContent,
    modal: settingsActive || !!triage,
    popoverOpen: showWarning && warningOpen,
    live: !!directory,
    selected: browse ? 'browse' : viewIdentity,
    directory,
    onView: (id) => {
      setBrowse(false);
      navigateView(id);
    },
    onBrowse: () => {
      setBrowse(true);
      const all = directory?.find((entry) => entry.key === 'all');
      if (!browse && all) navigateView(all.definition.id);
    },
  });
  const inPlace = !triage && views.mode === 'in-place';
  const contentWidth = width - (inPlace ? views.columnWidth : 0);
  // The open column already leads everywhere, so a single view needs only its
  // name. Without the column, that name opens the list of views.
  const switcher = !triage && !!directory && (browse || !inPlace);
  const usable = contentWidth - geometry.paneGap - geometry.previewMargin;
  const previewMax = Math.max(geometry.paneMin, usable - geometry.paneMin);
  const previewWidth = clampWidth(
    usable *
      (draft && draft.id === viewToken
        ? draft.share
        : preset
          ? (preset.definition.previewWidth ?? defaultPreviewWidth)
          : previewShare),
    geometry.paneMin,
    previewMax,
  );
  const showHandle = previewShown && !stacked && state.kind === 'live';

  function togglePreview() {
    if (settingsActive || activeModal()) return;
    if (previewShown && preview?.contains(document.activeElement))
      focusContent();
    setPreviewShown(!previewShown);
  }

  useLayoutEffect(() => {
    const listAvailable = () =>
      shellAvailable &&
      movement.current !== null &&
      list.current === document.activeElement;
    const comingLater = (label: string, available: () => boolean) => ({
      available: () => shellAvailable && available(),
      run: () =>
        setLater({
          id: ++laterId.current,
          message: `${label} is coming later.`,
        }),
    });
    const planned = {
      askAboutThis: comingLater(
        'Asking about a conversation',
        () =>
          !!triage ||
          list.current === document.activeElement ||
          !!preview?.contains(document.activeElement),
      ),
      chat: comingLater('Chat', () => true),
      searchOrAsk: comingLater('Search', () => true),
    };
    commands.current = triage
      ? {
          ...planned,
          ...Object.fromEntries(
            (
              [
                'nextItem',
                'previousItem',
                'done',
                'mute',
                'openInSource',
                'undo',
              ] as const
            ).map((id) => [
              id,
              {
                available: () =>
                  shellAvailable && !!triageCommands.current[id]?.available(),
                run: () => triageCommands.current[id]?.run(),
                repeats:
                  id === 'nextItem' || id === 'previousItem' ? true : undefined,
              },
            ]),
          ),
          triage: {
            available: () => shellAvailable && !triageDone,
            run: exitTriage,
          },
        }
      : {
          ...planned,
          triage: {
            available: () => shellAvailable && !!preset,
            run: toggleTriage,
          },
          nextItem: {
            available: listAvailable,
            run: () => movement.current?.(1),
            repeats: true,
          },
          previousItem: {
            available: listAvailable,
            run: () => movement.current?.(-1),
            repeats: true,
          },
          ...Object.fromEntries(
            (['done', 'mute', 'openInSource', 'undo'] as const).map((id) => [
              id,
              {
                available: () =>
                  shellAvailable &&
                  (id === 'undo' ||
                    list.current === document.activeElement ||
                    preview?.contains(document.activeElement)) &&
                  !!itemCommands.current[id]?.available(),
                run: () => itemCommands.current[id]?.run(),
              },
            ]),
          ),
          viewSettings: {
            available: () => shellAvailable && !!preset,
            run: () => setViewMenu(true),
          },
          toggleViews: { available: () => shellAvailable, run: views.toggle },
          togglePreview: {
            available: () => shellAvailable,
            run: togglePreview,
          },
        };
    return () => {
      commands.current = {};
    };
  });

  useLayoutEffect(() => {
    const returnFocus = warningHadFocus.current;
    warningHadFocus.current = false;
    if (!showWarning) setWarningMode('closed');
    if (
      returnFocus &&
      !settingsActive &&
      !activeModal() &&
      document.activeElement === document.body &&
      !focusAvailable(warningButton.current) &&
      !focusAvailable(settingsButton.current)
    )
      focusAvailable(heading.current);
  }, [
    showWarning,
    showBanner,
    warningOpen,
    settingsActive,
    heading,
    settingsButton,
    warningButton,
  ]);

  useLayoutEffect(() => {
    if (showHandle) return;
    const returnFocus = previewHandleHadFocus.current;
    previewHandleHadFocus.current = false;
    if (
      returnFocus &&
      !settingsActive &&
      !activeModal() &&
      document.activeElement === document.body
    )
      focusContent();
  }, [showHandle, settingsActive]);

  useLayoutEffect(() => {
    if (state.kind === 'error') return;
    const button = focusedRetry.current;
    focusedRetry.current = null;
    if (
      button &&
      !settingsActive &&
      !activeModal() &&
      (document.activeElement === button ||
        document.activeElement === document.body)
    )
      focusAvailable(heading.current);
  }, [state.kind, settingsActive, heading]);

  return (
    <ShellFrame
      width={width}
      inPlace={inPlace}
      columnWidth={views.columnWidth}
      reducedMotion={reduced}
    >
      <OverlayScope target={portal}>
        <ShellToolbar
          nativeDrag
          controls={
            triage ? null : (
              <>
                <IconButton
                  label={shellActions.views.label}
                  icon={shellActions.views.icon}
                  {...(shellAvailable && controlHint(shortcuts, 'toggleViews'))}
                  ref={views.button}
                  variant="ghost"
                  aria-controls={views.mode ? views.id : undefined}
                  pressed={views.explicit}
                  onPressedChange={views.toggle}
                />
                <IconButton
                  label="Chat is coming later"
                  icon={shellIcons.chat}
                  variant="ghost"
                  disabled
                />
              </>
            )
          }
          title={
            <>
              <h1 ref={heading} tabIndex={-1}>
                {triage
                  ? 'Triage'
                  : preset
                    ? browse
                      ? 'Conversations'
                      : preset.definition.name
                    : view.status === 'live' && view.viewId === 'scratch'
                      ? 'Scratch view'
                      : 'Accomplice'}
              </h1>
              {triage && <TriageViewTag>{triage.name}</TriageViewTag>}
              {switcher && (
                <ViewSwitcher
                  chips={browse}
                  views={directory.map(({ definition, counts }) => ({
                    id: definition.id,
                    name: definition.name,
                    unread: counts.unread,
                  }))}
                  current={viewToken ?? viewIdentity}
                  onSelect={browse ? navigateView : openView}
                />
              )}
              {!triage && !browse && preset && !stacked && (
                <ShellCount
                  unread={preset.counts.unread}
                  total={preset.counts.total}
                />
              )}
              {!preset &&
                !stacked &&
                view.status === 'live' &&
                view.viewId === 'scratch' &&
                view.projection.count !== null && (
                  <ShellCount total={view.projection.count} />
                )}
            </>
          }
          search={triage ? null : <SearchPlaceholder />}
          actions={
            <>
              {serviceDown && (
                <ShellIndicator tone="danger" label="Service down">
                  <Icon icon={shellIcons.serviceDown} />
                </ShellIndicator>
              )}
              {showWarning && (
                <ShellIndicator tone="warn">
                  <HoverPopover
                    title="Needs attention"
                    mode={warningMode}
                    onModeChange={setWarningMode}
                    contentRef={attachWarningPanel}
                    onCloseAutoFocus={(event) => {
                      if (!warningButton.current?.isConnected || activeModal())
                        event.preventDefault();
                    }}
                    trigger={
                      <IconButton
                        {...shellActions.problems}
                        ref={attachWarning}
                        variant="ghost"
                      />
                    }
                  >
                    <ProblemList problems={problems} openPage={openPage} />
                  </HoverPopover>
                </ShellIndicator>
              )}
              <ReleaseUpdate
                controller={updates}
                visible={!settingsActive && !triage && connection.healthy}
              />
              {(preset || triage) && !(triage && triageDone) && (
                <IconButton
                  label={
                    triage ? 'Exit triage' : shortcutAction('triage').label
                  }
                  icon={triage ? viewIcons.exitTriage : viewIcons.triage}
                  variant="ghost"
                  {...controlHint(shortcuts, 'triage')}
                  pressed={!!triage}
                  onPressedChange={toggleTriage}
                />
              )}
              {!settingsActive &&
                !triage &&
                (viewMenu && preset && shellAvailable ? (
                  <ViewSettings
                    key={preset.definition.id}
                    preset={preset}
                    save={patch}
                    retry={
                      saveFailure && saveFailure.id === viewToken
                        ? () => patch(saveFailure.patch)
                        : undefined
                    }
                    saving={savingSettings === viewToken}
                    open={viewMenu}
                    setOpen={setViewMenu}
                    trigger={moreTrigger}
                    boundary={previewShown && preview ? listPane : null}
                    returnFocus={() => {
                      if (activeModal()) return;
                      // With a conversation selected, its shortcuts should
                      // work at once, however the panel was opened.
                      if (
                        list.current?.hasAttribute('aria-activedescendant') &&
                        focusAvailable(list.current)
                      )
                        return;
                      if (!focusAvailable(settingsButton.current))
                        focusContent();
                    }}
                  />
                ) : (
                  <Menu
                    label="More"
                    trigger={moreTrigger}
                    onCloseAutoFocus={(event) => {
                      // Wait for the dropdown to release focus before opening another overlay.
                      const next = afterMenu.current;
                      afterMenu.current = null;
                      if (!next) return;
                      event.preventDefault();
                      if (next === 'settings') openSettings();
                      else setViewMenu(true);
                    }}
                    items={[
                      {
                        kind: 'action',
                        id: 'togglePreview',
                        label: previewShown ? 'Hide preview' : 'Show preview',
                        icon: shellIcons.preview,
                        ...controlHint(shortcuts, 'togglePreview'),
                        onSelect: togglePreview,
                      },
                      {
                        kind: 'action',
                        id: 'viewSettings',
                        label: 'View settings',
                        icon: shellIcons.viewSettings,
                        ...controlHint(shortcuts, 'viewSettings'),
                        disabled: !preset,
                        onSelect: () => {
                          afterMenu.current = 'viewSettings';
                        },
                      },
                      { kind: 'separator', id: 'settings-divider' },
                      {
                        kind: 'action',
                        id: 'settings',
                        ...shellActions.appSettings,
                        ...controlHint(shortcuts, 'settings'),
                        onSelect: () => {
                          afterMenu.current = 'settings';
                        },
                      },
                    ]}
                  />
                ))}
            </>
          }
        />
        {!triage && views.column}
        <ShellContent>
          {showBanner && (
            <Banner
              ref={attachBanner}
              tone="warn"
              action={
                <Button
                  onClick={() =>
                    banner.page
                      ? openPage(banner.page)
                      : setWarningMode('pinned')
                  }
                >
                  {banner.page ? pageLabel[banner.page] : 'See problems'}
                </Button>
              }
              onDismiss={() => dismiss(banner.keys)}
            >
              {banner.text}
            </Banner>
          )}
          {triage && connection.session && (
            <TriageMode
              entry={triage}
              notice={notice}
              session={connection.session}
              view={view}
              access={access}
              shortcuts={shortcuts}
              motion={motion}
              commands={triageCommands}
              exit={exitTriage}
              openSource={openSource}
              openMarkdownLink={openMarkdownLink}
              timeline={timeline}
              readPreviewAccess={readPreviewAccess}
              attention={attention}
              onCompletion={setTriageDone}
            />
          )}
          {!triage && (
            <ShellStatus loading={state.kind === 'loading'}>
              {'message' in state
                ? state.message
                : 'pending' in state
                  ? null
                  : state.title}
            </ShellStatus>
          )}
          {!triage && (view.status !== 'live' || state.kind !== 'empty') && (
            <ContentFallback
              state={state}
              stacked={stacked}
              previewWidth={previewWidth}
              previewHidden={!previewShown}
              {...(openBackground &&
                connection.background &&
                connection.background !== 'development' && { openBackground })}
              {...(openLoginItems && { openLoginItems })}
              {...(resumeUpdate && { resumeUpdate })}
              {...(showInApplications && { showInApplications })}
              retry={(event) => {
                if (document.activeElement === event.currentTarget)
                  focusedRetry.current = event.currentTarget;
                retry();
              }}
            />
          )}
          {!triage &&
            saveFailure &&
            saveFailure.id === viewToken &&
            !viewMenu && (
              <ActionFailure
                action="save view settings"
                retry={() => patch(saveFailure.patch)}
              />
            )}
          <ScratchList
            key={`${connection.session?.id}:${viewIdentity ?? ''}`}
            session={connection.session}
            previewShown={previewShown}
            previewPort={previewPort}
            openSource={openSource}
            openMarkdownLink={openMarkdownLink}
            timeline={timeline}
            readPreviewAccess={readPreviewAccess}
            actionCommands={itemCommands}
            attention={attention}
            view={view}
            list={list}
            movement={movement}
            shortcuts={shortcuts}
            selectFirstVersion={selectFirstVersion}
            suspended={settingsActive || !!triage}
            notice={triage ? undefined : notice}
            retainPreview={settingsActive && !triage}
            motion={motion}
            motionPreferenceKey={motionPreferenceKey}
            motionLayout={`${contentWidth}:${!previewShown ? 'list-only' : stacked ? 'stacked' : previewWidth}`}
            onEmptyFocus={() => {
              if (!settingsActive && !activeModal())
                focusAvailable(heading.current);
            }}
            renderPanes={(listbox, title, itemPreview) =>
              triage ? null : (
                <PaneFrame
                  stacked={stacked}
                  previewWidth={previewWidth}
                  previewHidden={!previewShown}
                  listRef={setListPane}
                  list={listbox}
                  empty={
                    state.kind === 'empty' &&
                    title === undefined &&
                    !(
                      view.status === 'live' && view.projection.groups?.length
                    ) ? (
                      <ContentFallback
                        state={state}
                        stacked={stacked}
                        previewWidth={previewWidth}
                        previewHidden={!previewShown}
                        retry={retry}
                        showAll={showAll}
                      />
                    ) : undefined
                  }
                  preview={
                    state.kind === 'empty' && title === undefined ? null : (
                      <PreviewPane
                        id={previewId}
                        ref={attachPreview}
                        tabIndex={0}
                        aria-label="Preview"
                      >
                        {itemPreview ??
                          (title === undefined ? (
                            <p>Select an item to preview</p>
                          ) : (
                            <h2>{title}</h2>
                          ))}
                      </PreviewPane>
                    )
                  }
                  handle={
                    showHandle ? (
                      <Splitter
                        ref={attachHandle}
                        label="Resize preview"
                        controls={previewId}
                        edge="start"
                        mode={`side-by-side:${contentWidth}`}
                        min={geometry.paneMin}
                        max={previewMax}
                        value={previewWidth}
                        onResize={(value) =>
                          viewToken
                            ? setDraft({ id: viewToken, share: value / usable })
                            : onPreviewShare(value / usable)
                        }
                        onResizeEnd={(value) => {
                          setDraft(undefined);
                          if (viewToken)
                            patch({ previewWidth: value / usable });
                        }}
                        onCancel={() => setDraft(undefined)}
                        onReset={() => {
                          setDraft(undefined);
                          if (viewToken)
                            patch({ previewWidth: defaultPreviewWidth });
                          else onPreviewShare(geometry.previewShare);
                        }}
                      />
                    ) : undefined
                  }
                />
              )
            }
          />
        </ShellContent>
        <div ref={setPortal} />
      </OverlayScope>
    </ShellFrame>
  );
}
