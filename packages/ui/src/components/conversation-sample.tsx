import { useId } from 'react';
import {
  ConversationTimeline,
  timelineHue,
  type TimelinePreferences,
} from './conversation-timeline.tsx';
import { PlainMessageBody } from './markdown-body.tsx';

const places = new Map([
  ['planning', { key: 'planning', sourceKind: 'slack', name: '#planning' }],
  [
    'rehearsal',
    { key: 'rehearsal', sourceKind: 'github', name: 'Release rehearsal' },
  ],
]);
const slots = new Map<string, number>();
const messages = [
  [
    '2026-12-18T00:15:00Z',
    'planning',
    'morgan-slack',
    'I added the agenda for Friday.',
  ],
  [
    '2026-12-18T00:35:00Z',
    'planning',
    'morgan-slack',
    'The room is booked, too.',
  ],
  [
    '2026-12-18T00:40:00Z',
    'rehearsal',
    'morgan-github',
    'The checklist is ready.',
  ],
  ['2026-12-18T00:45:00Z', 'planning', 'morgan-slack', 'Thanks for checking.'],
].map(([at, placeKey, authorKey, text], index) => ({
  id: `example-${index}`,
  at: Date.parse(at!),
  placeKey: placeKey!,
  author: 'Morgan Example',
  authorKey: authorKey!,
  shown: true,
  slot: timelineHue(slots, authorKey!),
  body: <PlainMessageBody>{text}</PlainMessageBody>,
}));

export function ConversationSample(preferences: TimelinePreferences) {
  const heading = useId();
  return (
    <section className="ac-ui-conversation-sample" aria-labelledby={heading}>
      <h3 id={heading}>Sample conversation</h3>
      <ConversationTimeline
        messages={messages.map((message) => ({
          ...message,
          id: heading + message.id,
        }))}
        places={places}
        preferences={preferences}
        sampleNow={Date.parse('2026-12-18T19:00:00Z')}
      />
    </section>
  );
}
