import { displayName } from './display-text.js';
import { z } from 'zod';
import { participantParams, participantQuery } from './participants/index.js';

const id = z.uuid();
const uniq = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .refine((values) => new Set(values).size === values.length);
export const topicStatus = z.enum(['active', 'upcoming', 'archived']);
export const topicLabel = z.enum(['owner', 'contributor', 'following']);
export const topicWeight = z.enum(['low', 'medium', 'high']);
const name = z.string().trim().min(1).max(128);
const description = z
  .string()
  .max(4000)
  .transform((value) => (value.trim() ? value : ''));
const changes = {
  name: name.optional(),
  description: description.optional(),
  status: topicStatus.optional(),
  peopleIds: uniq(participantParams.shape.participantId, 200).optional(),
  relationship: uniq(topicLabel, 3).optional(),
  weightOverride: topicWeight.nullable().optional(),
};
export const topicCreate = z.strictObject({ ...changes, name });
export const topicRevision = z.strictObject({ revision: z.int().positive() });
export const topicPatch = topicRevision
  .extend(changes)
  .refine((input) => Object.keys(input).some((key) => key !== 'revision'));
export const topicMerge = topicRevision.extend({
  sourceTopicId: id,
  sourceRevision: topicRevision.shape.revision,
});
export const topicParams = z.strictObject({ topicId: id });
export const mappingParams = topicParams.extend({ mappingId: id });
export const topicQuery = participantQuery;
export const mappingOptionsQuery = topicQuery.extend({
  kind: z.literal('slack-channel'),
  search: z.string().trim().max(128).optional(),
});
export const topicTarget = z.strictObject({
  kind: z.enum(['place', 'grouping', 'work_item']),
  sourceId: z.string().min(1).max(256),
  id,
});
export const mappingWrite = topicRevision.extend({ target: topicTarget });
export const topicChoice = topicParams.extend({
  choice: z.enum(['add', 'remove']),
});
const cursor = z.string().nullable();
const person = z.strictObject({ id, name: z.string() });
export const topicSummary = topicRevision.extend({
  id,
  name,
  status: topicStatus,
  relationship: z.array(topicLabel),
  computedWeight: topicWeight,
  effectiveWeight: topicWeight,
  weightOverride: topicWeight.nullable(),
});
const provenance = z.discriminatedUnion('origin', [
  z.strictObject({ origin: z.literal('user'), at: z.int() }),
  z.strictObject({ origin: z.literal('rule'), version: z.int() }),
  z.strictObject({
    origin: z.literal('model'),
    task: z.literal('topic-assignment'),
    provider: z.string(),
    model: z.string(),
    profileId: z.string(),
    profileRevision: z.int(),
    at: z.int(),
  }),
]);
export const topicBasis = z.strictObject({
  kind: z.enum(['choice', 'mapping', 'model']),
  positive: z.boolean(),
  stale: z.boolean(),
  reason: z.string().max(500),
  originalTopicId: id,
  coveredMessageIds: z.array(id),
  citedMessageIds: z.array(id),
  provenance,
});
export const topicDecision = z.strictObject({
  topicId: id,
  belongs: z.boolean(),
  winningBasis: topicBasis.nullable(),
  otherBases: z.array(topicBasis),
});
export const topicDecisions = z.strictObject({
  decisions: z.array(topicDecision),
});
export const assignmentPage = z.strictObject({
  assignments: z.array(
    z.strictObject({
      address: z.string(),
      label: z.string().nullable(),
      placeLabel: displayName.optional(),
      decision: topicDecision,
    }),
  ),
  nextCursor: cursor,
});
export const topicDetail = topicSummary.extend({
  description,
  people: z.array(person),
  aliasOf: id.optional(),
  ...assignmentPage.shape,
});
export const topicPage = z.strictObject({
  topics: z.array(topicSummary),
  nextCursor: cursor,
});
export const mapping = z.discriminatedUnion('available', [
  z.strictObject({ id, available: z.literal(false) }),
  z.strictObject({
    id,
    available: z.literal(true),
    target: topicTarget,
    label: z.string(),
  }),
]);
export const mappingPage = z.strictObject({
  mappings: z.array(mapping),
  nextCursor: cursor,
});
export const mappingResult = topicRevision.extend({ mapping });
export const mappingOptions = z.strictObject({
  options: z.array(z.strictObject({ target: topicTarget, label: z.string() })),
  nextCursor: cursor,
});
export type TopicStatus = z.infer<typeof topicStatus>;
export type TopicLabel = z.infer<typeof topicLabel>;
export type TopicWeight = z.infer<typeof topicWeight>;
export type TopicBasis = z.infer<typeof topicBasis>;
export type TopicDecision = z.infer<typeof topicDecision>;
export type TopicTarget = z.infer<typeof topicTarget>;
export type TopicSummary = z.infer<typeof topicSummary>;
export type TopicDetail = z.infer<typeof topicDetail>;
