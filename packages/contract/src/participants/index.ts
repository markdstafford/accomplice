import { z } from 'zod';

export const participantKind = z.enum(['person', 'bot', 'agent', 'unknown']);
export const participantLabel = z.enum([
  'manager',
  'report',
  'peer',
  'team',
  'vip',
  'external',
]);
export const participantImportance = z.enum(['low', 'medium', 'high']);
const id = z.uuid();
const time = z.int();
export const participantParams = z.strictObject({ participantId: id });
export const accountParticipantParams = z.strictObject({ accountId: id });
export const participantLabelParams = participantParams.extend({
  label: participantLabel,
});
export const participantChoiceParams = participantParams.extend({
  choiceId: id,
});
export const participantRevision = z.strictObject({ membershipRevision: id });
export const participantLabelBody = participantRevision.extend({
  present: z.boolean(),
});
export const participantImportanceBody = participantRevision.extend({
  value: participantImportance.nullable(),
});
export const participantQuery = z.strictObject({
  after: z
    .string()
    .regex(/^[A-Za-z0-9_-]{40,256}$/)
    .optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/)
    .optional(),
});
export const participantListQuery = participantQuery.extend({
  picker: z.literal('profile').optional(),
  search: z.string().trim().max(128).optional(),
});
export const managerFieldLabel = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .transform((value) => value.toLowerCase())
  .nullable();

const account = z.strictObject({
  id,
  sourceId: z.string().min(1),
  name: z.string().nullable(),
  handle: z.string().nullable(),
});
const operation = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('label-add'),
    label: participantLabel,
  }),
  z.strictObject({
    operation: z.literal('label-remove'),
    label: participantLabel,
  }),
  z.strictObject({
    operation: z.literal('importance-set'),
    value: participantImportance,
  }),
  z.strictObject({ operation: z.literal('importance-clear') }),
]);
export const participantChoice = z.strictObject({
  id,
  at: time,
  choice: operation,
  destinations: z.array(id).min(2),
});
const labelSupport = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workspace'),
    accountId: id,
    workspaceId: z.string(),
    viewerWorkspaceId: z.string(),
  }),
  z.strictObject({
    kind: z.literal('directory'),
    accounts: z.array(id).min(1),
    observedAt: time,
  }),
  z.strictObject({
    kind: z.literal('vip-list'),
    accountId: id,
    observedAt: time,
  }),
  z.strictObject({ kind: z.literal('inference'), rule: z.string() }),
  z.strictObject({ kind: z.literal('choice'), at: time }),
]);
export const participantRelationship = z.strictObject({
  label: participantLabel,
  origin: z.enum(['source', 'inference', 'user']),
  support: z.array(labelSupport).min(1),
});
const ruleWhy = z.strictObject({
  kind: z.literal('rule'),
  revision: z.string(),
  start: participantImportance,
  startingLabels: z.array(participantLabel),
  eligible: z.int().nonnegative(),
  answered: z.int().nonnegative(),
  medianMs: z.number().nonnegative().nullable(),
  from: time,
  through: time,
  horizonMs: z.int().positive(),
  minimum: z.int().positive(),
  upRate: z.number(),
  downRate: z.number(),
  upMedianMs: z.int().positive(),
  downMedianMs: z.int().positive(),
  result: participantImportance,
  selfBehaviorExcluded: z.boolean(),
  movement: z.int(),
});
const setting = z.strictObject({
  value: participantImportance,
  accounts: z.array(id).min(1),
  at: time,
});
const userWhy = z.strictObject({
  kind: z.literal('user'),
  reason: z.literal('set by you'),
  winner: setting,
  competing: z.array(setting),
});
const importanceValue = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({
    state: z.literal('set'),
    value: participantImportance,
    why: z.discriminatedUnion('kind', [ruleWhy, userWhy]),
  }),
]);
export const participant = z.strictObject({
  id,
  membershipRevision: id,
  name: z.string(),
  kind: participantKind,
  self: z.boolean(),
  inactive: z.boolean(),
  accounts: z.array(account).min(1),
  judgments: z
    .strictObject({
      labels: z.array(participantRelationship),
      importance: z.strictObject({
        computed: importanceValue,
        effective: importanceValue,
      }),
      needsAssignment: z.array(participantChoice),
    })
    .optional(),
});
export const participantDetail = participant.extend({
  joins: z.array(
    z.strictObject({
      accounts: z.tuple([id, id]),
      proof: z.enum(['mapping', 'actor-key', 'email']),
    }),
  ),
});
export const participantIdentity = participantDetail.pick({
  name: true,
  kind: true,
  accounts: true,
});
export const participantPage = z.strictObject({
  participants: z.array(participant),
  nextCursor: z.string().nullable(),
});
export type Participant = z.infer<typeof participant>;
export type ParticipantDetail = z.infer<typeof participantDetail>;
export type ParticipantIdentity = z.infer<typeof participantIdentity>;
export type ParticipantRelationship = z.infer<typeof participantRelationship>;
export type ParticipantImportanceValue = z.infer<typeof importanceValue>;
