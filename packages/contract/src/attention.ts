import { z } from 'zod';
import { topicWeight } from './topics.js';
import { outstandingAsk } from './conversations.js';

const id = z.string().min(1);
export const attentionValue = z.enum(['none', 'watch', 'input']);
export const attentionImportance = z.enum(['low', 'medium', 'high']);
export const attentionEffect = z
  .strictObject({
    attentionSet: attentionValue.optional(),
    attentionRaise: attentionValue.optional(),
    attentionCap: attentionValue.optional(),
    importanceSet: attentionImportance.optional(),
    importanceRaise: attentionImportance.optional(),
    importanceShift: z.union([z.literal(-1), z.literal(1)]).optional(),
  })
  .refine((effect) =>
    Object.values(effect).some((value) => value !== undefined),
  );

const askPredicates = ['manager-asks', 'automated-request'] as const;
const itemPredicates = [
  'owned-topic',
  'manager-participates',
  'direct-mention',
  'own-participation',
  'person-direct-message',
  'important-place',
  'automated-notification',
] as const;
const rule = { id, name: id, effect: attentionEffect };
const unstructured = z.strictObject({
  kind: z.literal('unstructured'),
  description: id,
});
const trigger = <const T extends readonly [string, ...string[]]>(ids: T) =>
  z.union([
    unstructured,
    z.strictObject({
      kind: z.literal('formal'),
      predicate: z.enum(ids),
      parameters: z.strictObject({}),
    }),
  ]);
export const attentionRule = z.discriminatedUnion('scope', [
  z.strictObject({
    ...rule,
    scope: z.literal('ask'),
    trigger: trigger(askPredicates),
  }),
  z.strictObject({
    ...rule,
    scope: z.literal('item'),
    trigger: trigger(itemPredicates),
  }),
]);
export const attentionPolicy = z
  .strictObject({
    version: z.int().positive(),
    rules: z.array(attentionRule),
  })
  .refine(
    ({ rules }) => new Set(rules.map(({ id }) => id)).size === rules.length,
  );

export const attentionEvidence = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ask'), id }),
  z.strictObject({ kind: z.literal('message'), id }),
  z.strictObject({ kind: z.literal('activity'), id }),
  z.strictObject({ kind: z.literal('place'), id }),
  z.strictObject({
    kind: z.literal('topic'),
    id,
    relationship: z.enum(['owner', 'contributor', 'follower']),
    weight: topicWeight,
  }),
  z.strictObject({
    kind: z.literal('participant'),
    id,
    label: z.enum(['manager', 'person', 'bot', 'agent', 'self']),
  }),
  z.strictObject({
    kind: z.literal('collection'),
    collection: z.enum(['asks', 'topics', 'actors']),
    revision: z.int().nonnegative(),
  }),
]);
const outcome = z.enum(['applied', 'overridden', 'capped']);
export const attentionMatch = z.strictObject({
  ruleId: id,
  name: id,
  scope: z.enum(['ask', 'item']),
  askId: id.nullable(),
  effect: attentionEffect,
  status: outcome,
  outcomes: z.partialRecord(
    z.enum([
      'attentionSet',
      'attentionRaise',
      'attentionCap',
      'importanceSet',
      'importanceRaise',
      'importanceShift',
    ]),
    outcome,
  ),
  evidence: z.array(attentionEvidence),
});
export const attentionModelReadiness = z.enum([
  'checking',
  'waiting for AI setup',
  'ready',
]);
export const attentionWhy = z.strictObject({
  matches: z.array(attentionMatch),
  corrections: z.null(),
  checking: z.boolean(),
  model: z.array(
    z.strictObject({ ruleId: id, state: attentionModelReadiness }),
  ),
});
const summary = { itemId: id, topAsk: outstandingAsk.nullable() };
const computed = {
  ...summary,
  state: z.enum(['set', 'stale']),
  attention: attentionValue,
  importance: attentionImportance,
  headline: id,
  checking: z.boolean(),
};
export const itemAttention = z.discriminatedUnion('state', [
  z.strictObject({
    ...summary,
    state: z.literal('pending'),
    checking: z.literal(false),
  }),
  z.strictObject({ ...computed, why: attentionWhy }),
]);
export const attentionTodo = z.strictObject({
  items: z.array(
    z.strictObject({
      ...computed,
      attention: z.literal('input'),
      oldestAskSince: z.int().nonnegative().nullable(),
    }),
  ),
});
export const attentionParams = z.strictObject({
  id: z.string().regex(/^r-[A-Za-z0-9_-]{43}$/),
});
export const attentionQuery = z.strictObject({});

export type AttentionValue = z.infer<typeof attentionValue>;
export type AttentionImportance = z.infer<typeof attentionImportance>;
export type AttentionEffect = z.infer<typeof attentionEffect>;
export type AttentionRule = z.infer<typeof attentionRule>;
export type AttentionPolicy = z.infer<typeof attentionPolicy>;
export type AttentionEvidence = z.infer<typeof attentionEvidence>;
export type AttentionMatch = z.infer<typeof attentionMatch>;
export type AttentionWhy = z.infer<typeof attentionWhy>;
export type ItemAttention = z.infer<typeof itemAttention>;
export type AttentionTodo = z.infer<typeof attentionTodo>;

const scopeVersion = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const actionId = z.uuid();
export const attentionChoiceKind = z.enum(['done', 'mute']);
const choice = z.strictObject({ kind: attentionChoiceKind, actionId });
const reason = z.strictObject({
  ...choice.shape,
  effect: z.enum(['suppressed', 'breakthrough']),
});
const choiceState = {
  scopeVersion,
  activeChoice: choice.nullable(),
  suppressed: z.boolean(),
  breakthrough: z.literal('muted · asked you').nullable(),
  partsMarkedEarlier: z
    .literal('parts marked done or muted earlier')
    .nullable(),
  lastOpenedAt: z.int().nonnegative().nullable(),
};
export const extendedItemAttention = z.discriminatedUnion('state', [
  z.strictObject({
    ...summary,
    ...choiceState,
    state: z.literal('pending'),
    checking: z.literal(false),
    attention: z.literal('none').nullable(),
    why: z.strictObject({ choice: reason }).nullable(),
  }),
  z.strictObject({
    ...computed,
    ...choiceState,
    why: attentionWhy.extend({
      choice: reason.nullable(),
      importanceMatches: z.array(attentionMatch).nullable(),
    }),
  }),
]);
export const attentionDetailQuery = z.strictObject({
  includeChoiceState: z.literal('true').optional(),
});
const via = z.enum(['keyboard', 'preview', 'row_menu']).optional();
export const attentionChoiceBody = z.strictObject({ scopeVersion, via });
export const attentionUndoBody = z.strictObject({ via });
export const attentionUndoParams = z.strictObject({ actionId });
export const attentionOpenBody = z.discriminatedUnion('reason', [
  z.strictObject({ scopeVersion, reason: z.literal('opened') }),
  z.strictObject({
    scopeVersion,
    reason: z.literal('dwell'),
    dwellMs: z.int().nonnegative(),
  }),
]);
export const attentionActionResult = z.strictObject({
  actionId,
  items: z.array(extendedItemAttention).min(1),
});
export const serviceSettings = z.strictObject({
  openDwellThresholdMs: z.int().nonnegative(),
});

export type ExtendedItemAttention = z.infer<typeof extendedItemAttention>;
export type AttentionActionResult = z.infer<typeof attentionActionResult>;
export type AttentionChoiceKind = z.infer<typeof attentionChoiceKind>;
