import { useId, useRef, useState } from 'react';
import {
  ActionFailure,
  Badge,
  Button,
  ConversationHeader,
  Menu,
  PreviewHeader,
  PreviewMessage,
  restoreFocusWithoutTooltip,
  ViewSwitcher,
  ViewSettingsPanel,
  ViewSettingLink,
  ViewSettingRow,
  viewIcons,
  CenterPane,
  EdgeZone,
  Icon,
  IconButton,
  ListOption,
  NavItem,
  PaneFrame,
  Popover,
  PreviewPane,
  RowList,
  SearchPlaceholder,
  SectionLabel,
  ShellContent,
  ShellCount,
  ShellFrame,
  ShellIndicator,
  ShellStatus,
  ShellToolbar,
  FeedbackSlot,
  FeedbackSurface,
  shellGeometry,
  shellIcons,
  Skeleton,
  Splitter,
  StatePane,
  SelectValue,
  Select,
  Tag,
  TextField,
  ToastStack,
  UndoMarker,
  useShellWidth,
  ViewsColumn,
  ViewsRegion,
} from '../index.ts';

const titles = ['Night garden', 'Paper lanterns'];
const crowdedTitle =
  'Review the rollout checklist before the next deployment window';
const crowdedSummary = 'Waiting for the release owner to sign off.';
type Mode =
  'in-place' | 'overlay' | 'peek' | 'stacked' | 'empty' | 'error' | 'loading';

export function ShellSpecimen({
  mode,
  scheme,
  reference = false,
}: {
  mode: Mode;
  scheme: 'light' | 'dark';
  reference?: boolean;
}) {
  const windowWidth = useShellWidth();
  const width = reference ? Math.min(windowWidth, 1280) : windowWidth;
  const label = (name: string) =>
    `${name}, ${scheme} ${reference ? 'reference' : mode}`;
  const initialColumn = reference ? shellGeometry.column.initial : 210;
  const [explicitWide, setWideOpen] = useState<boolean>();
  const [explicitOverlay, setOverlayOpen] = useState(false);
  const [previewShown, setPreviewShown] = useState(true);
  const [selection, select] = useState(mode === 'in-place' ? 0 : -1);
  const [columnWidth, setColumnWidth] = useState<number>(initialColumn);
  const folded = reference && width <= shellGeometry.overlayAt;
  const layout =
    !folded && (mode === 'in-place' || mode === 'peek') ? mode : 'overlay';
  const open = folded
    ? explicitOverlay
    : (explicitWide ??
      (mode === 'in-place' || mode === 'overlay' || mode === 'peek'));
  const setOpen = folded ? setOverlayOpen : setWideOpen;
  const inPlace = open && layout === 'in-place';
  const previewUsable =
    width -
    (inPlace ? columnWidth : 0) -
    shellGeometry.paneGap -
    shellGeometry.previewMargin;
  const defaultPreview = reference
    ? previewUsable * shellGeometry.previewShare
    : 138;
  const [previewWidth, setPreviewWidth] = useState<number>();
  const previewMin = reference ? shellGeometry.paneMin : 96;
  const previewMax = reference
    ? Math.max(previewMin, previewUsable - previewMin)
    : 164;
  const effectivePreview = Math.min(
    Math.max(previewMin, previewWidth ?? defaultPreview),
    previewMax,
  );
  const [attempts, setAttempts] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [listPane, setListPane] = useState<HTMLDivElement | null>(null);
  const [settings, setSettings] = useState(false);
  const [properties, setProperties] = useState(false);
  const [draft, setDraft] = useState('');
  const afterMenu = useRef(false);
  const more = useRef<HTMLButtonElement>(null);
  const moreTrigger = (
    <IconButton
      ref={more}
      label="Sample more"
      icon={viewIcons.more}
      variant="ghost"
    />
  );
  const sampleTitles = reference
    ? [titles[0]!, crowdedTitle, titles[1]!]
    : titles;
  const navId = useId();
  const previewId = useId();
  const stacked =
    mode === 'stacked' || (reference && width <= shellGeometry.stackAt);
  const live = mode !== 'empty' && mode !== 'error' && mode !== 'loading';
  const loading = mode === 'loading';
  function focusList() {
    list.current?.focus({ preventScroll: true });
    if (!inPlace) setOpen(false);
  }
  return (
    <div
      className="ui-lab-shell-specimen"
      data-specimen={reference ? 'shell-reference' : undefined}
    >
      <ShellFrame columnWidth={columnWidth} inPlace={inPlace} width={width}>
        <ShellToolbar
          controls={
            <>
              <IconButton
                label="Sample views"
                icon={shellIcons.views}
                variant="ghost"
                pressed={open && layout !== 'peek'}
                onPressedChange={() => setOpen(!open)}
              />
              <IconButton
                label="Sample chat"
                icon={shellIcons.chat}
                variant="ghost"
                disabled
              />
            </>
          }
          title={
            <>
              <h3>Garden view</h3>
              {live && !stacked && <ShellCount total={sampleTitles.length} />}
            </>
          }
          search={<SearchPlaceholder />}
          actions={
            <>
              {mode === 'error' ? (
                <ShellIndicator tone="danger" label="Sample service down">
                  <Icon icon={shellIcons.serviceDown} />
                </ShellIndicator>
              ) : mode === 'overlay' ? (
                <ShellIndicator tone="warn">
                  <Popover
                    title="Demo source warning"
                    description="Sample updates are behind."
                    trigger={
                      <IconButton
                        label="Sample source warning"
                        icon={shellIcons.sourceWarning}
                        variant="ghost"
                      />
                    }
                  >
                    <Button onClick={() => setOpen(false)}>
                      Review sample
                    </Button>
                  </Popover>
                </ShellIndicator>
              ) : null}
              <IconButton
                label="Sample triage"
                icon={viewIcons.triage}
                variant="ghost"
                disabled
              />
              {settings ? (
                <Popover
                  width="view-settings"
                  title={properties ? 'Properties' : 'View settings'}
                  trigger={moreTrigger}
                  boundary={previewShown ? listPane : null}
                  open
                  onOpenChange={(next) => {
                    setSettings(next);
                    if (!next) {
                      setProperties(false);
                      setDraft('');
                    }
                  }}
                  onCloseAutoFocus={(event) => {
                    if (
                      document.activeElement === document.body &&
                      more.current
                    ) {
                      event.preventDefault();
                      restoreFocusWithoutTooltip(more.current);
                    }
                  }}
                >
                  <ViewSettingsPanel>
                    {properties ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => setProperties(false)}
                        >
                          Back
                        </Button>
                        <TextField
                          label="Search properties"
                          value={draft}
                          onChange={(event) =>
                            setDraft(event.currentTarget.value)
                          }
                        />
                        <Select
                          label="Sample property"
                          options={[
                            { label: 'Title', value: 'title' },
                            { label: 'State', value: 'state' },
                          ]}
                          defaultValue="title"
                        />
                      </>
                    ) : (
                      <ViewSettingLink
                        kind="properties"
                        label="Properties"
                        onClick={() => setProperties(true)}
                      >
                        Title, State
                      </ViewSettingLink>
                    )}
                  </ViewSettingsPanel>
                </Popover>
              ) : (
                <Menu
                  label="Sample more"
                  trigger={moreTrigger}
                  onCloseAutoFocus={(event) => {
                    if (!afterMenu.current) return;
                    afterMenu.current = false;
                    event.preventDefault();
                    setSettings(true);
                  }}
                  items={[
                    {
                      kind: 'action',
                      id: 'preview',
                      label: previewShown ? 'Hide preview' : 'Show preview',
                      icon: shellIcons.preview,
                      onSelect: () => setPreviewShown(!previewShown),
                    },
                    {
                      kind: 'action',
                      id: 'view',
                      label: 'View settings',
                      icon: shellIcons.viewSettings,
                      disabled: !reference,
                      onSelect: () => {
                        afterMenu.current = true;
                      },
                    },
                    {
                      kind: 'action',
                      id: 'settings',
                      label: 'App settings',
                      icon: shellIcons.appSettings,
                      disabled: true,
                      onSelect: () => undefined,
                    },
                  ]}
                />
              )}
            </>
          }
        />
        <ViewsRegion
          onPointerEnter={() => {
            if (mode === 'peek') setOpen(true);
          }}
        >
          {(!open || layout === 'peek') && <EdgeZone />}
          {open && (
            <ViewsColumn
              mode={layout}
              id={navId}
              aria-label={label('Sample views')}
              handle={
                <Splitter
                  label="Resize sample views"
                  controls={navId}
                  mode={layout}
                  min={200}
                  max={reference ? shellGeometry.column.max : 260}
                  value={columnWidth}
                  onResize={setColumnWidth}
                  onReset={() => setColumnWidth(initialColumn)}
                />
              }
            >
              <NavItem disabled icon={<Icon icon={shellIcons.todo} />}>
                Sample to do
              </NavItem>
              <SectionLabel>Pinned</SectionLabel>
              <NavItem
                onActivate={focusList}
                icon={<Icon icon={shellIcons.browse} />}
              >
                Browse samples
              </NavItem>
            </ViewsColumn>
          )}
        </ViewsRegion>
        <ShellContent as="div">
          {loading && <ShellStatus loading>Loading sample items…</ShellStatus>}
          {live || loading ? (
            <PaneFrame
              stacked={stacked}
              previewHidden={!previewShown}
              previewWidth={effectivePreview}
              listRef={reference ? setListPane : null}
              handle={
                live && !stacked ? (
                  <Splitter
                    label="Resize sample preview"
                    controls={previewId}
                    mode={mode}
                    min={previewMin}
                    max={previewMax}
                    value={effectivePreview}
                    onResize={setPreviewWidth}
                    onReset={() => setPreviewWidth(undefined)}
                    edge="start"
                  />
                ) : undefined
              }
              list={
                loading ? (
                  <>
                    <Skeleton kind="row" decorative />
                    <Skeleton kind="row" decorative />
                  </>
                ) : (
                  <RowList
                    ref={list}
                    tabIndex={0}
                    role="listbox"
                    aria-label="Sample items"
                    aria-activedescendant={
                      selection < 0 ? undefined : `${previewId}-${selection}`
                    }
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
                        return;
                      select(
                        Math.max(
                          0,
                          Math.min(
                            sampleTitles.length - 1,
                            selection + (event.key === 'ArrowUp' ? -1 : 1),
                          ),
                        ),
                      );
                      event.preventDefault();
                    }}
                  >
                    {sampleTitles.map((title, index) => (
                      <ListOption
                        id={`${previewId}-${index}`}
                        key={title}
                        title={title}
                        state={
                          index === 0
                            ? 'Picking lighting for the garden'
                            : reference && index === 1
                              ? crowdedSummary
                              : undefined
                        }
                        time={reference && index === 1 ? 'Dec 2' : undefined}
                        unread={reference && index === 1}
                        properties={
                          reference &&
                          index === 1 && (
                            <>
                              <Tag>Release engineering</Tag>
                              <Tag>Quarterly planning</Tag>
                              <Tag>Sign-off requested</Tag>
                            </>
                          )
                        }
                        selected={index === selection}
                        onClick={() => {
                          select(index);
                          focusList();
                        }}
                      />
                    ))}
                  </RowList>
                )
              }
              preview={
                <PreviewPane
                  id={previewId}
                  aria-label={label('Sample preview')}
                >
                  {loading ? (
                    <Skeleton kind="preview" decorative />
                  ) : selection < 0 ? (
                    <p>Select a sample to preview</p>
                  ) : reference ? (
                    <SamplePreviewHeader title={sampleTitles[selection]!} />
                  ) : (
                    <h4>{sampleTitles[selection]}</h4>
                  )}
                </PreviewPane>
              }
            />
          ) : (
            <CenterPane>
              <StatePane
                kind={mode}
                title={
                  mode === 'empty' ? 'No samples yet' : 'Could not load samples'
                }
                detail={
                  mode === 'empty'
                    ? 'New samples appear here.'
                    : 'No samples are shown.'
                }
                {...(mode === 'error'
                  ? {
                      action: {
                        label: 'Retry sample',
                        onClick: () => setAttempts(attempts + 1),
                      },
                    }
                  : {})}
              />
              {attempts > 0 && <p role="status">Sample retries: {attempts}</p>}
            </CenterPane>
          )}
        </ShellContent>
      </ShellFrame>
      {reference && (
        <Button onClick={() => setPreviewShown((shown) => !shown)}>
          Toggle sample preview pane
        </Button>
      )}
    </div>
  );
}

function SamplePreviewHeader({ title }: { title: string }) {
  const [choice, setChoice] = useState<string>();
  const items = (['done', 'mute', 'openInSource'] as const).map(
    (id, index) => ({
      kind: 'action' as const,
      id,
      label: ['Done', 'Mute', 'Open in source'][index]!,
      icon: viewIcons[id],
      hint: { kind: 'key', keys: [['E', 'M', 'V'][index]!] } as const,
      ...(id !== 'openInSource' && { checked: choice === id }),
      disabled: id === 'openInSource',
      onSelect: () => setChoice(choice === id ? undefined : id),
    }),
  );
  return (
    <PreviewHeader
      title={title}
      headingAs="h4"
      overflow={{
        focusOwner: title,
        items: [
          ...items,
          {
            kind: 'action',
            id: 'undo',
            label: 'Undo',
            disabled: !choice,
            onSelect: () => setChoice(undefined),
          },
        ],
      }}
      actions={items.map(({ id, checked, onSelect, ...props }) => (
        <IconButton
          key={id}
          variant="ghost"
          {...props}
          {...(checked === undefined
            ? { onClick: onSelect }
            : { pressed: checked, onPressedChange: onSelect })}
        />
      ))}
    />
  );
}

const sampleViews = [
  { id: 'todo', name: 'To do', unread: 1 },
  { id: 'catch-up', name: 'Catch up', unread: 2 },
  { id: 'all', name: 'All' },
];

export function LiveViewSpecimen({
  scheme,
  showToast,
}: {
  scheme: 'light' | 'dark';
  showToast: () => void;
}) {
  const [current, setCurrent] = useState('todo');
  const [marked, setMarked] = useState(true);
  const [failed, setFailed] = useState(true);
  const [choice, setChoice] = useState<'done' | 'mute'>();
  const [expanded, setExpanded] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  const slot = useId();
  const retainedSlot = useId();
  const failureSlot = useId();
  const shortcut = { kind: 'combination', keys: ['⌘', 'Z'] } as const;
  const toggle = (next: 'done' | 'mute') =>
    setChoice(choice === next ? undefined : next);
  return (
    <div>
      <ViewSwitcher
        label={`Conversation views, ${scheme} specimen`}
        views={sampleViews}
        current={current}
        onSelect={setCurrent}
      />
      <ViewSwitcher
        label={`Title with a view menu, ${scheme} specimen`}
        chips={false}
        views={sampleViews}
        current={current}
        onSelect={setCurrent}
      />
      <FeedbackSurface
        visibleSlots={[retainedSlot, slot, failureSlot]}
        feedback={[
          ...(choice
            ? [
                {
                  id: retainedSlot,
                  affectedSlots: [retainedSlot],
                  content: (
                    <UndoMarker
                      title="Night garden"
                      action={choice === 'mute' ? 'Muted' : 'Done'}
                      nextHint={shortcut}
                      onUndo={() => setChoice(undefined)}
                    />
                  ),
                },
              ]
            : []),
          ...(marked
            ? [
                {
                  id: slot,
                  affectedSlots: [slot],
                  content: (
                    <UndoMarker
                      action="Done"
                      title="Paper lanterns"
                      nextHint={shortcut}
                      onUndo={() => setMarked(false)}
                    />
                  ),
                },
              ]
            : []),
          ...(failed
            ? [
                {
                  id: failureSlot,
                  affectedSlots: [failureSlot],
                  content: (
                    <ActionFailure
                      action="mute"
                      retry={() => setFailed(false)}
                    />
                  ),
                },
              ]
            : []),
        ]}
      >
        <RowList
          role="listbox"
          aria-label={`Live view rows, ${scheme} specimen`}
        >
          <ListOption
            title="Night garden"
            placeLabel="Robin, Juno +2"
            unread
            state="Reviewing options"
            time="Dec 2"
            selected
            properties={
              <>
                <Badge tone="accent">input</Badge>
                <Tag>Garden</Tag>
                <SelectValue tone="accent">High</SelectValue>
              </>
            }
          />
          {choice && <FeedbackSlot id={retainedSlot} />}
          {marked && <FeedbackSlot id={slot} />}
          <ListOption title="Winter planting" time="Dec 1" selected={false} />
          <ListOption
            title="Review the delivery schedule and send the updated checklist before Friday"
            placeLabel="Juno Marsh"
            time="Nov 30"
            selected={false}
          />
          {failed && <FeedbackSlot id={failureSlot} />}
        </RowList>
      </FeedbackSurface>
      <Button onClick={showToast}>Show live-view toast</Button>
      <Button
        onClick={() =>
          setNotices(['Done: Spring bulbs', 'Muted: Watering plans'])
        }
      >
        Show stacked notices
      </Button>
      <ToastStack
        notices={notices.map((message) => ({
          id: message,
          message,
          onDismiss: () =>
            setNotices((items) => items.filter((item) => item !== message)),
        }))}
      />
      <ConversationHeader
        title="Night garden"
        headingAs="h4"
        above={[
          {
            key: 'topAsk',
            value: 'Choose a light for the garden path',
            generated: true,
            ask: true,
          },
          { key: 'state', label: 'State', value: 'Reviewing options' },
        ]}
        details={[
          {
            key: 'participants',
            label: 'Participants',
            value: 'Robin, Juno +2',
          },
          {
            key: 'summary',
            label: 'Summary',
            value: 'Review the path lights before Friday.',
          },
        ]}
        expanded={expanded}
        onExpandedChange={setExpanded}
        actions={
          <>
            <IconButton
              variant="ghost"
              icon={viewIcons.done}
              label="Done"
              pressed={choice === 'done'}
              onPressedChange={() => toggle('done')}
            />
            <IconButton
              variant="ghost"
              icon={viewIcons.mute}
              label="Mute"
              pressed={choice === 'mute'}
              onPressedChange={() => toggle('mute')}
            />
            <Menu
              label="Choice actions"
              trigger={
                <IconButton
                  variant="ghost"
                  icon={viewIcons.more}
                  label="Choice actions"
                />
              }
              items={[
                {
                  kind: 'action',
                  id: 'done',
                  label: 'Done',
                  checked: choice === 'done',
                  onSelect: () => toggle('done'),
                },
                {
                  kind: 'action',
                  id: 'mute',
                  label: 'Mute',
                  checked: choice === 'mute',
                  onSelect: () => toggle('mute'),
                },
              ]}
            />
            <IconButton
              variant="ghost"
              icon={viewIcons.openInSource}
              label="Open in source"
            />
          </>
        }
      >
        <PreviewMessage author="Sam" at={Date.UTC(2026, 10, 30, 17)}>
          The lanterns are ready.
        </PreviewMessage>
        <PreviewMessage author={null} at={Date.UTC(2026, 10, 30, 18)}>
          Which path should we light first?
        </PreviewMessage>
      </ConversationHeader>
      <Popover
        width="view-settings"
        title="View settings"
        trigger={<Button>Sample view settings</Button>}
      >
        <ViewSettingsPanel>
          <ViewSettingRow label="Name">{current}</ViewSettingRow>
          <ViewSettingLink
            kind="properties"
            label="Properties"
            onClick={() => undefined}
          >
            Title, State
          </ViewSettingLink>
          <ViewSettingRow label="Shown when open">
            Top ask, State
          </ViewSettingRow>
          <ViewSettingRow label="Details" divider>
            <Button variant="ghost" aria-label="Move Details up">
              ↑
            </Button>
          </ViewSettingRow>
          <ViewSettingLink
            kind="filter"
            label="Filter"
            onClick={() => undefined}
          >
            Set by attention
          </ViewSettingLink>
          <ViewSettingRow label="Built in">
            <Button disabled>Delete view</Button>
          </ViewSettingRow>
        </ViewSettingsPanel>
      </Popover>
    </div>
  );
}
