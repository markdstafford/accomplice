import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OverlayScope, PreviewMessage, PreviewPane } from '@accomplice/ui';
import { marker, type ItemPreview } from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import {
  LiveConversationTimeline,
  TimelineHues,
} from './conversation-timeline.js';
import { ReadOnlyMarkdown } from './read-only-markdown.js';
import '../styles.css';

const query = new URLSearchParams(location.search);
document.documentElement.dataset.uiTheme = query.get('theme') ?? 'light';
document.documentElement.dataset.uiDensity = query.get('density') ?? 'compact';
const destination = 'https://example.test/handbook';
const long = 'unbroken'.repeat(24);
const messages = [
  '# Release notes\n\nIntro 🎉 and :parrot:\n\n1. First step\n2. Second step\n\n- [x] Completed check\n  - [ ] Independent check\n\n> Quoted first  \n> Quoted second with `verbatim`.\n\n~~~txt\n  indented code\n    deeper code\n' +
    long +
    '\n' +
    Array.from({ length: 24 }, (_, n) => 'code line ' + n).join('\n') +
    '\n~~~',
  `Table follows.\n\n| Build | Finding |\n| --- | --- |\n| Batch | ${long} |\n${Array.from({ length: 18 }, (_, n) => `| Check ${n} | Ready |\n`).join('')}\n[Read the \`handbook\`](${destination} "Not the destination")\n\n![Alt: rehearsal sketch](https://example.test/diagram)\n\nLast authored line.`,
];

function Fixture() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [dispatches, setDispatches] = useState(0);
  return (
    <OverlayScope target={target}>
      <div ref={setTarget}>
        <h1>Markdown preview fixture</h1>
        <PreviewPane aria-label="Preview">
          <h2>Rehearsal conversation</h2>
          {messages.map((markdown, index) => (
            <PreviewMessage
              key={index}
              at={index}
              author={index ? 'Rory' : 'Avery'}
            >
              <ReadOnlyMarkdown
                source={{ kind: 'reader-projection', markdown }}
                openExternal={(url) => {
                  if (url === destination) setDispatches((value) => value + 1);
                }}
              />
            </PreviewMessage>
          ))}
        </PreviewPane>
        <output aria-label="Opener calls">{dispatches}</output>
      </div>
    </OverlayScope>
  );
}

const longName = 'Alexandria Featherstonehaugh-Montgomery';
const slack = 'https://app.slack.com/archives/CREHEARSAL';
const github = 'https://example.test/rehearsal';
const places = [
  {
    key: 'slack',
    name: '#release',
    sourceKind: 'slack',
    openable: true,
    openUrl: slack,
  },
  {
    key: 'github',
    name: 'Release rehearsal',
    sourceKind: 'github',
    openable: true,
    openUrl: github,
  },
];
const timeline: ItemPreview = {
  itemRef: { kind: 'conversation', id: 'rehearsal' },
  marker: marker.parse('test'),
  title: 'Release rehearsal',
  place: null,
  places,
  pins: [],
  links: [],
  asks: null,
  attention: null,
  messages: [
    ['slack', 'slack-ari', 'Ari', 'Ready to test.', slack + '/p1234567890'],
    [
      'slack',
      'slack-ari',
      'Ari',
      'The build is up. Here is the plan for a second line of this sample message.',
      null,
    ],
    ['slack', 'slack-jo', 'Jo', 'Checking now.', slack + '/p1234567891'],
    ['github', 'github-ari', 'Ari', 'Approved.', github + '/comments/1'],
    ['slack', 'slack-ari', 'Ari', 'Thanks.', slack + '/p1234567892'],
    ['slack', 'slack-long', longName, 'Welcome.', slack + '/p1234567893'],
    ['slack', null, null, 'Hello.', slack + '/p1234567894'],
  ].map(([placeKey, authorKey, author, text, originalUrl], index) => ({
    id: 'case-' + index,
    at: Date.UTC(2026, 11, 22, 9, 2 + index),
    author: author ?? null,
    authorKey: authorKey ?? null,
    placeKey: placeKey!,
    originalUrl: originalUrl ?? null,
    text: text!,
    resolvedMarkdown: text!,
  })),
};
const profile = { epoch: 1, live: true, failed: false };
const hues = new TimelineHues();
const session = {
  id: 1,
  client: createClient({
    baseUrl: 'http://127.0.0.1:43128',
    secret: 'fixture',
  }),
};
function TimelineFixture() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [avatars, setAvatars] = useState(true);
  const [always, setAlways] = useState(false);
  const [dispatches, setDispatches] = useState<string[]>([]);
  const call = (kind: string) => async (url: string) =>
    setDispatches((old) => [...old, `${kind}:${url}`]);
  return (
    <OverlayScope target={target}>
      <div ref={setTarget}>
        <h1>Timeline fixture</h1>
        <button onClick={() => setAvatars((v) => !v)}>Toggle avatars</button>
        <button onClick={() => setAlways((v) => !v)}>Toggle always</button>
        <section aria-label="Timeline" id="timeline-column">
          <LiveConversationTimeline
            preview={timeline}
            session={session}
            conversationKey="rehearsal"
            withdrawnAt={undefined}
            admittedProfileEpoch={1}
            isCurrent={() => true}
            failed={() => {}}
            timeline={{
              hues,
              profile: {
                ...profile,
                held: false,
                read: () => profile,
                subscribe: () => () => {},
                retry: undefined,
              },
              preferences: {
                locale: 'en-US',
                timeZone: 'UTC',
                hourCycle: 'h12',
                showAvatar: avatars,
                showRelativeDate: true,
                showCalendarDate: true,
                centerPlace: false,
                alwaysShowFollowUpTime: always,
              },
              sources: {
                slack: {
                  place: call('slack-place'),
                  original: call('slack-original'),
                },
                github: {
                  place: call('github-place'),
                  original: call('github-original'),
                },
              },
            }}
          />
        </section>
        <output aria-label="Timeline dispatches">
          {JSON.stringify(dispatches)}
        </output>
      </div>
    </OverlayScope>
  );
}

createRoot(document.querySelector('#root')!).render(
  query.has('timeline') ? <TimelineFixture /> : <Fixture />,
);
