import {
  Button,
  Keys,
  ListOption,
  NavItem,
  PreviewProperties,
  RowGroup,
  RowList,
  SectionLabel,
  TriageActions,
  TriageCompletion,
  TriagePanel,
} from '../index.ts';

const entries = Array.from({ length: 15 }, (_, i) => ({
  key: 'example-' + i,
  title: 'Sample conversation ' + (i + 1),
  outcome: i < 3 ? ('done' as const) : i === 3 ? ('mute' as const) : undefined,
}));

export function GroupedViewsSpecimen() {
  return (
    <section aria-label="Grouped views, pins and triage specimens">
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
      <nav aria-label="Sidebar without pins">
        <NavItem current count={3}>
          To do
        </NavItem>
        <NavItem>Browse all conversations</NavItem>
      </nav>
      <nav aria-label="Sidebar with pins">
        <NavItem count={3}>To do</NavItem>
        <SectionLabel as="h4">Pinned</SectionLabel>
        <NavItem current count={1}>
          Catch up
        </NavItem>
        <NavItem count={0}>All</NavItem>
        <NavItem>Browse all conversations</NavItem>
      </nav>
      <div className="ui-lab-triage-narrow">
        <TriagePanel
          entries={entries}
          cursor={7}
          playback={{ style: 'calm' }}
          actions={
            <TriageActions>
              <Button variant="primary">
                Done <Keys hint={{ kind: 'key', keys: ['E'] }} />
              </Button>
              <Button>
                Mute <Keys hint={{ kind: 'key', keys: ['M'] }} />
              </Button>
              <Button>
                Open in source <Keys hint={{ kind: 'key', keys: ['V'] }} />
              </Button>
            </TriageActions>
          }
        >
          <h2>Review the release notes</h2>
          <PreviewProperties
            pins={[{ label: 'State', value: 'Ready for review' }]}
          />
        </TriagePanel>
      </div>
      <TriageCompletion
        name="To do"
        done={4}
        muted={1}
        undecided={0}
        back={() => {}}
      />
      <TriageCompletion
        name="To do"
        done={4}
        muted={1}
        undecided={2}
        back={() => {}}
      />
    </section>
  );
}
