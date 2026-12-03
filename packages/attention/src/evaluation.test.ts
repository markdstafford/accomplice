import { expect, test } from 'vitest';
import { adaptReview, evaluateDefaults } from './evaluation.js';
import { evaluateCase, type EvaluationCall } from './evaluation-model.js';

const review = {
  cases: [
    { id: 'case-a', signals: { messages: [], asks: [], topics: [] } },
    {
      id: 'case-b',
      signals: {
        messages: [{ id: 'm', text: 'PRIVATE SENTINEL', actor: null }],
        asks: [],
        topics: [],
      },
    },
    { id: 'unlabeled', signals: { messages: [] } },
    { id: 'broken', signals: { messages: 5 } },
  ],
};
const answers = {
  'case-a': { attention: 'nothing', importance: 'low' },
  'case-b': { attention: 'attention', importance: 'normal' },
  'not-found': { attention: 'none', importance: 'high' },
  malformed: { attention: 'unknown' },
};

test('normalizes answers and reports dimension counts and text-free disagreements', () => {
  const report = evaluateDefaults(adaptReview(review, answers));
  expect(report).toMatchObject({
    mode: 'formal-only',
    attention: { agreed: 1, scored: 2, confusion: { watch: { none: 1 } } },
    importance: { agreed: 1, scored: 2, confusion: { medium: { low: 1 } } },
    skipped: {
      missingLabel: 1,
      invalidCase: 1,
      missingCase: 1,
      invalidLabel: 1,
    },
    missing: ['conversations.json', 'attention_policy.json'],
    disagreements: [
      {
        caseId: 'case-b',
        expected: { importance: 'medium', attention: 'watch' },
      },
    ],
  });
  expect(JSON.stringify(report)).not.toContain('PRIVATE SENTINEL');
  expect(
    evaluateDefaults(adaptReview(review, answers), new Map()).coverage,
  ).toEqual({ eligible: 2, scored: 0 });
});

test('cached decisions are validated and fenced by case inputs and route identity', async () => {
  const input = adaptReview(review, answers);
  let calls = 0;
  let route = 'revision-1';
  const broker: EvaluationCall = {
    identity: () => route,
    async run(_task, prompt, schema, validate) {
      calls++;
      const recipe = JSON.parse(prompt.split('\n').at(-1)!) as {
        rules: { id: string; askIds: Array<string | null> }[];
      };
      const parsed = schema.parse({
        decisions: recipe.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched: false,
            messageIds: [],
          })),
        ),
      });
      return validate(parsed) ? parsed : undefined;
    },
  };
  const cache = {};
  const topics = async () => [];
  const entry = input.cases[0]!;
  const first = await evaluateCase(entry, broker, topics, cache);
  expect(first).toBeTruthy();
  expect(await evaluateCase(entry, broker, topics, cache)).toEqual(first);
  expect(calls).toBe(1);
  route = 'revision-2';
  await evaluateCase(entry, broker, topics, cache);
  expect(calls).toBe(2);
  await evaluateCase(
    { ...entry, signals: { ...entry.signals, manager: 'new' } },
    broker,
    topics,
    cache,
  );
  expect(calls).toBe(3);
});

test('a failed rules call keeps validated inputs for a later run', async () => {
  const input = adaptReview(
    { cases: [{ id: 'retry', signals: { messages: [] } }] },
    {
      retry: { attention: 'nothing', importance: 'low' },
    },
  );
  const stages: string[] = [];
  const broker: EvaluationCall = {
    identity: () => 'configured',
    async run(_task, prompt, schema, validate) {
      if (prompt.startsWith('Task asks')) {
        stages.push('asks');
        const value = schema.parse({ outstanding: [], handled: [] });
        return validate(value) ? value : undefined;
      }
      stages.push('rules');
    },
  };
  const cache = {};
  const topics = async () => [];
  expect(await evaluateCase(input.cases[0]!, broker, topics, cache)).toBeNull();
  expect(await evaluateCase(input.cases[0]!, broker, topics, cache)).toBeNull();
  expect(stages).toEqual(['asks', 'rules', 'rules']);
});
