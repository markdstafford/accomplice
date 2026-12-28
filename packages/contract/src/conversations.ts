import { z } from 'zod';

const address = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const messageId = z.uuid();
const time = z.int().nonnegative();
const text = z.string().min(1);
const sourceTime = z.string().regex(/^(?:0|[1-9]\d{0,12})\.\d{1,12}$/);
export const conversationParams = z.strictObject({ address });
export const conversationQuery = z.strictObject({
  properties: z
    .enum([
      'generated',
      'lifecycle',
      'generated,lifecycle',
      'asks',
      'generated,asks',
      'lifecycle,asks',
      'generated,lifecycle,asks',
    ])
    .optional(),
});

const evidence = z.strictObject({
  materialRef: text,
  observedVersion: time,
  accessEpoch: time,
  sourceGateGeneration: time.optional(),
  visibilityEpoch: time.optional(),
});
const propertyEvidence = evidence.extend({
  role: z.enum(['direct', 'inherited-access', 'withdrawn-hint']),
  contentVersion: time.nullable(),
});
const provenance = z.strictObject({
  origin: z.literal('rule'),
  details: z.strictObject({ ruleId: text, ruleVersion: time }),
  support: z.array(propertyEvidence).min(1),
});
const fresh = { provenance, stale: z.literal(false) };
const set = <T extends z.ZodType>(value: T) =>
  z.strictObject({ ...fresh, state: z.literal('set'), value });
const references = (itemKind: 'source-place' | 'participant') =>
  z.discriminatedUnion('state', [
    z.strictObject({ ...fresh, state: z.literal('empty') }),
    set(
      z
        .array(
          z.strictObject({ itemKind: z.literal(itemKind), itemId: messageId }),
        )
        .min(1),
    ),
  ]);
const message = z.discriminatedUnion('deleted', [
  z.strictObject({
    id: messageId,
    sourceTime,
    deleted: z.literal(true),
    text: z.null(),
  }),
  z.strictObject({
    id: messageId,
    sourceTime,
    deleted: z.literal(false),
    text: z.string().nullable(),
  }),
]);
const support = z.array(evidence).min(1);
const ruleProperties = z.strictObject({
  places: references('source-place'),
  participants: references('participant'),
  startedAt: set(time),
  lastActivityAt: set(time),
  messageCount: set(z.int().positive()),
});

const modelProvenance = (
  task:
    | 'conversation-properties'
    | readonly ['conversation-properties', 'conversation-summary'],
) =>
  z.strictObject({
    origin: z.literal('model'),
    task: typeof task === 'string' ? z.literal(task) : z.enum(task),
    provider: text,
    model: text,
    profileId: text,
    profileRevision: time,
    promptVersion: z.int().positive(),
    computedAt: time,
    messagesRead: z
      .array(z.strictObject({ id: messageId, version: time }))
      .min(1),
    support: z
      .array(
        z.strictObject({
          kind: z.enum(['message', 'place', 'participant', 'evidence']),
          id: text,
          version: time,
        }),
      )
      .min(1),
  });
const pending = z.strictObject({
  state: z.literal('pending'),
  stale: z.literal(false),
});
const modelValue = (
  task:
    | 'conversation-properties'
    | readonly ['conversation-properties', 'conversation-summary'],
) => ({ provenance: modelProvenance(task), stale: z.boolean() });
const generatedText = text.refine((value) => value.trim().length > 0);
const modelSet = <T extends z.ZodType>(
  value: T,
  task = modelValue('conversation-properties'),
) => z.strictObject({ ...task, state: z.literal('set'), value });
const modelEmpty = z.strictObject({
  ...modelValue('conversation-properties'),
  state: z.literal('empty'),
});
const generatedProperties = ruleProperties.extend({
  title: z.discriminatedUnion('state', [pending, modelSet(generatedText)]),
  summary: z.discriminatedUnion('state', [
    pending,
    modelSet(
      generatedText,
      modelValue(['conversation-properties', 'conversation-summary']),
    ),
  ]),
  state: z.discriminatedUnion('state', [pending, modelSet(generatedText)]),
  mover: z.discriminatedUnion('state', [
    pending,
    modelEmpty,
    modelSet(
      z
        .array(
          z.strictObject({
            itemKind: z.literal('participant'),
            itemId: messageId,
          }),
        )
        .min(1),
    ),
  ]),
  outcome: z.discriminatedUnion('state', [
    pending,
    modelEmpty,
    modelSet(generatedText),
  ]),
  progress: z.discriminatedUnion('state', [
    pending,
    modelEmpty,
    modelSet(generatedText),
  ]),
});

export type ConversationSelector = z.infer<
  typeof conversationQuery
>['properties'];
const lifecycleProvenance = z.strictObject({
  origin: z.literal('rule'),
  ruleId: text,
  ruleVersion: time,
  computedAt: time,
  valueVersion: time,
});
const lifecycleFreshness = {
  provenance: lifecycleProvenance,
  stale: z.boolean(),
};
const lifecycleSet = <T extends z.ZodType>(value: T) =>
  z.strictObject({ state: z.literal('set'), value, ...lifecycleFreshness });
const lifecycleProperties = {
  outcomeStatus: z.discriminatedUnion('state', [
    pending,
    lifecycleSet(z.enum(['unachieved', 'achieved', 'abandoned'])).extend({
      explanation: z.strictObject({
        evidenceVersion: time,
        verdict: z.enum([
          'achieved',
          'abandoned',
          'unachieved_again',
          'unsettled',
        ]),
        witnesses: z
          .array(
            z.strictObject({
              kind: z.enum(['message', 'activity']),
              id: messageId,
            }),
          )
          .max(8),
      }),
    }),
  ]),
  lifecycleState: z.discriminatedUnion('state', [
    pending,
    lifecycleSet(z.enum(['active', 'inactive', 'complete'])),
  ]),
  lastQualifyingActivityAt: z.discriminatedUnion('state', [
    pending,
    lifecycleSet(time),
    z.strictObject({ state: z.literal('empty'), ...lifecycleFreshness }),
  ]),
  fidelity: z
    .union([
      pending,
      lifecycleSet(z.enum(['full', 'summarized'])),
      lifecycleSet(z.literal('partial')).extend({
        missingOriginals: z
          .array(
            z.strictObject({
              id: text,
              reason: z.enum(['deleted', 'not_visible', 'unknown']),
            }),
          )
          .min(1),
      }),
    ])
    .optional(),
};

export const askKind = z.enum(['answer', 'decision', 'action']);
export const askHandledReason = z.enum([
  'answered-by-user',
  'answered-by-other',
  'taken-on-by-other',
  'moot',
]);
export type AskKind = z.infer<typeof askKind>;
export type AskHandledReason = z.infer<typeof askHandledReason>;
const askFields = {
  id: text,
  kind: askKind,
  asker: z.strictObject({
    itemKind: z.literal('participant'),
    itemId: messageId,
  }),
  since: time,
  text: generatedText,
  restored: z.boolean(),
  mergeOrigin: z.boolean(),
};
export const outstandingAsk = z.strictObject({
  ...askFields,
  status: z.literal('outstanding'),
});
export const handledAsk = z.strictObject({
  ...askFields,
  status: z.literal('handled'),
  handledReason: askHandledReason,
});
export const ask = z.discriminatedUnion('status', [outstandingAsk, handledAsk]);
export const conversationAsks = z.discriminatedUnion('state', [
  pending.extend({ checking: z.literal(false) }),
  z.strictObject({
    state: z.literal('empty'),
    stale: z.boolean(),
    checking: z.literal(false),
    handled: z.array(handledAsk),
  }),
  z
    .strictObject({
      state: z.literal('set'),
      stale: z.boolean(),
      checking: z.boolean(),
      value: z.array(outstandingAsk).min(1),
      headlineAskId: text,
      handled: z.array(handledAsk),
    })
    .refine(({ value, headlineAskId }) => value[0]?.id === headlineAskId),
]);
export type Ask = z.infer<typeof ask>;
export type ConversationAsks = z.infer<typeof conversationAsks>;

const row = z
  .strictObject({
    address,
    properties: ruleProperties,
    visibleMessageIds: z.array(messageId).min(1),
    messages: z.array(message).min(1),
    links: z.array(
      z.strictObject({
        kind: z.enum(['related', 'mentioned_in']),
        address,
        support,
      }),
    ),
    mergeExplanations: z.array(z.strictObject({ support })),
  })
  .refine(
    ({ messages, visibleMessageIds }) =>
      messages.length === visibleMessageIds.length &&
      new Set(visibleMessageIds).size === visibleMessageIds.length &&
      messages.every(({ id }, index) => id === visibleMessageIds[index]),
  );
const summary = z.strictObject({
  address,
  startedAt: time,
  lastActivityAt: time,
  messageCount: z.int().positive(),
});

const choices = z.strictObject({
  kind: z.literal('choices'),
  choices: z.array(summary).min(2),
});
const generatedRow = row.safeExtend({ properties: generatedProperties });
export const conversationResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row }),
  choices,
]);
export const conversationGeneratedResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: generatedRow }),
  choices,
]);
const lifecycleRow = row.safeExtend({
  properties: ruleProperties.extend(lifecycleProperties),
});
const combinedRow = row.safeExtend({
  properties: generatedProperties.extend(lifecycleProperties),
});
export const conversationLifecycleResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: lifecycleRow }),
  choices,
]);
export const conversationCombinedResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: combinedRow }),
  choices,
]);
const asksProperties = { asks: conversationAsks };
const asksRow = row.safeExtend({
  properties: ruleProperties.extend(asksProperties),
});
const generatedAsksRow = row.safeExtend({
  properties: generatedProperties.extend(asksProperties),
});
const lifecycleAsksRow = row.safeExtend({
  properties: ruleProperties.extend(lifecycleProperties).extend(asksProperties),
});
const combinedAsksRow = row.safeExtend({
  properties: generatedProperties
    .extend(lifecycleProperties)
    .extend(asksProperties),
});
export const conversationAsksResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: asksRow }),
  choices,
]);
export const conversationGeneratedAsksResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: generatedAsksRow }),
  choices,
]);
export const conversationLifecycleAsksResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: lifecycleAsksRow }),
  choices,
]);
export const conversationCombinedAsksResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: combinedAsksRow }),
  choices,
]);
export interface ConversationAsksResponses {
  asks: z.infer<typeof conversationAsksResponse>;
  'generated,asks': z.infer<typeof conversationGeneratedAsksResponse>;
  'lifecycle,asks': z.infer<typeof conversationLifecycleAsksResponse>;
  'generated,lifecycle,asks': z.infer<typeof conversationCombinedAsksResponse>;
}
export function conversationResponseFor(selector: ConversationSelector) {
  switch (selector) {
    case 'asks':
      return conversationAsksResponse;
    case 'generated,asks':
      return conversationGeneratedAsksResponse;
    case 'lifecycle,asks':
      return conversationLifecycleAsksResponse;
    case 'generated,lifecycle,asks':
      return conversationCombinedAsksResponse;
    case 'generated':
      return conversationGeneratedResponse;
    case 'lifecycle':
      return conversationLifecycleResponse;
    case 'generated,lifecycle':
      return conversationCombinedResponse;
    default:
      return conversationResponse;
  }
}
export type ConversationLifecycleResponse = z.infer<
  typeof conversationLifecycleResponse
>;
export type ConversationCombinedResponse = z.infer<
  typeof conversationCombinedResponse
>;
/** The request selects one strict decoder from this OpenAPI catalog. */
export const conversationCatalogResponse = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('row'),
    row: z.union([
      row,
      generatedRow,
      lifecycleRow,
      combinedRow,
      asksRow,
      generatedAsksRow,
      lifecycleAsksRow,
      combinedAsksRow,
    ]),
  }),
  choices,
]);
export const conversationNotFound = z.strictObject({
  kind: z.literal('not_found'),
});
export type ConversationResponse = z.infer<typeof conversationResponse>;
export type ConversationGeneratedResponse = z.infer<
  typeof conversationGeneratedResponse
>;
export type ConversationNotFound = z.infer<typeof conversationNotFound>;
