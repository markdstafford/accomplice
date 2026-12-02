import { describe, expect, test } from 'vitest';
import { combine } from './combine.js';
import { evaluateFormal } from './formal/index.js';
import { defaultPolicy as policy } from './default-policy.js';
import { policySchema } from './schema.js';
import { decisionsSchema } from './unstructured/schema.js';
import {
  askSetBasis,
  captureAskBases,
  modelMatches,
  recipeInput,
  validMatrix,
  witnesses,
} from './unstructured/recipe.js';
import type { ItemSignals } from '../signals/types.js';
import {
  ask,
  bot,
  cases,
  dm,
  manager,
  match,
  msg,
  owned,
  peer,
  self,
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

test('validates policy uniqueness, scope, trigger parameters, and nonempty effects', () => {
  expect(policy.rules).toHaveLength(14);
  const rule = policy.rules[0]!;
  for (const rules of [
    [rule, rule],
    [{ ...rule, effect: {} }],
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

test('only actual contributors count for automated notification', () => {
  const check = (input: ItemSignals) =>
    evaluateFormal(policy, input).find(
      (m) => m.ruleId === 'automated-notification',
    );
  const partial = { messages: [msg(bot, dm)] };
  expect(check(signals(partial))?.evidence).toEqual(
    expect.arrayContaining([
      { kind: 'participant', id: bot.id, label: 'bot' },
      { kind: 'collection', collection: 'asks', revision: 1 },
    ]),
  );
  expect(check(signals(partial))?.evidence).not.toContainEqual(
    expect.objectContaining({ id: self.id }),
  );
  for (const patch of [
    { messages: [] },
    { activities: [{ id: 'human', actor: self, addedViewer: false }] },
    { messages: [msg(bot), msg(null)] },
    { asks: null },
    { topics: null },
    { topics: [owned] },
  ])
    expect(check(signals({ ...partial, ...patch }))).toBeUndefined();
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
      messages: [{ ...base.messages[0]!, text: 'Changed' }],
    }),
  ).toEqual([]);
});

test('a linked membership activity can establish manager participation but passive membership cannot', () => {
  const positive = evaluateFormal(
    policy,
    signals({
      activities: [{ id: 'membership', actor: manager, addedViewer: true }],
    }),
  );
  expect(positive).toEqual([
    {
      ruleId: 'manager-participates',
      askId: null,
      evidence: [
        { kind: 'activity', id: 'membership' },
        { kind: 'participant', id: manager.id, label: 'manager' },
      ],
    },
  ]);
  expect(
    evaluateFormal(
      policy,
      signals({
        activities: [{ id: 'membership', actor: manager, addedViewer: false }],
      }),
    ),
  ).toEqual([]);
});
