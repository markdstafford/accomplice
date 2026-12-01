import { useId, useRef, useState } from 'react';
import {
  Button,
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
  shellIcons,
  Skeleton,
  Splitter,
  StatePane,
  ViewsColumn,
  ViewsRegion,
} from '../index.ts';

const titles = ['Night garden', 'Paper lanterns'];
type Mode =
  'in-place' | 'overlay' | 'peek' | 'stacked' | 'empty' | 'error' | 'loading';

export function ShellSpecimen({
  mode,
  scheme,
}: {
  mode: Mode;
  scheme: 'light' | 'dark';
}) {
  const label = (name: string) => `${name}, ${scheme} ${mode}`;
  const [open, setOpen] = useState(
    mode === 'in-place' || mode === 'overlay' || mode === 'peek',
  );
  const [selection, select] = useState(mode === 'in-place' ? 0 : -1);
  const [columnWidth, setColumnWidth] = useState(210);
  const [previewWidth, setPreviewWidth] = useState(138);
  const [attempts, setAttempts] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const navId = useId();
  const previewId = useId();
  const layout = mode === 'in-place' || mode === 'peek' ? mode : 'overlay';
  const inPlace = open && layout === 'in-place';
  const stacked = mode === 'stacked';
  const live = mode !== 'empty' && mode !== 'error' && mode !== 'loading';
  const loading = mode === 'loading';
  function focusList() {
    list.current?.focus({ preventScroll: true });
    if (!inPlace) setOpen(false);
  }
  return (
    <div className="ui-lab-shell-specimen">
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
          search={<SearchPlaceholder showHint={!stacked} />}
          actions={
            mode === 'error' ? (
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
                  <Button onClick={() => setOpen(false)}>Review sample</Button>
                </Popover>
              </ShellIndicator>
            ) : (
              <IconButton
                label="Sample app settings"
                icon={shellIcons.appSettings}
                variant="ghost"
                disabled
              />
            )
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
                  max={260}
                  value={columnWidth}
                  onResize={setColumnWidth}
                  onReset={() => setColumnWidth(210)}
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
              previewWidth={previewWidth}
              handle={
                live && !stacked ? (
                  <Splitter
                    label="Resize sample preview"
                    controls={previewId}
                    mode={mode}
                    min={96}
                    max={164}
                    value={previewWidth}
                    onResize={setPreviewWidth}
                    onReset={() => setPreviewWidth(138)}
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
