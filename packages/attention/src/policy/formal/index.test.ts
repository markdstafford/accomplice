import type { AttentionEvidence } from '@accomplice/contract';
import { expect, test } from 'vitest';
import {
  ask,
  bot,
  botOnboardingCases,
  channel,
  dm,
  manager,
  msg,
  owned,
  peer,
  self,
  signals,
} from '../../../test/fixtures/walkthroughs.js';
import {
  contributorKind,
  directlyMentionsViewer,
} from '../../signals/assemble.js';
import type { ItemSignals } from '../../signals/types.js';
import { combine } from '../combine.js';
import { defaultPolicy as policy } from '../default-policy.js';
import { evaluateFormal } from './index.js';

const agent = { id: 'agent', kind: 'agent', own: false } as const;
const unknown = { id: 'unknown', kind: null, own: false } as const;

function matches(ruleId: string, input: Partial<ItemSignals>) {
  return evaluateFormal(policy, signals(input)).filter(
    (match) => match.ruleId === ruleId,
  );
}

test('manager asks cites the requester and introduction, not the last author', () => {
  const ruleId = 'manager-asks';
  const introduction = { kind: 'message', id: 'introduction' } as const;
  const messages = [
    msg(manager, channel, false, introduction.id),
    msg(peer, channel, false, 'latest'),
  ];
  expect(
    matches(ruleId, {
      asks: [ask('decision', manager, introduction)],
      messages,
    }),
  ).toEqual([
    {
      ruleId,
      askId: 'decision',
      evidence: [
        { kind: 'ask', id: 'decision' },
        introduction,
        { kind: 'participant', id: manager.id, label: 'manager' },
      ],
    },
  ]);
  expect(
    matches(ruleId, {
      asks: [ask('decision', peer)],
      messages: [msg(manager)],
    }),
  ).toEqual([]);
  expect(
    matches(ruleId, {
      manager: null,
      asks: [ask('decision', manager)],
      messages,
    }),
  ).toEqual([]);
  expect(matches(ruleId, { asks: null, messages })).toEqual([]);
});

test.each([bot, agent])(
  'automated request cites a $kind requester and an activity-only introduction',
  (requester) => {
    const ruleId = 'automated-request';
    const introduction = { kind: 'activity', id: 'review-request' } as const;
    const activities = [
      { id: introduction.id, actor: requester, addedViewer: false },
    ];
    expect(
      matches(ruleId, {
        asks: [ask('review', requester, introduction)],
        activities,
      }),
    ).toEqual([
      {
        ruleId,
        askId: 'review',
        evidence: [
          { kind: 'ask', id: 'review' },
          introduction,
          { kind: 'participant', id: requester.id, label: requester.kind },
        ],
      },
    ]);
  },
);

test('neither a bot author nor a bot activity makes a human or unknown requester automated', () => {
  const introduction = { kind: 'activity', id: 'review-request' } as const;
  for (const requester of [peer, self, unknown]) {
    expect(
      matches('automated-request', {
        asks: [ask('review', requester, introduction)],
        messages: [msg(bot)],
        activities: [{ id: introduction.id, actor: bot, addedViewer: false }],
      }),
    ).toEqual([]);
  }
});

test('owned topic cites the owner relationship and effective weight', () => {
  const ruleId = 'owned-topic';
  const topic = { ...owned, weight: 'medium' } as const;
  expect(matches(ruleId, { topics: [topic] })).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [
        {
          kind: 'topic',
          id: topic.id,
          relationship: 'owner',
          weight: 'medium',
        },
      ],
    },
  ]);
  for (const relationship of ['contributor', 'follower', null] as const)
    expect(matches(ruleId, { topics: [{ ...topic, relationship }] })).toEqual(
      [],
    );
  expect(matches(ruleId, { topics: null })).toEqual([]);
});

test('manager participation cites a message or an activity where the manager added the viewer', () => {
  const ruleId = 'manager-participates';
  const membership = { id: 'membership', actor: manager, addedViewer: true };
  const actor = { kind: 'participant', id: manager.id, label: 'manager' };
  expect(
    matches(ruleId, {
      messages: [msg(manager), msg(peer, channel, false, 'unrelated')],
    }),
  ).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [{ kind: 'message', id: 'message' }, actor],
    },
  ]);
  expect(matches(ruleId, { activities: [membership] })).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [{ kind: 'activity', id: 'membership' }, actor],
    },
  ]);
  expect(
    matches(ruleId, {
      messages: [msg(peer)],
      activities: [
        { ...membership, addedViewer: false },
        { ...membership, id: 'added-by-peer', actor: peer },
      ],
    }),
  ).toEqual([]);
  expect(matches(ruleId, { manager: null, messages: [msg(manager)] })).toEqual(
    [],
  );
});

test('tagged cites another author’s direct mention of a current-source viewer account', () => {
  const ruleId = 'direct-mention';
  const accounts = [
    { sourceId: 'current', identifier: self.id },
    { sourceId: 'current', identifier: 'viewer-alternate' },
    { sourceId: 'different', identifier: 'different-account' },
  ];
  const mention = (
    kind: 'channel' | 'user-group' | 'user',
    identifier: string,
  ) => ({ kind, identifier, label: null });
  const withMention = (
    actor: typeof peer | typeof self,
    tag: ReturnType<typeof mention>,
  ) => ({
    messages: [
      msg(actor, channel, directlyMentionsViewer([tag], accounts, 'current')),
    ],
  });
  const direct = mention('user', 'viewer-alternate');
  expect(matches(ruleId, withMention(peer, direct))).toEqual([
    { ruleId, askId: null, evidence: [{ kind: 'message', id: 'message' }] },
  ]);
  // Reuse the same identifier for broad mentions to prove the kind, not just
  // the ID, is checked by the same admission helper the service uses.
  for (const tag of [
    mention('user-group', direct.identifier),
    mention('channel', direct.identifier),
    mention('user', 'different-account'),
    mention('user', 'another-user'),
  ])
    expect(matches(ruleId, withMention(peer, tag))).toEqual([]);
  expect(matches(ruleId, withMention(self, direct))).toEqual([]);
});

test('own participation cites written messages, not being tagged or added', () => {
  const ruleId = 'own-participation';
  expect(matches(ruleId, { messages: [msg(self)] })).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [
        { kind: 'message', id: 'message' },
        { kind: 'participant', id: self.id, label: 'self' },
      ],
    },
  ]);
  expect(matches(ruleId, { messages: [{ ...msg(null), own: true }] })).toEqual([
    { ruleId, askId: null, evidence: [{ kind: 'message', id: 'message' }] },
  ]);
  expect(
    matches(ruleId, {
      messages: [msg(peer, dm, true)],
      activities: [{ id: 'added', actor: manager, addedViewer: true }],
    }),
  ).toEqual([]);
});

test('person DM cites the writer, the message, and the addressed DM or group DM', () => {
  const ruleId = 'person-direct-message';
  for (const kind of ['dm', 'group-dm'] as const) {
    const placement = { ...dm, kind, id: kind };
    expect(matches(ruleId, { messages: [msg(peer, placement)] })).toEqual([
      {
        ruleId,
        askId: null,
        evidence: [
          { kind: 'message', id: 'message' },
          { kind: 'participant', id: peer.id, label: 'person' },
          { kind: 'place', id: placement.id },
        ],
      },
    ]);
  }
  for (const actor of [self, bot, agent, unknown, null])
    expect(matches(ruleId, { messages: [msg(actor, dm)] })).toEqual([]);
  expect(
    matches(ruleId, {
      messages: [msg(peer, { ...dm, addressedToViewer: false })],
    }),
  ).toEqual([]);
  expect(
    matches(ruleId, {
      messages: [msg(peer, { ...channel, addressedToViewer: true })],
    }),
  ).toEqual([]);
  expect(matches(ruleId, { messages: [msg(peer, null)] })).toEqual([]);
});

test('important place cites only visible important channels, public or private', () => {
  const ruleId = 'important-place';
  const publicChannel = { ...channel, important: true };
  const privateChannel = {
    ...publicChannel,
    id: 'private',
    kind: 'private-channel',
  } as const;
  expect(matches(ruleId, { places: [publicChannel, privateChannel] })).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [
        { kind: 'place', id: publicChannel.id },
        { kind: 'place', id: privateChannel.id },
      ],
    },
  ]);
  expect(
    matches(ruleId, {
      places: [channel, { ...privateChannel, important: false }],
    }),
  ).toEqual([]);
  expect(
    matches(ruleId, {
      places: [
        { ...dm, important: true },
        { ...dm, kind: 'group-dm', important: true },
      ],
    }),
  ).toEqual([]);
});

const absence: AttentionEvidence[] = [
  { kind: 'collection', collection: 'asks', revision: 1 },
  { kind: 'collection', collection: 'topics', revision: 2 },
  { kind: 'collection', collection: 'actors', revision: 3 },
];

test.each(botOnboardingCases)(
  '$title: passive humans do not contribute or appear in the why',
  ({ input, passiveMembers }) => {
    const occurrences = evaluateFormal(policy, input);
    expect(matches('automated-notification', input)).toEqual([
      {
        ruleId: 'automated-notification',
        askId: null,
        evidence: [
          { kind: 'message', id: 'onboarding' },
          { kind: 'participant', id: bot.id, label: 'bot' },
          ...absence,
        ],
      },
    ]);
    const why = combine(policy, occurrences);
    expect(why).toMatchObject({
      attention: 'none',
      importance: 'low',
      headline: 'Automated notification',
    });
    const citedPeople = why.matches.flatMap(({ evidence }) =>
      evidence.flatMap((entry) =>
        entry.kind === 'participant' ? [entry.id] : [],
      ),
    );
    expect(citedPeople).toEqual([bot.id]);
    for (const participant of passiveMembers)
      expect(citedPeople).not.toContain(participant.id);

    expect(
      matches('automated-notification', {
        ...input,
        messages: [
          ...input.messages,
          msg(self, input.places[0], false, 'reply'),
        ],
      }),
    ).toEqual([]);
    expect(
      matches('automated-notification', {
        ...input,
        activities: [
          {
            id: 'human-activity',
            actor: passiveMembers.at(-1)!,
            addedViewer: false,
          },
        ],
      }),
    ).toEqual([]);
  },
);

test('automated notification cites actual activity actors and requires known absence', () => {
  const ruleId = 'automated-notification';
  expect(
    matches(ruleId, {
      activities: [{ id: 'notice', actor: agent, addedViewer: false }],
    }),
  ).toEqual([
    {
      ruleId,
      askId: null,
      evidence: [
        { kind: 'activity', id: 'notice' },
        { kind: 'participant', id: agent.id, label: 'agent' },
        ...absence,
      ],
    },
  ]);
  for (const patch of [
    { messages: [] },
    { messages: [msg(bot), msg(unknown, channel, false, 'unclassified')] },
    { activities: [{ id: 'unattributed', actor: null, addedViewer: false }] },
    { asks: [ask('outstanding', bot)] },
    { asks: null },
    { topics: null },
    { topicsComplete: false },
    { topics: [owned] },
  ])
    expect(matches(ruleId, { messages: [msg(bot)], ...patch })).toEqual([]);
});

test('unknown preserves genuine tags without human, manager or automated evidence', () => {
  const actor = { ...unknown, kind: contributorKind('unknown') };
  expect(actor.kind).toBeNull();
  const input = {
    manager: actor.id,
    messages: [msg(actor, dm, true)],
    activities: [{ id: 'added', actor, addedViewer: true }],
    asks: [ask('request', actor)],
  };
  expect(matches('direct-mention', input)).toHaveLength(1);
  for (const id of [
    'person-direct-message',
    'manager-asks',
    'manager-participates',
    'automated-request',
  ])
    expect(matches(id, input)).toEqual([]);
  expect(matches('automated-notification', { ...input, asks: [] })).toEqual([]);
});
