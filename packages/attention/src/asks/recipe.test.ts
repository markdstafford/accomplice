import { expect, test } from 'vitest';
import {
  checkSchema,
  generationSchema,
  validateResult,
  type RecipeInput,
} from './recipe.js';

const id = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const message = (n: number, author: number, text: string, own = false) => ({
  id: id(n),
  version: 1,
  at: n,
  author: id(author),
  participantKind: 'person',
  own,
  deleted: false,
  text,
});
const base: RecipeInput = {
  self: id(10),
  accounts: ['own-account'],
  manager: id(11),
  triggeringReply: id(2),
  messages: [
    message(1, 11, 'Can you pick a date and send the invite?'),
    message(2, 10, 'Tuesday', true),
    message(3, 12, 'I will send it'),
    { ...message(4, 10, ''), deleted: true, text: null },
  ],
  prior: [
    {
      id: id(21),
      kind: 'decision',
      askerId: id(11),
      since: 1,
      introducingMessageId: id(1),
      status: 'outstanding',
      text: 'Choose a date',
      handlingNeedsReview: false,
    },
  ],
};
const candidate = {
  kind: 'decision',
  askerId: id(11),
  introducingMessageId: id(1),
  supportingMessageIds: [],
  text: 'Choose a date',
  existingAskId: id(21),
} as const;
const ranked = (entries: unknown[], handled: unknown[] = []) =>
  generationSchema.parse({ outstanding: entries, handled });
const decision = (reason: string, witnesses: string[], askId = id(21)) => ({
  status: 'handled',
  reason,
  witnessMessageIds: witnesses,
  askId,
});
const checked = (...decisions: unknown[]) => checkSchema.parse({ decisions });

test('explicit accounting, multiple requests from one introduction, and stable identity claims', () => {
  expect(
    validateResult(
      'generate',
      base,
      ranked([
        candidate,
        {
          ...candidate,
          kind: 'action',
          text: 'Send the invite',
          existingAskId: null,
        },
      ]),
    ),
  ).toBe(true);
  for (const invalid of [
    ranked([]),
    ranked([candidate, candidate]),
    ranked([{ ...candidate, existingAskId: id(199) }]),
    ranked([{ ...candidate, introducingMessageId: id(3) }]),
    ranked([{ ...candidate, askerId: id(12) }]),
    ranked([{ ...candidate, supportingMessageIds: [id(42)] }]),
    ranked([{ ...candidate, supportingMessageIds: [id(4)] }]),
    ranked(
      [candidate],
      [{ askId: id(21), reason: 'moot', witnessMessageIds: [id(3)] }],
    ),
  ])
    expect(validateResult('generate', base, invalid)).toBe(false);
  expect(
    generationSchema.safeParse({
      outstanding: [{ ...candidate, text: '  ' }],
      handled: [],
    }).success,
  ).toBe(false);
});

test('check has one decision per outstanding identity and verifies witness authorship', () => {
  const kept = { status: 'kept', askId: id(21) };
  expect(validateResult('check', base, checked(kept))).toBe(true);
  for (const [reason, witness] of [
    ['answered-by-user', id(2)],
    ['answered-by-other', id(3)],
    ['taken-on-by-other', id(3)],
    ['moot', id(3)],
  ] as const)
    expect(
      validateResult('check', base, checked(decision(reason, [witness]))),
    ).toBe(true);
  for (const invalid of [
    checked(),
    checked(kept, kept),
    checked({ ...kept, askId: id(88) }),
    checked(decision('answered-by-user', [id(3)])),
    checked(decision('answered-by-other', [id(2)])),
    checked(decision('taken-on-by-other', [id(2)])),
    checked(decision('moot', [id(4)])),
  ])
    expect(validateResult('check', base, invalid)).toBe(false);
  expect(
    checkSchema.safeParse({ decisions: [decision('moot', [])] }).success,
  ).toBe(false);
});

test('a reminder with the same request cannot claim a second identity', () => {
  const input = {
    ...base,
    messages: [...base.messages, message(5, 11, 'Any update?')],
  };
  expect(
    validateResult(
      'generate',
      input,
      ranked([
        candidate,
        {
          ...candidate,
          introducingMessageId: id(5),
          existingAskId: null,
          text: 'Choose  a date',
        },
      ]),
    ),
  ).toBe(false);
  expect(
    validateResult(
      'generate',
      input,
      ranked([{ ...candidate, supportingMessageIds: [id(5)] }]),
    ),
  ).toBe(true);
});

test('a handled ask with missing or edited witnesses must be reassessed by normal generation', () => {
  const changed: RecipeInput = {
    ...base,
    prior: base.prior.map((ask) => ({
      ...ask,
      status: 'handled',
      handlingNeedsReview: true,
    })),
  };
  expect(validateResult('generate', changed, ranked([]))).toBe(false);
  expect(validateResult('generate', changed, ranked([candidate]))).toBe(false);
  expect(
    validateResult(
      'generate',
      changed,
      ranked([{ ...candidate, supportingMessageIds: [id(1)] }]),
    ),
  ).toBe(true);
  expect(
    validateResult(
      'check',
      changed,
      checked({ status: 'kept', askId: id(21) }),
    ),
  ).toBe(false);
});
