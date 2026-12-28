import { expect, test } from 'vitest';
import {
  buildPairPrompt,
  pairAnswer,
  splitAnswer,
  validatePair,
  validateSplit,
  type PromptSide,
} from './prompt.js';

const messages = Array.from({ length: 15 }, (_, i) => ({
  id: 'message-' + i,
  text:
    i === 7
      ? 'a'.repeat(40_000) + 'target:middle-link ' + 'b'.repeat(40_000)
      : 'context #' + i,
}));
const side = (prefix: string): PromptSide => ({
  places: [prefix],
  participants: [],
  start: 0,
  end: 15,
  messages: messages.map((m) => ({ ...m, id: prefix + m.id })),
});

test('reserves a clipped middle witness and target with adjacent context in source order', () => {
  const a = side('A'),
    b = side('B');
  const prompt = buildPairPrompt(
    a,
    b,
    [
      {
        code: 'slack_link',
        left: 'Amessage-7',
        right: 'Bmessage-7',
        marker: 'target:middle-link',
      },
    ],
    850,
  )!;
  expect(prompt).toBeDefined();
  expect([...prompt.left]).toContain('Amessage-7');
  expect([...prompt.right]).toContain('Bmessage-7');
  expect(prompt.input).toMatch(
    /Amessage-6.*\n.*Amessage-7.*target:middle-link.*\n.*Amessage-8/u,
  );
  expect(
    prompt.input.split('SIDE A\n')[1]!.split('\nSIDE B')[0]!.length,
  ).toBeLessThanOrEqual(850);
  expect(
    buildPairPrompt(
      a,
      b,
      [
        {
          code: 'slack_link',
          left: 'Amessage-7',
          right: 'Bmessage-7',
          marker: 'very long'.repeat(200),
        },
      ],
      30,
    ),
  ).toBeUndefined();
});
test('pair and split validation reject foreign, duplicate and wrong-segment citations', () => {
  const relation = {
    relation: 'same',
    confidence: 'low',
  } as const;
  const a = new Set(['A']),
    b = new Set(['B']);
  expect(
    validatePair({ ...relation, supportingMessageIds: ['A', 'B'] }, a, b),
  ).toBe(true);
  expect(
    validatePair({ ...relation, supportingMessageIds: ['A', 'A'] }, a, b),
  ).toBe(false);
  expect(
    validatePair({ ...relation, supportingMessageIds: ['A', 'B', 'C'] }, a, b),
  ).toBe(false);
  expect(
    validateSplit(
      {
        segments: [
          { messageIds: ['1', '3'] },
          {
            messageIds: ['2'],
            relation: 'related',
            supportingMessageIds: ['2'],
          },
        ],
      },
      ['1', '2', '3'],
    ),
  ).toBe(true);
  expect(
    validateSplit(
      {
        segments: [
          { messageIds: ['1'] },
          {
            messageIds: ['2'],
            relation: 'related',
            supportingMessageIds: ['3'],
          },
          {
            messageIds: ['3'],
            relation: 'unrelated',
            supportingMessageIds: [],
          },
        ],
      },
      ['1', '2', '3'],
    ),
  ).toBe(false);
});

test('uses the native Slack permalink to clip the text around a normalized witness', () => {
  const marker = 'test.slack.com/C1/123.456789';
  const url = '/archives/C1/p123456789';
  const left = {
    ...side('A'),
    messages: [
      { id: 'cite', text: 'padding '.repeat(2000) + url + ' continuation' },
    ],
  };
  const right = {
    ...side('B'),
    messages: [{ id: 'target', text: 'The cited message' }],
  };
  const prompt = buildPairPrompt(
    left,
    right,
    [{ code: 'slack_link', left: 'cite', right: 'target', marker }],
    260,
  );
  expect(prompt?.input).toContain(url);
  expect(prompt?.input).not.toContain(marker);
  expect(prompt?.input).toContain('slack_link:1');
  expect(prompt?.witnesses[0]).toMatchObject({
    marker,
    left: 'cite',
    right: 'target',
  });
});

test('only ignored answer fields are stripped at their former positions', () => {
  const pair = {
    relation: 'related',
    confidence: 'low',
    supportingMessageIds: ['a', 'b'],
  };
  expect(pairAnswer.parse({ ...pair, reason: 'retired' })).toEqual(pair);
  expect(
    pairAnswer.safeParse({ ...pair, outcome: 'wrong location' }).success,
  ).toBe(false);
  const split = { segments: [{ messageIds: ['a'] }] };
  expect(
    splitAnswer.parse({
      segments: [{ ...split.segments[0], outcome: 'retired' }],
    }),
  ).toEqual(split);
  expect(
    splitAnswer.safeParse({ ...split, outcome: 'wrong location' }).success,
  ).toBe(false);
  expect(
    splitAnswer.safeParse({
      segments: [{ ...split.segments[0], reason: 'wrong location' }],
    }).success,
  ).toBe(false);
});
