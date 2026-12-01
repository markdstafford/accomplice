import { z } from 'zod';

const address = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const messageId = z.uuid();
const time = z.int().nonnegative();
const text = z.string().min(1);
const sourceTime = z.string().regex(/^(?:0|[1-9]\d{0,12})\.\d{1,12}$/);
export const conversationParams = z.strictObject({ address });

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
const row = z
  .strictObject({
    address,
    properties: z.strictObject({
      places: references('source-place'),
      participants: references('participant'),
      startedAt: set(time),
      lastActivityAt: set(time),
      messageCount: set(z.int().positive()),
    }),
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

export const conversationResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('row'), row }),
  z.strictObject({
    kind: z.literal('choices'),
    choices: z.array(summary).min(2),
  }),
]);
export const conversationNotFound = z.strictObject({
  kind: z.literal('not_found'),
});
export type ConversationResponse = z.infer<typeof conversationResponse>;
