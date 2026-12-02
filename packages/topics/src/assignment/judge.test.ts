import { expect, it } from 'vitest';
import {
  judgePrompt,
  judgment,
  selectCandidates,
  validateJudgments,
} from './judge.js';
const a = 'e96fed9b-6126-4b98-bf48-42f1c6ab0921';
const b = 'dd7d4542-ae5a-4637-b7b9-e6f7b6752e6a';
const m = 'd68dc8d9-c076-491b-9f71-11e30588e875';

it('bounds fallback and ranking, includes the exact floor, and never falls back from a complete empty ranking', () => {
  const rows = [
    { topicId: 'b', status: 'active' },
    { topicId: 'a', status: 'upcoming' },
    { topicId: 'c', status: 'archived' },
  ] as const;
  expect(selectCandidates(rows).map(({ topicId }) => topicId)).toEqual([
    'b',
    'a',
    'c',
  ]);
  expect(
    selectCandidates(
      rows,
      new Map([
        ['a', 0.5],
        ['b', 0.5],
        ['c', 0.4999],
      ]),
    ).map(({ topicId }) => topicId),
  ).toEqual(['a', 'b']);
  expect(selectCandidates(rows, new Map())).toEqual([]);
  expect(
    selectCandidates(
      Array.from({ length: 18 }, (_, i) => ({
        topicId: String(i).padStart(2, '0'),
        status: 'archived',
      })),
    ),
  ).toHaveLength(12);
});

it('requires exactly one validated result for every candidate and citations from rendered input', () => {
  const positive = {
    topicId: a,
    belongs: true,
    reason: 'Rollout',
    supportingMessageIds: [m],
  };
  const negative = {
    topicId: b,
    belongs: false,
    reason: 'Unrelated',
    supportingMessageIds: [],
  };
  const test = (judgments: unknown[]) => {
    const parsed = judgment.safeParse({ judgments });
    return parsed.success && validateJudgments(parsed.data, [a, b], [m]);
  };
  expect(test([positive, negative])).toBe(true);
  expect(test([negative, positive])).toBe(true);
  expect(test([positive])).toBe(false);
  expect(test([positive, positive])).toBe(false);
  expect(test([{ ...positive, supportingMessageIds: [] }, negative])).toBe(
    false,
  );
  expect(test([{ ...positive, supportingMessageIds: [m, m] }, negative])).toBe(
    false,
  );
  expect(test([{ ...positive, supportingMessageIds: [b] }, negative])).toBe(
    false,
  );
});

it('rejects malformed structured output before interpreting citations', () => {
  const item = {
    topicId: a,
    belongs: true,
    reason: 'Rollout',
    supportingMessageIds: [m],
  };
  expect(judgment.safeParse({ judgments: [item] }).success).toBe(true);
  for (const invalid of [
    { judgments: [item], extra: true },
    { judgments: [{ ...item, extra: true }] },
    { judgments: [{ ...item, reason: ' ' }] },
    { judgments: [{ ...item, belongs: 'true' }] },
    { judgments: [{ ...item, supportingMessageIds: ['invented'] }] },
  ])
    expect(judgment.safeParse(invalid).success).toBe(false);
});

it('omits a blank description without omitting the other permitted judge inputs', () => {
  const wire = JSON.parse(
    judgePrompt(
      [
        {
          topic: { topicId: a, name: 'Launch', description: '' },
          names: ['Sam'],
        },
        {
          topic: {
            topicId: b,
            name: 'Docs',
            description: 'Reference material',
          },
          names: [],
        },
      ],
      'Rollout',
      [m],
    )
      .split('\n')
      .at(-1)!,
  );
  expect(wire).toEqual({
    topics: [
      { id: a, name: 'Launch', people: ['Sam'] },
      { id: b, name: 'Docs', description: 'Reference material', people: [] },
    ],
    conversation: 'Rollout',
    messageIds: [m],
  });
});
