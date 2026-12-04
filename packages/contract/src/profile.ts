import { z } from 'zod';
import { participantParams } from './participants/index.js';
import { timestamp } from './sources/index.js';
import { topicParams, topicStatus, topicTarget } from './topics.js';

export const profileOrigin = z.enum(['source', 'inference', 'user']);
const basePerson = participantParams.extend({ name: z.string() });
const personValue = basePerson.extend({
  origin: profileOrigin,
  state: z.literal('present'),
});
const vipValue = personValue.extend({ state: z.enum(['present', 'removed']) });
export const profilePlaceParams = z.strictObject({
  placeId: topicTarget.shape.id,
});
const baseChannel = profilePlaceParams.extend({
  sourceId: topicTarget.shape.sourceId,
  name: z.string(),
});
const channelValue = baseChannel.extend({ origin: profileOrigin });
const topicValue = topicParams.extend({
  name: z.string(),
  description: z.string(),
  status: topicStatus,
  origin: profileOrigin,
});
export const profile = z.strictObject({
  manager: personValue.nullable(),
  vips: z.array(vipValue),
  team: z.array(personValue),
  importantChannels: z.array(channelValue),
  topicsByRelationship: z.strictObject({
    owner: z.array(topicValue),
    contributor: z.array(topicValue),
    following: z.array(topicValue),
  }),
});
export const profileSuggestions = z.strictObject({
  people: z
    .array(
      basePerson.extend({
        score: z.int().positive(),
        importedVip: z.boolean(),
      }),
    )
    .max(20),
  channels: z.array(baseChannel.extend({ score: z.int().positive() })).max(20),
  topicStarters: z.array(baseChannel).max(5),
  history: z.strictObject({
    from: timestamp.nullable(),
    to: timestamp.nullable(),
    messagesConsidered: z.int().nonnegative(),
    status: z.enum(['not-started', 'loading', 'complete', 'limited']),
  }),
});
export type Profile = z.infer<typeof profile>;
export type ProfileSuggestions = z.infer<typeof profileSuggestions>;
