import {
  policySchema,
  type AttentionEffect,
  type AttentionRule,
} from './schema.js';

type AskPredicate = Extract<
  Extract<AttentionRule, { scope: 'ask' }>['trigger'],
  { kind: 'formal' }
>['predicate'];
type ItemPredicate = Extract<
  Extract<AttentionRule, { scope: 'item' }>['trigger'],
  { kind: 'formal' }
>['predicate'];
const formal = <S extends 'ask' | 'item'>(
  scope: S,
  predicate: S extends 'ask' ? AskPredicate : ItemPredicate,
  name: string,
  effect: AttentionEffect,
) => ({
  id: predicate,
  scope,
  name,
  effect,
  trigger: { kind: 'formal', predicate, parameters: {} },
});
const model = (
  scope: 'ask' | 'item',
  id: string,
  name: string,
  description: string,
  effect: AttentionEffect,
) => ({
  id,
  scope,
  name,
  effect,
  trigger: { kind: 'unstructured', description },
});

export const defaultPolicyKey = 'default';
export const defaultPolicy = policySchema.parse({
  version: 1,
  rules: [
    formal('ask', 'manager-asks', 'Manager asks you', {
      attentionSet: 'input',
      importanceRaise: 'high',
    }),
    model(
      'ask',
      'question-back',
      'Question back to you',
      'In a conversation the user is active in, this outstanding ask needs their answer or decision.',
      { attentionSet: 'input' },
    ),
    model(
      'ask',
      'owned-decision',
      'Your decision on something you own',
      'This outstanding ask needs the user to decide or act on work in a topic they own, whether tagged or not.',
      { attentionSet: 'input', importanceRaise: 'high' },
    ),
    formal('item', 'owned-topic', 'Something you own', {
      attentionRaise: 'watch',
      importanceRaise: 'high',
    }),
    formal('item', 'manager-participates', 'Your manager is part of it', {
      importanceRaise: 'high',
    }),
    formal('item', 'direct-mention', 'You were tagged', {
      attentionRaise: 'watch',
    }),
    formal('item', 'own-participation', "You're part of it", {
      attentionRaise: 'watch',
      importanceRaise: 'medium',
    }),
    formal('item', 'person-direct-message', 'A message from a person', {
      attentionRaise: 'watch',
    }),
    formal('item', 'important-place', 'Important place', {
      importanceShift: 1,
    }),
    model(
      'ask',
      'social-ask',
      'Social or low-stakes ask',
      'This ask is social, optional, or needs only an acknowledgement.',
      { attentionCap: 'watch' },
    ),
    formal('ask', 'automated-request', 'Automated request', {
      attentionSet: 'watch',
      attentionCap: 'watch',
    }),
    model(
      'item',
      'someone-else',
      'Someone else has it',
      'Another person answered or explicitly took on a request involving the user and no ask of the user remains.',
      { attentionCap: 'watch', importanceShift: -1 },
    ),
    model(
      'item',
      'fyi',
      'FYI to you',
      'The user was tagged or sent something clearly for information, and no ask of the user remains.',
      { attentionCap: 'watch' },
    ),
    formal('item', 'automated-notification', 'Automated notification', {
      attentionCap: 'none',
      importanceSet: 'low',
    }),
  ],
});
