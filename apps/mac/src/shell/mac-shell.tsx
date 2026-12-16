import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  ActionFailure,
  Button,
  Chip,
  KeyCap,
  Menu,
  ViewChips,
  clampWidth,
  Icon,
  IconButton,
  OverlayScope,
  PaneFrame,
  Popover,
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
  type RowMotionPlayback,
} from '@accomplice/ui';
import type { ConnectionState } from '../connection/controller.js';
import { ViewSettings } from '../live/view-settings.js';
import { ScratchList } from '../live/scratch-list.js';
import { TriageMode, type TriageEntry } from '../live/triage-mode.js';
import { captureQueue } from '../live/triage-session.js';
import { itemKey } from '../live/reducer.js';
import type { ViewPresentation } from '../live/use-live-view.js';
import {
  defaultPreviewWidth,
  shortcutAction,
  type ShortcutOverrides,
  type ViewPatch,
  type ViewDirectory,
  type ItemRef,
} from '@accomplice/contract';
import type { Commands } from '../keyboard/dispatch.js';
import { controlHint } from '../keyboard/hints.js';
import { shellActions } from './actions.js';
import { activeModal, focusAvailable, useRemovalFocus } from './focus.js';
import { ContentFallback, contentState } from './content-state.js';
import { useViewsColumn } from './views-column.js';

const geometry = shellGeometry;

export function MacShell({
  connection,
  view,
  heldDirectory,
  selectView,
  viewIdentity,
  openSource,
  motion,
  motionPreferenceKey,
  reduced,
  previewShare,
  onPreviewShare,
  warning,
  settingsActive,
  heading,
  list,
  settingsButton,
  warningButton,
  warningPanel,
  openSettings,
  openSources,
  openBackground,
  openLoginItems,
  retry,
  shortcuts,
  commands,
  access,
  triageActive,
}: {
  connection: ConnectionState;
  view: ViewPresentation;
  heldDirectory?: ViewDirectory['views'] | undefined;
  selectView?: (id: string) => void;
  viewIdentity?: string;
  openSource?: ((url: string) => Promise<void>) | undefined;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  reduced: boolean;
  previewShare: number;
  onPreviewShare: (share: number) => void;
  warning: string | undefined;
  settingsActive: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  list: RefObject<HTMLDivElement | null>;
  settingsButton: RefObject<HTMLButtonElement | null>;
  warningButton: RefObject<HTMLButtonElement | null>;
  warningPanel: RefObject<HTMLDivElement | null>;
  openSettings: () => void;
  openSources: () => void;
  openBackground?: () => void;
  openLoginItems?: () => void;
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
  const state = contentState(connection, view);
  const directory =
    view.status === 'live' ? view.projection.directory?.views : heldDirectory;
  const preset =
    view.status === 'live'
      ? directory?.find((p) => p.definition.id === view.viewId)
      : undefined;
  const viewToken = preset?.definition.id;
  const [triageEntry, setTriageEntry] = useState<TriageEntry>();
  const triage =
    triageEntry &&
    triageEntry.sessionId === connection.session?.id &&
    triageEntry.viewId === viewIdentity
      ? triageEntry
      : undefined;
  const [triageDone, setTriageDone] = useState(false);
  const pendingViewFocus = useRef<string | null>(null);
  const menuView = useRef<string | null>(null);
  const triageCommands = useRef<Commands>({});
  const [selectFirstVersion, resetSelection] = useState(0);
  const returningFromTriage = useRef(false);
  const [superseded, setSuperseded] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const activeSession = useRef(connection.session?.id);
  activeSession.current = connection.session?.id;
  triageActive.current = !!triage;
  useLayoutEffect(() => {
    setSuperseded(new Map());
  }, [connection.session?.id, viewIdentity]);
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
  function supersede(ref: ItemRef, submitted: number) {
    if (!triage || triage.sessionId !== activeSession.current) return;
    setSuperseded((prior) => {
      const key = itemKey(ref);
      return new Map(prior).set(key, Math.max(prior.get(key) ?? -1, submitted));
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
  const saving = useRef(new Map<string, { nextWidth?: ViewPatch }>());
  savedSession.current = connection.session;
  activeView.current = viewToken;
  useLayoutEffect(() => {
    setDraft(undefined);
    setViewMenu(false);
    setSaveFailure(undefined);
  }, [viewToken, connection.session?.id]);
  function patch(patch: ViewPatch) {
    const session = connection.session;
    if (!session || !viewToken) return;
    const key = session.id + ':' + viewToken;
    const inFlight = saving.current.get(key);
    if (inFlight) {
      if (patch.previewWidth !== undefined) inFlight.nextWidth = patch;
      return;
    }
    const queue: { nextWidth?: ViewPatch } = {};
    saving.current.set(key, queue);
    setSavingSettings(viewToken);
    const save = async () => {
      let intent: ViewPatch | undefined = patch;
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
        intent = queue.nextWidth;
        delete queue.nextWidth;
      }
      saving.current.delete(key);
      if (savedSession.current === session)
        setSavingSettings((id) => (id === viewToken ? undefined : id));
    };
    void save();
  }
  const itemCommands = useRef<Commands>({});
  const serviceDown =
    state.kind === 'notice' || (state.kind === 'error' && state.serviceDown);
  const showWarning = !triage && !settingsActive && !serviceDown && !!warning;
  const [warningOpen, setWarningOpen] = useState(false);
  const shellAvailable = !settingsActive && !(showWarning && warningOpen);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);

  const previewId = useId();
  const [previewShown, setPreviewShown] = useState(true);
  const preview = useRef<HTMLElement>(null);
  const movement = useRef<((delta: 1 | -1) => void) | null>(null);
  const warningHadFocus = useRef(false);
  const previewHandleHadFocus = useRef(false);
  const attachWarning = useRemovalFocus(warningHadFocus, warningButton);
  const attachWarningPanel = useRemovalFocus(warningHadFocus, warningPanel);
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
  const chipLimit =
    contentWidth > 900 ? (directory?.length ?? 0) : contentWidth > 680 ? 1 : 0;
  // Keep the current view visible when the remaining chips move into the menu.
  const visibleChips = directory?.slice(0, chipLimit) ?? [];
  if (
    chipLimit &&
    preset &&
    !visibleChips.some((entry) => entry.key === preset.key)
  )
    visibleChips.splice(0, 1, preset);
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
    if (previewShown && preview.current?.contains(document.activeElement))
      focusContent();
    setPreviewShown(!previewShown);
  }

  useLayoutEffect(() => {
    const listAvailable = () =>
      shellAvailable &&
      movement.current !== null &&
      list.current === document.activeElement;
    commands.current = triage
      ? {
          ...Object.fromEntries(
            (
              [
                'nextItem',
                'previousItem',
                'done',
                'mute',
                'openInSource',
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
                    preview.current?.contains(document.activeElement)) &&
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
    if (showWarning) return;
    setWarningOpen(false);
    if (
      returnFocus &&
      !settingsActive &&
      !activeModal() &&
      document.activeElement === document.body &&
      !focusAvailable(settingsButton.current)
    )
      focusAvailable(heading.current);
  }, [showWarning, warningOpen, settingsActive, heading, settingsButton]);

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
                  label="Chat"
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
              {!triage && browse && directory && (
                <ViewChips>
                  {visibleChips.map((entry) => (
                    <Chip
                      key={entry.key}
                      active={preset?.key === entry.key}
                      onActivate={() => navigateView(entry.definition.id)}
                    >
                      {entry.definition.name}
                      {entry.counts.unread > 0 && (
                        <KeyCap>{String(entry.counts.unread)}</KeyCap>
                      )}
                    </Chip>
                  ))}
                  {chipLimit < directory.length && (
                    <Menu
                      label="All views"
                      selectionMark="current"
                      trigger={
                        <Button variant="ghost">
                          {chipLimit
                            ? `${directory.length - chipLimit} more…`
                            : `${preset?.definition.name ?? 'Views'} ▾`}
                        </Button>
                      }
                      options={directory.map((entry) => ({
                        value: entry.definition.id,
                        label: entry.definition.name,
                      }))}
                      value={viewToken ?? ''}
                      onValueChange={(id) => {
                        menuView.current = id;
                      }}
                      onCloseAutoFocus={(event) => {
                        const id = menuView.current;
                        menuView.current = null;
                        if (!id) return;
                        event.preventDefault();
                        navigateView(id);
                      }}
                    />
                  )}
                </ViewChips>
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
                  <Popover
                    title="Slack source warning"
                    description={warning}
                    open={warningOpen}
                    onOpenChange={setWarningOpen}
                    contentRef={attachWarningPanel}
                    onCloseAutoFocus={(event) => {
                      if (!warningButton.current?.isConnected || activeModal())
                        event.preventDefault();
                    }}
                    trigger={
                      <IconButton
                        {...shellActions.warning}
                        ref={attachWarning}
                        variant="ghost"
                      />
                    }
                  >
                    <Button onClick={openSources}>
                      {shellActions.sources.label}
                    </Button>
                  </Popover>
                </ShellIndicator>
              )}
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
                    returnFocus={() => focusAvailable(settingsButton.current)}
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
          {triage && connection.session && (
            <TriageMode
              entry={triage}
              session={connection.session}
              view={view}
              access={access}
              shortcuts={shortcuts}
              motion={motion}
              commands={triageCommands}
              exit={exitTriage}
              openSource={openSource}
              supersede={supersede}
              onCompletion={setTriageDone}
            />
          )}
          {!triage && (
            <ShellStatus loading={state.kind === 'loading'}>
              {'message' in state ? state.message : state.title}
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
            openSource={openSource}
            actionCommands={itemCommands}
            refresh={retry}
            view={view}
            list={list}
            movement={movement}
            shortcuts={shortcuts}
            selectFirstVersion={selectFirstVersion}
            suspended={settingsActive || !!triage}
            superseded={superseded}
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
                      />
                    ) : undefined
                  }
                  preview={
                    state.kind === 'empty' && title === undefined ? null : (
                      <PreviewPane
                        id={previewId}
                        ref={preview}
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
