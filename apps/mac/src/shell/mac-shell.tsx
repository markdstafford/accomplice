import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  Button,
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
  useShellWidth,
  type RowMotionPlayback,
} from '@accomplice/ui';
import type { ConnectionState } from '../connection/controller.js';
import { ScratchList } from '../live/scratch-list.js';
import type { ViewPresentation } from '../live/use-live-view.js';
import { shellActions } from './actions.js';
import { activeModal, focusAvailable, useRemovalFocus } from './focus.js';
import { ContentFallback, contentState } from './content-state.js';
import { useViewsColumn } from './views-column.js';

const geometry = shellGeometry;

export function MacShell({
  connection,
  view,
  motion,
  motionPreferenceKey,
  reduced,
  previewShare,
  onPreviewShare,
  warning,
  settingsActive,
  heading,
  settingsButton,
  warningButton,
  warningPanel,
  openSettings,
  openSources,
  retry,
}: {
  connection: ConnectionState;
  view: ViewPresentation;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  reduced: boolean;
  previewShare: number;
  onPreviewShare: (share: number) => void;
  warning: string | undefined;
  settingsActive: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  settingsButton: RefObject<HTMLButtonElement | null>;
  warningButton: RefObject<HTMLButtonElement | null>;
  warningPanel: RefObject<HTMLDivElement | null>;
  openSettings: () => void;
  openSources: () => void;
  retry: () => void;
}) {
  const width = useShellWidth();
  const stacked = width <= geometry.stackAt;
  const state = contentState(connection, view);
  const serviceDown = state.kind === 'error' && state.serviceDown;
  const showWarning = !settingsActive && !serviceDown && !!warning;
  const [warningOpen, setWarningOpen] = useState(false);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const previewId = useId();
  const warningHadFocus = useRef(false);
  const previewHandleHadFocus = useRef(false);
  const attachWarning = useRemovalFocus(warningHadFocus, warningButton);
  const attachWarningPanel = useRemovalFocus(warningHadFocus, warningPanel);
  const attachHandle = useRemovalFocus<HTMLDivElement>(previewHandleHadFocus);
  const focusedRetry = useRef<HTMLButtonElement | null>(null);

  function focusContent() {
    if (!focusAvailable(list.current)) focusAvailable(heading.current);
  }

  const views = useViewsColumn({
    width,
    focusContent,
    modal: settingsActive,
    popoverOpen: showWarning && warningOpen,
  });
  const inPlace = views.mode === 'in-place';
  const contentWidth = width - (inPlace ? views.columnWidth : 0);
  const usable = contentWidth - geometry.paneGap - geometry.previewMargin;
  const previewMax = Math.max(geometry.paneMin, usable - geometry.paneMin);
  const previewWidth = clampWidth(
    usable * previewShare,
    geometry.paneMin,
    previewMax,
  );
  const showHandle = !stacked && state.kind === 'live';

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
            <>
              <IconButton
                label={shellActions.views.label}
                icon={shellActions.views.icon}
                shortcut={shellActions.views.shortcut}
                hint={shellActions.views.hint}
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
          }
          title={
            <>
              <h1 ref={heading} tabIndex={-1}>
                {view.status === 'live' ? 'Scratch view' : 'Accomplice'}
              </h1>
              {!stacked &&
                view.status === 'live' &&
                view.projection.count !== null && (
                  <ShellCount total={view.projection.count} />
                )}
            </>
          }
          search={<SearchPlaceholder showHint={!stacked} />}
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
              <IconButton
                label="View settings"
                icon={shellIcons.viewSettings}
                variant="ghost"
                disabled
              />
              {!settingsActive && (
                <IconButton
                  {...shellActions.appSettings}
                  ref={settingsButton}
                  variant="ghost"
                  onClick={openSettings}
                />
              )}
            </>
          }
        />
        {views.column}
        <ShellContent>
          <ShellStatus loading={state.kind === 'loading'}>
            {'message' in state ? state.message : state.title}
          </ShellStatus>
          {(view.status !== 'live' || state.kind !== 'empty') && (
            <ContentFallback
              state={state}
              stacked={stacked}
              previewWidth={previewWidth}
              retry={(event) => {
                if (document.activeElement === event.currentTarget)
                  focusedRetry.current = event.currentTarget;
                retry();
              }}
            />
          )}
          <ScratchList
            key={connection.session?.id}
            view={view}
            list={list}
            suspended={settingsActive}
            motion={motion}
            motionPreferenceKey={motionPreferenceKey}
            motionLayout={`${contentWidth}:${stacked ? 'stacked' : previewWidth}`}
            onEmptyFocus={() => {
              if (!settingsActive && !activeModal())
                focusAvailable(heading.current);
            }}
            renderPanes={(listbox, title) => (
              <PaneFrame
                stacked={stacked}
                previewWidth={previewWidth}
                list={listbox}
                empty={
                  state.kind === 'empty' ? (
                    <ContentFallback
                      state={state}
                      stacked={stacked}
                      previewWidth={previewWidth}
                      retry={retry}
                    />
                  ) : undefined
                }
                preview={
                  state.kind === 'empty' ? null : (
                    <PreviewPane
                      id={previewId}
                      tabIndex={0}
                      aria-label="Preview"
                    >
                      {title === undefined ? (
                        <p>Select an item to preview</p>
                      ) : (
                        <h2>{title}</h2>
                      )}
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
                      onResize={(value) => onPreviewShare(value / usable)}
                      onReset={() => onPreviewShare(geometry.previewShare)}
                    />
                  ) : undefined
                }
              />
            )}
          />
        </ShellContent>
        <div ref={setPortal} />
      </OverlayScope>
    </ShellFrame>
  );
}
