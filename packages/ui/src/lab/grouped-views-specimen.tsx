import { useId, useState, type ReactNode } from 'react';
import {
  Button,
  IconButton,
  Icon,
  viewIcons,
  Keys,
  ListOption,
  OverlayScope,
  NavItem,
  ConversationHeader,
  ConversationTimeline,
  PreviewPane,
  Select,
  type ConversationFact,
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

const cases = [
  { value: 'ready', label: 'Ask leads' },
  { value: 'no-ask', label: 'State leads' },
  { value: 'pending-ask', label: 'Unfinished ask' },
  { value: 'pending-state', label: 'Unfinished state' },
  { value: 'stale', label: 'Stale ask, with another ask' },
  { value: 'numeric', label: 'Numeric lead' },
  { value: 'empty-details', label: 'Empty Details' },
];
const places = new Map([
  ['release', { key: 'release', name: '#release', sourceKind: 'slack' }],
]);
const sampleDate = Date.UTC(2026, 11, 30, 15);
function OrderedHeaderSample({ example }: { example: string }) {
  const [expanded, setExpanded] = useState(false);
  const sampleId = useId();
  const ask: ConversationFact = {
    key: 'topAsk',
    generated: example !== 'pending-ask',
    value:
      example === 'pending-ask'
        ? "Accomplice hasn't finished reading this."
        : 'Confirm which package should go out first and whether the release notes should ship with it.',
    pending: example === 'pending-ask',
    stale: example === 'stale',
    ask: true,
  };
  const askAbsent = ['no-ask', 'empty-details'].includes(example);
  const above: ConversationFact[] = [
    ...(example === 'numeric'
      ? [{ key: 'messageCount', label: 'Message count', value: '12' }]
      : []),
    ...(!askAbsent ? [ask] : []),
    {
      key: 'state',
      value:
        example === 'pending-state'
          ? "Accomplice hasn't finished reading this."
          : 'Waiting for your reply',
      pending: example === 'pending-state',
      generated: askAbsent,
      ...(!askAbsent && example !== 'pending-state' && { label: 'State' }),
    },
  ];
  const details: ConversationFact[] =
    example === 'empty-details'
      ? []
      : [
          {
            key: 'whyHeadline',
            label: 'Why',
            value: 'The package order has not been decided.',
          },
          { key: 'places', label: 'Places', value: '#release' },
          {
            key: 'participants',
            label: 'Participants',
            value: 'Robin, Juno +2',
          },
          ...(example === 'stale'
            ? [{ ...ask, key: 'extra-ask', label: 'Also asked' }]
            : []),
        ];
  return (
    <ConversationHeader
      headingAs="h4"
      title="Release checklist for the sample build and the next deployment window"
      above={above}
      details={details}
      actions={
        <IconButton
          label="Open in source"
          variant="ghost"
          icon={viewIcons.openInSource}
          hint={{ kind: 'key', keys: ['V'] }}
        />
      }
      expanded={expanded}
      onExpandedChange={setExpanded}
    >
      <ConversationTimeline
        places={places}
        preferences={{
          locale: 'en-US',
          timeZone: 'UTC',
          showAvatar: true,
          showRelativeDate: false,
          showCalendarDate: true,
          centerPlace: false,
          alwaysShowFollowUpTime: true,
        }}
        sampleNow={sampleDate}
        messages={Array.from({ length: 12 }, (_, i) => ({
          id: sampleId + '-release-' + i,
          shown: true,
          author: i % 2 ? 'Juno' : 'Robin',
          authorKey: i % 2 ? 'juno' : 'robin',
          placeKey: 'release',
          at: sampleDate + i * 60_000,
          body: i
            ? 'The sample release is still in review.'
            : 'Which package should go out first?',
        }))}
      />
    </ConversationHeader>
  );
}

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
  const [example, setExample] = useState('ready');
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
      <Select
        label="Conversation header example"
        value={example}
        onValueChange={setExample}
        options={cases}
      />
      <div className="ui-lab-open-conversation" data-mode="list">
        <PreviewPane aria-label={`List preview example (${scheme})`}>
          <OrderedHeaderSample example={example} />
        </PreviewPane>
      </div>
      <div className="ui-lab-triage-narrow">
        <NoticeSpecimen>
          <TriagePanel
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
            <OrderedHeaderSample example={example} />
          </TriagePanel>
        </NoticeSpecimen>
      </div>
      <div className="ui-lab-open-conversation" data-mode="reading">
        <PreviewPane aria-label={`Reading mode example (${scheme})`}>
          <OrderedHeaderSample example={example} />
        </PreviewPane>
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
