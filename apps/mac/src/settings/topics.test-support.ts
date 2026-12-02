import type { TopicBasis, TopicDetail } from '@accomplice/contract';

export const launchId = 'e96fed9b-6126-4b98-bf48-42f1c6ab0921';
export const docsId = 'dd7d4542-ae5a-4637-b7b9-e6f7b6752e6a';
export const mapId = '4e04abeb-0513-4cec-9c47-90c1c57e3f48';
const messageId = 'd68dc8d9-c076-491b-9f71-11e30588e875';
const judgment: TopicBasis = {
  kind: 'model',
  positive: true,
  stale: false,
  reason: 'Tenant rollout decision',
  originalTopicId: launchId,
  coveredMessageIds: [messageId],
  citedMessageIds: [messageId],
  provenance: {
    origin: 'model',
    task: 'topic-assignment',
    provider: 'synthetic',
    model: 'fixture',
    profileId: 'fast',
    profileRevision: 1,
    at: 1,
  },
};
export const launch: TopicDetail = {
  id: launchId,
  revision: 1,
  name: 'Launch',
  description: 'Rollout readiness',
  status: 'active',
  people: [],
  relationship: ['owner'],
  computedWeight: 'high',
  effectiveWeight: 'high',
  weightOverride: null,
  assignments: [
    {
      address: 'mapped-row',
      label: 'Launch checklist',
      decision: {
        topicId: launchId,
        belongs: true,
        winningBasis: {
          ...judgment,
          kind: 'mapping',
          reason: 'Mapped Slack channel',
          provenance: { origin: 'rule', version: 1 },
        },
        otherBases: [],
      },
    },
    {
      address: 'rollout-row',
      label: 'Rollout options',
      decision: {
        topicId: launchId,
        belongs: true,
        winningBasis: judgment,
        otherBases: [],
      },
    },
  ],
  nextCursor: null,
};
export const docs: TopicDetail = {
  ...launch,
  id: docsId,
  name: 'Docs',
  description: 'Surviving description',
  assignments: [],
  relationship: [],
  computedWeight: 'low',
  effectiveWeight: 'low',
};

export const summary = ({
  id,
  revision,
  name,
  status,
  relationship,
  computedWeight,
  effectiveWeight,
  weightOverride,
}: TopicDetail) => ({
  id,
  revision,
  name,
  status,
  relationship,
  computedWeight,
  effectiveWeight,
  weightOverride,
});
