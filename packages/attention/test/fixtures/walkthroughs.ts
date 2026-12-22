import type { Occurrence } from '../../src/policy/combine.js';
import type {
  ItemSignals,
  SignalAsk,
  SignalMessage,
} from '../../src/signals/types.js';

export const manager = { id: 'manager', kind: 'person', own: false } as const;
export const peer = { id: 'peer', kind: 'person', own: false } as const;
export const bot = { id: 'bot', kind: 'bot', own: false } as const;
export const self = { id: 'viewer', kind: 'person', own: true } as const;
export const dm = {
  kind: 'dm',
  addressedToViewer: true,
  id: 'dm',
  important: false,
} as const;
export const channel = {
  kind: 'channel',
  addressedToViewer: false,
  id: 'channel',
  important: false,
} as const;
export const owned = {
  id: 'rollout',
  name: 'Rollout',
  description: '',
  weight: 'high',
  relationship: 'owner',
} as const;
export const msg = (
  actor: SignalMessage['actor'],
  place = channel as SignalMessage['place'],
  mentionedViewer = false,
  id = 'message',
): SignalMessage => ({
  id,
  actor,
  place,
  text: 'Synthetic',
  normalizedMarkdown: 'Synthetic',
  mentionedViewer,
});
export const ask = (
  id: string,
  requester = peer as SignalAsk['requester'],
  introduction = {
    kind: 'message',
    id: 'message',
  } as SignalAsk['introduction'],
): SignalAsk => ({
  id,
  requester,
  kind: 'decision',
  since: 0,
  need: 'Decision',
  normalizedMarkdown: 'Decision',
  introduction,
});
export const signals = (overrides: Partial<ItemSignals> = {}): ItemSignals => ({
  self: self.id,
  manager: manager.id,
  messages: [],
  activities: [],
  places: [],
  asks: [],
  topics: [],
  checking: false,
  revisions: { asks: 1, topics: 2, actors: 3 },
  ...overrides,
});
export const match = (
  ruleId: string,
  askId: string | null = null,
): Occurrence => ({
  ruleId,
  askId,
  evidence: [],
});

// Keep the roster on the fixture placement, not in item activities: neither
// Priya nor the other human member authored or acted in this channel item.
const onboardingChannel = { ...channel, members: [self, peer, bot] };
const onboardingDm = { ...dm, members: [self, bot] };
export const botOnboardingCases = [onboardingChannel, onboardingDm].map(
  (placement) => ({
    title: 'bot onboarding ' + placement.kind,
    input: signals({
      places: [placement],
      messages: [msg(bot, placement, true, 'onboarding')],
    }),
    passiveMembers: placement.members.filter(({ id }) => id !== bot.id),
    model: [],
    expected: ['none', 'low', 'Automated notification'],
    names: ['You were tagged', 'Automated notification'],
  }),
);

export const cases = [
  {
    title: 'manager DM',
    input: signals({ messages: [msg(manager, dm)], asks: [ask('m', manager)] }),
    model: [],
    expected: ['input', 'high', 'Manager asks you'],
    names: [
      'Manager asks you',
      'Your manager is part of it',
      'A message from a person',
    ],
  },
  {
    title: 'owned rollout',
    input: signals({
      messages: [msg(peer)],
      asks: [ask('r')],
      topics: [owned],
    }),
    model: [match('owned-decision', 'r')],
    expected: ['input', 'high', 'Your decision on something you own'],
  },
  {
    title: 'owned update',
    input: signals({ messages: [msg(peer)], topics: [owned] }),
    model: [],
    expected: ['watch', 'high', 'Something you own'],
  },
  {
    title: 'manager cc and someone else handles',
    input: signals({ messages: [msg(manager, channel, true)] }),
    model: [match('someone-else')],
    expected: ['watch', 'medium', 'You were tagged'],
    names: [
      'Your manager is part of it',
      'You were tagged',
      'Someone else has it',
    ],
  },
  ...botOnboardingCases,
  {
    title: 'review request activity',
    input: signals({
      activities: [{ id: 'review', actor: bot, addedViewer: false }],
      asks: [ask('b', bot, { kind: 'activity', id: 'review' })],
    }),
    model: [],
    expected: ['watch', 'low', 'Automated request'],
  },
  {
    title: 'review request message',
    input: signals({
      messages: [msg(bot, channel, true)],
      asks: [ask('b', bot)],
    }),
    model: [],
    expected: ['watch', 'low', 'Automated request'],
  },
  {
    title: 'review and a separate rollout',
    input: signals({
      messages: [msg(bot, channel, true)],
      asks: [ask('b', bot), ask('r')],
      topics: [owned],
    }),
    model: [match('owned-decision', 'r')],
    expected: ['input', 'high', 'Your decision on something you own'],
  },
  {
    title: 'unrelated thread',
    input: signals({ messages: [msg(peer)] }),
    model: [],
    expected: ['none', 'low', 'No rule matched'],
  },
  {
    title: 'optional invitation',
    input: signals({
      messages: [msg(peer, dm), msg(self, dm, false, 'reply')],
      asks: [ask('i')],
    }),
    model: [match('question-back', 'i'), match('social-ask', 'i')],
    expected: ['watch', 'medium', 'Social or low-stakes ask'],
  },
  {
    title: 'independently capped invitations',
    input: signals({ asks: [ask('i'), ask('j')] }),
    model: [
      match('question-back', 'i'),
      match('social-ask', 'i'),
      match('question-back', 'j'),
      match('social-ask', 'j'),
    ],
    expected: ['watch', 'low', 'Social or low-stakes ask'],
  },
  {
    title: 'invitation must not headline a rollout',
    input: signals({ asks: [ask('i'), ask('r')], topics: [owned] }),
    model: [
      match('question-back', 'i'),
      match('social-ask', 'i'),
      match('owned-decision', 'r'),
    ],
    expected: ['input', 'high', 'Your decision on something you own'],
  },
];
