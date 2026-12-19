import { useId, useRef, useState } from 'react';
import {
  ActionFailure,
  Badge,
  Button,
  Chip,
  KeyCap,
  Menu,
  PreviewHeader,
  PreviewMessage,
  PreviewProperties,
  ViewChips,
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
  Tag,
  ToastStack,
  UndoMarker,
  ViewsColumn,
  ViewsRegion,
} from '../index.ts';

const titles = ['Night garden', 'Paper lanterns'];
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
  const label = (name: string) =>
    `${name}, ${scheme} ${reference ? 'reference' : mode}`;
  const initialColumn = reference ? shellGeometry.column.initial : 210;
  const [open, setOpen] = useState(
    mode === 'in-place' || mode === 'overlay' || mode === 'peek',
  );
  const [previewShown, setPreviewShown] = useState(true);
  const [selection, select] = useState(mode === 'in-place' ? 0 : -1);
  const [columnWidth, setColumnWidth] = useState<number>(initialColumn);
  const layout = mode === 'in-place' || mode === 'peek' ? mode : 'overlay';
  const inPlace = open && layout === 'in-place';
  const previewUsable =
    1280 -
    (inPlace ? columnWidth : 0) -
    shellGeometry.paneGap -
    shellGeometry.previewMargin;
  const defaultPreview = reference
    ? previewUsable * shellGeometry.previewShare
    : 138;
  const [previewWidth, setPreviewWidth] = useState<number>();
  const previewMin = reference ? shellGeometry.paneMin : 96;
  const previewMax = reference ? previewUsable - previewMin : 164;
  const effectivePreview = Math.min(previewWidth ?? defaultPreview, previewMax);
  const [attempts, setAttempts] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const navId = useId();
  const previewId = useId();
  const stacked = mode === 'stacked';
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
      <ShellFrame columnWidth={columnWidth} inPlace={inPlace}>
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
              {live && !stacked && <ShellCount total={titles.length} />}
            </>
          }
          search={
            <SearchPlaceholder
              {...(!stacked && {
                hint: { kind: 'combination', keys: ['⌘', 'K'] },
              })}
            />
          }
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
              <Menu
                label="Sample more"
                trigger={
                  <IconButton
                    label="Sample more"
                    icon={viewIcons.more}
                    variant="ghost"
                  />
                }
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
                    disabled: true,
                    onSelect: () => undefined,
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
                      select(event.key === 'ArrowUp' ? 0 : 1);
                      event.preventDefault();
                    }}
                  >
                    {titles.map((title, index) => (
                      <ListOption
                        id={`${previewId}-${index}`}
                        key={title}
                        title={title}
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
                  ) : (
                    <h4>{titles[selection]}</h4>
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
    </div>
  );
}

export function LiveViewSpecimen({
  scheme,
  showToast,
}: {
  scheme: 'light' | 'dark';
  showToast: () => void;
}) {
  const [current, setCurrent] = useState('To do');
  const [marked, setMarked] = useState(true);
  const [failed, setFailed] = useState(true);
  const [choice, setChoice] = useState<'done' | 'mute'>();
  const [notices, setNotices] = useState<string[]>([]);
  const slot = useId();
  const retainedSlot = useId();
  const failureSlot = useId();
  const shortcut = { kind: 'combination', keys: ['⌘', 'Z'] } as const;
  const toggle = (next: 'done' | 'mute') =>
    setChoice(choice === next ? undefined : next);
  return (
    <div>
      <ViewChips label={`Conversation views, ${scheme} specimen`}>
        {['To do', 'Catch up', 'All'].map((name, index) => (
          <Chip
            key={name}
            active={current === name}
            onActivate={() => setCurrent(name)}
          >
            {name}
            {index < 2 && <KeyCap>{String(index + 1)}</KeyCap>}
          </Chip>
        ))}
      </ViewChips>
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
      <PreviewHeader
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
        Night garden
      </PreviewHeader>
      <PreviewProperties
        pins={[
          { label: 'Top ask', value: 'Choose a light for the garden path' },
          { label: 'State', value: 'Reviewing options' },
        ]}
      />
      <PreviewMessage author="Sam" at={Date.UTC(2026, 10, 30, 17)}>
        The lanterns are ready.
      </PreviewMessage>
      <PreviewMessage author={null} at={Date.UTC(2026, 10, 30, 18)}>
        Which path should we light first?
      </PreviewMessage>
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
