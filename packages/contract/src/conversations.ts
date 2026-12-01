import { z } from 'zod';

const address = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const messageId = z.uuid();
const time = z.int().nonnegative();
const text = z.string().min(1);
const sourceTime = z.string().regex(/^(?:0|[1-9]\d{0,12})\.\d{1,12}$/);
export const conversationParams = z.strictObject({ address });
export const conversationQuery = z.strictObject({
  properties: z.literal('generated').optional(),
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
  task: 'conversation-properties' | 'conversation-summary',
) =>
  z.strictObject({
    origin: z.literal('model'),
    task: z.literal(task),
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
  task: 'conversation-properties' | 'conversation-summary',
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
    modelSet(generatedText, modelValue('conversation-summary')),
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
/** Either row is possible in the catalog; the request selects the strict decoder. */
export const conversationCatalogResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row: z.union([row, generatedRow]) }),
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
