import type { TopicBasis } from '@accomplice/contract';
import { expect, test } from 'vitest';
import { reduceBases } from './projection.js';

test('reduces independent visible proofs by choice, mapping, then positive model', () => {
  const fixture = {
    stale: false,
    originalTopicId: 'launch',
    coveredMessageIds: ['rollout'],
    citedMessageIds: [],
  };
  const remove = {
    ...fixture,
    kind: 'choice',
    positive: false,
    reason: 'Removed by you',
    provenance: { origin: 'user', at: 1 },
  } satisfies TopicBasis;
  const mapped = {
    ...fixture,
    kind: 'mapping',
    positive: true,
    reason: 'Mapped channel',
    provenance: { origin: 'rule', version: 1 },
  } satisfies TopicBasis;
  const positive = {
    ...fixture,
    kind: 'model',
    positive: true,
    reason: 'About rollout',
    provenance: {
      origin: 'model',
      task: 'topic-assignment',
      provider: 'fixture',
      model: 'fast',
      profileId: 'fast',
      profileRevision: 1,
      at: 1,
    },
  } satisfies TopicBasis;
  const negative = { ...positive, positive: false, reason: 'Unrelated' };

  expect(reduceBases([positive, mapped, remove])).toEqual({
    belongs: false,
    winningBasis: remove,
    otherBases: [positive, mapped],
  });
  expect(reduceBases([mapped, { ...remove, positive: true }])).toMatchObject({
    belongs: true,
    winningBasis: { kind: 'choice' },
    otherBases: [mapped],
  });
  expect(reduceBases([negative, mapped, positive])).toEqual({
    belongs: true,
    winningBasis: mapped,
    otherBases: [negative, positive],
  });
  expect(reduceBases([negative, mapped])).toEqual({
    belongs: true,
    winningBasis: mapped,
    otherBases: [negative],
  });
  expect(reduceBases([negative, positive])).toEqual({
    belongs: true,
    winningBasis: positive,
    otherBases: [negative],
  });
  expect(reduceBases([negative])).toEqual({
    belongs: false,
    winningBasis: negative,
    otherBases: [],
  });
  expect(reduceBases([])).toEqual({
    belongs: false,
    winningBasis: null,
    otherBases: [],
  });
});
