import { describe, expect, test } from 'vitest';
import { combine } from './combine.js';
import { evaluateFormal } from './formal/index.js';
import { defaultPolicy as policy } from './default-policy.js';
import { policySchema } from './schema.js';
import { decisionsSchema } from './unstructured/schema.js';
import {
  askSetBasis,
  captureAskBases,
  fingerprint,
  matchesFingerprint,
  modelMatches,
  recipeInput,
  validMatrix,
  witnesses,
} from './unstructured/recipe.js';
import {
  ask,
  cases,
  match,
  msg,
  owned,
  peer,
  signals,
} from '../../test/fixtures/walkthroughs.js';

describe('default policy walkthroughs', () => {
  test.each(cases)('$title', ({ input, model, expected, names }) => {
    const occurrences = [...evaluateFormal(policy, input), ...model];
    const result = combine(policy, occurrences);
    expect([result.attention, result.importance, result.headline]).toEqual(
      expected,
    );
    if (names) expect(result.matches.map(({ name }) => name)).toEqual(names);
    // Check all cyclic rotations in both directions, including evidence order.
    for (let i = 0; i < occurrences.length; i++) {
      const rotated = [...occurrences.slice(i), ...occurrences.slice(0, i)];
      expect(combine(policy, rotated)).toEqual(result);
      expect(
        combine(
          policy,
          rotated
            .reverse()
            .map((m) => ({ ...m, evidence: m.evidence.slice().reverse() })),
        ),
      ).toEqual(result);
    }
  });
});

test('shipped policy parses all 14 default rows in concept-table order', () => {
  const parsed = policySchema.parse(policy);
  expect(parsed.version).toBe(1);
  expect(
    parsed.rules.map(({ id, name, scope, trigger, effect }) => [
      id,
      name,
      scope,
      trigger.kind,
      effect,
    ]),
  ).toEqual([
    [
      'manager-asks',
      'Manager asks you',
      'ask',
      'formal',
      { attentionSet: 'input', importanceRaise: 'high' },
    ],
    [
      'question-back',
      'Question back to you',
      'ask',
      'unstructured',
      { attentionSet: 'input' },
    ],
    [
      'owned-decision',
      'Your decision on something you own',
      'ask',
      'unstructured',
      { attentionSet: 'input', importanceRaise: 'high' },
    ],
    [
      'owned-topic',
      'Something you own',
      'item',
      'formal',
      { attentionRaise: 'watch', importanceRaise: 'high' },
    ],
    [
      'manager-participates',
      'Your manager is part of it',
      'item',
      'formal',
      { importanceRaise: 'high' },
    ],
    [
      'direct-mention',
      'You were tagged',
      'item',
      'formal',
      { attentionRaise: 'watch' },
    ],
    [
      'own-participation',
      "You're part of it",
      'item',
      'formal',
      { attentionRaise: 'watch', importanceRaise: 'medium' },
    ],
    [
      'person-direct-message',
      'A message from a person',
      'item',
      'formal',
      { attentionRaise: 'watch' },
    ],
    [
      'important-place',
      'Important place',
      'item',
      'formal',
      { importanceShift: 1 },
    ],
    [
      'social-ask',
      'Social or low-stakes ask',
      'ask',
      'unstructured',
      { attentionCap: 'watch' },
    ],
    [
      'automated-request',
      'Automated request',
      'ask',
      'formal',
      { attentionSet: 'watch', attentionCap: 'watch' },
    ],
    [
      'someone-else',
      'Someone else has it',
      'item',
      'unstructured',
      { attentionCap: 'watch', importanceShift: -1 },
    ],
    ['fyi', 'FYI to you', 'item', 'unstructured', { attentionCap: 'watch' }],
    [
      'automated-notification',
      'Automated notification',
      'item',
      'formal',
      { attentionCap: 'none', importanceSet: 'low' },
    ],
  ]);
});

test('accepts a rule with an attention raise and cap together', () => {
  const effect = { attentionRaise: 'input', attentionCap: 'watch' };
  const parsed = policySchema.parse({
    version: 1,
    rules: [{ ...policy.rules[0], effect }],
  });
  expect(parsed.rules[0]?.effect).toEqual(effect);
});

test('rejects duplicate IDs, invalid scope or parameters, and empty or invalid effects', () => {
  const rule = policy.rules[0]!;
  for (const rules of [
    [rule, rule],
    [{ ...rule, effect: {} }],
    [{ ...rule, effect: { attentionRaise: 'urgent' } }],
    [{ ...rule, effect: { importanceShift: 2 } }],
    [{ ...rule, scope: 'item' }],
    [{ ...rule, trigger: { ...rule.trigger, parameters: { invented: true } } }],
  ])
    expect(policySchema.safeParse({ version: 1, rules }).success).toBe(false);
  expect(() =>
    combine(policy, [
      match('owned-decision', 'a'),
      match('owned-decision', 'a'),
    ]),
  ).toThrow();
});

test('tracks per-effect outcomes; offsetting shifts do not decide importance', () => {
  const result = combine(policy, [
    match('manager-asks', 'a'),
    match('social-ask', 'a'),
    match('important-place'),
    match('someone-else'),
  ]);
  expect(result.importance).toBe('high');
  expect(result.matches[0]).toMatchObject({
    status: 'capped',
    outcomes: { attentionSet: 'capped', importanceRaise: 'applied' },
  });
  expect(
    result.matches.find(({ ruleId }) => ruleId === 'important-place')?.status,
  ).toBe('overridden');
  expect(
    result.matches.find(({ ruleId }) => ruleId === 'someone-else')?.status,
  ).toBe('overridden');
});

test('pending and settled-empty topics share an attention input without expiring old results', () => {
  const route = 'fixture-route';
  const pending = signals({ topics: null });
  const empty = signals({ topics: [] });
  const known = signals({ topics: [owned] });
  const input = recipeInput(policy, pending);
  expect(input).toEqual(recipeInput(policy, empty));
  expect(input.topics).toEqual([]);
  const saved = [input, { ...input, topics: null }].map((basis) =>
    fingerprint(policy, route, basis),
  );
  for (const result of saved) {
    expect(matchesFingerprint(policy, route, pending, result)).toBe(true);
    expect(matchesFingerprint(policy, route, empty, result)).toBe(true);
    expect(matchesFingerprint(policy, route, known, result)).toBe(false);
    expect(matchesFingerprint(policy, 'other-route', empty, result)).toBe(
      false,
    );
  }
});

test('model matrices reject missing or duplicate pairs and old ask or message bases cannot be reused', () => {
  const base = signals({
    messages: [msg(peer)],
    asks: [ask('a')],
    topics: [owned],
  });
  const input = recipeInput(policy, base);
  const output = decisionsSchema.parse({
    decisions: input.rules.flatMap(({ id, askIds }) =>
      askIds.map((askId) => ({
        ruleId: id,
        askId,
        matched: true,
        messageIds: ['message'],
      })),
    ),
  });
  expect(validMatrix(output, input)).toBe(true);
  expect(validMatrix({ decisions: output.decisions.slice(1) }, input)).toBe(
    false,
  );
  expect(
    validMatrix(
      { decisions: [...output.decisions, output.decisions[0]!] },
      input,
    ),
  ).toBe(false);
  const proof = {
    askSet: askSetBasis(base),
    askBases: captureAskBases(base),
    witnesses: witnesses(base),
  };
  expect(modelMatches(output, proof, base)).toHaveLength(3);
  expect(
    modelMatches(output, proof, { ...base, asks: [ask('other')] }),
  ).toEqual([]);
  expect(
    modelMatches(output, proof, {
      ...base,
      messages: [{ ...base.messages[0]!, normalizedMarkdown: 'Changed' }],
    }),
  ).toEqual([]);
});

test('rules send normalized excerpts and reject unknown or duplicate decision and witness IDs', () => {
  const base = signals({
    messages: [
      {
        ...msg(peer),
        text: 'LEGACY SENTINEL',
        normalizedMarkdown: 'Normalized question',
      },
      {
        ...msg(peer),
        id: 'blank',
        text: 'LEGACY SENTINEL',
        normalizedMarkdown: '',
      },
    ],
    asks: [ask('a')],
  });
  const input = recipeInput(policy, base);
  expect(JSON.stringify(input)).not.toContain('LEGACY SENTINEL');
  expect(input.messages.map(({ text }) => text)).toEqual([
    'Normalized question',
    null,
  ]);
  const matrix = {
    decisions: input.rules.flatMap(({ id, askIds }) =>
      askIds.map((askId) => ({
        ruleId: id,
        askId,
        matched: false,
        messageIds: ['message'],
      })),
    ),
  };
  expect(validMatrix(matrix, input)).toBe(true);
  for (const ids of [['blank'], ['unknown'], ['message', 'message']])
    expect(
      validMatrix(
        {
          decisions: [
            { ...matrix.decisions[0]!, messageIds: ids },
            ...matrix.decisions.slice(1),
          ],
        },
        input,
      ),
    ).toBe(false);
  expect(
    validMatrix(
      { decisions: [...matrix.decisions, matrix.decisions[0]!] },
      input,
    ),
  ).toBe(false);
  expect(
    validMatrix(
      {
        decisions: [
          { ...matrix.decisions[0]!, ruleId: 'unknown' },
          ...matrix.decisions.slice(1),
        ],
      },
      input,
    ),
  ).toBe(false);
});
