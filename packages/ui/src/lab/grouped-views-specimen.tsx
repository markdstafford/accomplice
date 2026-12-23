import { useState, type ReactNode } from 'react';
import {
  Button,
  IconButton,
  Icon,
  viewIcons,
  Keys,
  ListOption,
  OverlayScope,
  NavItem,
  PreviewProperties,
  RowGroup,
  RowList,
  SectionLabel,
  ToastStack,
  TriageActions,
  TriageCompletion,
  TriagePanel,
} from '../index.ts';

const entries = Array.from({ length: 15 }, (_, i) => ({
  key: 'example-' + i,
  title: 'Sample conversation ' + (i + 1),
  outcome: i < 3 ? ('done' as const) : i === 3 ? ('mute' as const) : undefined,
}));

/** Its own scope, so the notice uses this specimen's place and no other's. */
function NoticeSpecimen({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <OverlayScope target={target}>
      {children}
      <Button onClick={() => setOpen(true)}>Show notice in place</Button>
      {open && (
        <ToastStack
          notices={[
            {
              id: 'sample',
              message: 'Muted: Sample conversation 7',
              action: { label: 'Undo', run: () => setOpen(false) },
              onDismiss: () => setOpen(false),
            },
          ]}
        />
      )}
      <div ref={setTarget} />
    </OverlayScope>
  );
}

export function GroupedViewsSpecimen({ scheme }: { scheme: 'light' | 'dark' }) {
  return (
    <section
      aria-label={`Grouped views, pins and triage specimens (${scheme})`}
    >
      <h3>Grouped views, pins and triage</h3>
      <RowList role="listbox" aria-label="Conversations by topic">
        <RowGroup label="Launch" count={2}>
          <ListOption title="Approve launch checklist" selected />
          <ListOption title="Check release notes" selected={false} />
        </RowGroup>
        <RowGroup label="Docs" count={1}>
          <ListOption title="Approve launch checklist" selected={false} />
        </RowGroup>
        <RowGroup label="Empty" count={1}>
          <ListOption title="Coordinate the demo" selected={false} />
        </RowGroup>
        <RowGroup label="Not yet known" count={1}>
          <ListOption title="Review the sample" selected={false} />
        </RowGroup>
      </RowList>
      <nav aria-label={`Sidebar without pins (${scheme})`}>
        <NavItem current count={3}>
          To do
        </NavItem>
        <NavItem>All conversations</NavItem>
      </nav>
      <nav aria-label={`Sidebar with pins (${scheme})`}>
        <NavItem count={3}>To do</NavItem>
        <SectionLabel as="h4">Pinned</SectionLabel>
        <NavItem current count={1}>
          Catch up
        </NavItem>
        <NavItem count={0}>All</NavItem>
        <NavItem>All conversations</NavItem>
      </nav>
      <div className="ui-lab-triage-narrow">
        <NoticeSpecimen>
          <TriagePanel
            place="#release"
            label={`Triage item (${scheme})`}
            messagesLabel={`Conversation messages (${scheme})`}
            entries={entries}
            cursor={7}
            playback={{ style: 'calm' }}
            actions={
              <TriageActions>
                <Button variant="primary" aria-pressed={true}>
                  <Icon icon={viewIcons.done} />
                  Done <Keys hint={{ kind: 'key', keys: ['E'] }} />
                </Button>
                <Button aria-pressed={false}>
                  <Icon icon={viewIcons.mute} />
                  Mute <Keys hint={{ kind: 'key', keys: ['M'] }} />
                </Button>
              </TriageActions>
            }
          >
            <div className="ac-ui-triage-title">
              <h4>Review the release notes</h4>
              <IconButton
                label="Open in source"
                variant="ghost"
                icon={viewIcons.openInSource}
                hint={{ kind: 'key', keys: ['V'] }}
              />
            </div>
            <PreviewProperties
              pins={[{ label: 'State', value: 'Ready for review' }]}
            />
          </TriagePanel>
        </NoticeSpecimen>
      </div>
      <NoticeSpecimen>
        <TriageCompletion
          label={`Triage tally: clear (${scheme})`}
          headingAs="h4"
          name="To do"
          done={4}
          muted={1}
          undecided={0}
          back={() => {}}
        />
      </NoticeSpecimen>
      <NoticeSpecimen>
        <TriageCompletion
          label={`Triage tally: undecided (${scheme})`}
          headingAs="h4"
          name="To do"
          done={4}
          muted={1}
          undecided={2}
          back={() => {}}
        />
      </NoticeSpecimen>
    </section>
  );
}
