import { expect, test, vi } from 'vitest';
import { groupingComparison } from './comparison.js';
import { normalizeGroupingArchive } from './evaluation.js';

const side = {
  id: 'synthetic-channel-side',
  title: 'Plan a garden party',
  place: 'community',
  started: '2026-01-01T00:00:00.000Z',
  last: '2026-01-01T00:01:00.000Z',
  participants: ['Casey'],
  message_count: 2,
  excerpt: ['Send invitations', 'Invitations sent'],
};
const entry = {
  id: 'synthetic-case',
  a: side,
  b: side,
  cos: 0.97,
  gap_h: 0.1,
  decisions: {},
};

test('normalizes legacy sides without rearranging excerpts and identifies missing evidence', () => {
  const [item] = normalizeGroupingArchive([entry], { [entry.id]: 'same' });
  expect(item).toMatchObject({
    id: entry.id,
    expected: 'same',
    cohort: 'owner',
  });
  expect(item?.input.left.messages.map(({ text }) => text)).toEqual([
    side.title + '\n' + side.excerpt[0],
    side.excerpt[1],
  ]);
  expect(() =>
    normalizeGroupingArchive([
      {
        ...entry,
        a: { ...side, started: undefined },
      },
    ]),
  ).toThrow(/synthetic-case, a.started/u);
});

function joins() {
  return normalizeGroupingArchive(
    Array.from({ length: 15 }, (_, i) => ({
      ...entry,
      id: String(i),
    })),
  );
}

test('caps both versions and all repairs; separates shape and citation failures', async () => {
  const comparison = groupingComparison(joins(), 3, 152);
  expect(comparison.counts).toEqual({
    join: 90,
    split: 24,
    repair: 38,
    ceiling: 152,
  });
  expect(() => groupingComparison(joins(), 3, 153)).toThrow();
  const send = vi.fn(
    async (
      turn: Parameters<Parameters<typeof comparison.run>[0]>[0],
      repair: boolean,
    ) => {
      if (!repair) return turn.parse('{}');
      const old = turn.prompt.startsWith('grouping-pair:v2');
      return turn.parse(
        JSON.stringify({
          relation: 'same',
          confidence: 'high',
          supportingMessageIds: ['outside'],
          ...(old && { reason: 'Baseline' }),
        }),
      );
    },
  );
  const report = await comparison.run(send);
  expect(report.possible).toBe(152);
  expect(send).toHaveBeenCalledTimes(152);
  expect(report.rows).toHaveLength(114);
  expect(report.rows[0]).toMatchObject({
    first: { kind: 'shape' },
    repair: { kind: 'citations' },
  });
  expect(report.rows[1]).toMatchObject({ first: { kind: 'shape' } });
  expect(report.rows[1]?.repair).toBeUndefined();
});

test('stops at a smaller handoff cap or the first daily hold', async () => {
  const capped = await groupingComparison(joins(), 3, 2).run(async () => ({
    kind: 'shape',
  }));
  expect(capped).toMatchObject({ possible: 2, stop: 'cap' });
  const held = await groupingComparison(joins(), 3, 152).run(
    async () => 'held_daily_limit',
  );
  expect(held).toMatchObject({ possible: 1, stop: 'daily-limit' });
});

test('compares the private archive shape with the same messages in both prompts', async () => {
  const cases = Array.from({ length: 15 }, (_, i) => {
    const archivedSide = (who: string) => ({
      ...side,
      id: 'side-' + who,
      participants: [who],
      excerpt: [
        { iso: side.started, text: 'Send invitations', who },
        { iso: side.last, text: 'Invitations sent', who },
      ],
    });
    return {
      ...entry,
      id: 'case-' + i,
      a: archivedSide('Casey'),
      b: archivedSide('Avery'),
      shared_refs: [],
      decisions: { structure: false, embedding: true },
      model_relation: 'related',
      model_reason: 'Synthetic reason',
    };
  });
  const labels = { _note: 'Invented for the comparison.', 'case-0': 'same' };
  const normalized = normalizeGroupingArchive({ cases }, labels);
  expect(normalized[0]).toMatchObject({ expected: 'same', cohort: 'owner' });
  expect(normalized[0]?.input.left.messages).toEqual([
    {
      id: 'left-1',
      text: 'Send invitations',
      participant: 'Casey',
      time: Date.parse(side.started),
    },
    {
      id: 'left-2',
      text: 'Invitations sent',
      participant: 'Casey',
      time: Date.parse(side.last),
    },
  ]);
  expect(() =>
    normalizeGroupingArchive(cases, { ...labels, 'case-0': 'unknown' }),
  ).toThrow('grouping_labels.json');
  expect(() =>
    normalizeGroupingArchive(cases, { ...labels, 'not-a-case': 'same' }),
  ).toThrow('grouping_labels.json');
  const comparison = groupingComparison(normalized, 3, 152);
  expect(comparison.counts).toEqual({
    join: 90,
    split: 24,
    repair: 38,
    ceiling: 152,
  });
  const prompts: string[] = [];
  await comparison.run(async ({ prompt }) => {
    prompts.push(prompt);
    return 'failed';
  });
  const messages = (prompt: string) =>
    prompt.split('\n').filter((line) => line.includes('"participant":"Casey"'));
  const firstOld = prompts.find((prompt) =>
    prompt.startsWith('grouping-pair:v2'),
  )!;
  const firstNew = prompts.find((prompt) =>
    prompt.startsWith('grouping-pair:v3'),
  )!;
  expect(messages(firstOld)).not.toHaveLength(0);
  expect(messages(firstOld)).toEqual(messages(firstNew));
});
