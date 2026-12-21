import { classifyDestination } from '@accomplice/markdown';
import { z } from 'zod';

export const nativeId = z
  .string()
  .min(1)
  .max(512)
  .refine((id) =>
    [...id].every((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127),
  );
export const identity = z.strictObject({
  sourceId: nativeId,
  identifier: nativeId,
});
export type RecordIdentity = z.infer<typeof identity>;
export const exactTime = z.string().regex(/^(?:0|[1-9]\d{0,12})\.\d{1,12}$/);
export function compareTime(a: string, b: string): number {
  const [as, af] = a.split('.') as [string, string];
  const [bs, bf] = b.split('.') as [string, string];
  return (
    Math.sign(Number(as) - Number(bs)) ||
    (af.padEnd(12, '0') < bf.padEnd(12, '0')
      ? -1
      : af.padEnd(12, '0') > bf.padEnd(12, '0')
        ? 1
        : 0)
  );
}
const sequence = z.int().positive();
export const sourceVersion = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('snapshot'), sequence }),
  z.strictObject({ kind: z.literal('revision'), revision: exactTime }),
  z.strictObject({ kind: z.literal('immutable') }),
]);
export const messageVersion = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('original'),
    observation: sequence.optional(),
  }),
  z.strictObject({
    kind: z.literal('edited'),
    edited: exactTime,
    observation: sequence.optional(),
  }),
  z.strictObject({
    kind: z.literal('deleted'),
    revision: exactTime.optional(),
  }),
  z.strictObject({
    kind: z.literal('inferred-deleted'),
    observation: sequence,
  }),
]);
export type SourceVersion = z.infer<typeof sourceVersion>;
export type MessageVersion = z.infer<typeof messageVersion>;
const link = z.url({ protocol: /^https?$/ }).max(8192);
const label = z.string().max(65536);
const base = identity.extend({ link: link.nullable(), sourceVersion });
export const placeType = z.enum([
  'channel',
  'private-channel',
  'dm',
  'group-dm',
]);
export const identityOnlyInput = identity.extend({
  identityOnly: z.literal(true),
});
export const accountKind = z.enum(['person', 'bot', 'app', 'unknown']);
export const observationClass = z.enum([
  'directory',
  'account-event',
  'bot-directory',
  'profile',
  'place-discovery',
  'place-event',
  'connector',
]);
export const sourceObservation = z.strictObject({
  sourceId: nativeId,
  observation: observationClass,
  sourceVersion,
});
export type SourceObservation = z.infer<typeof sourceObservation>;
const displaySeed = z.strictObject({
  value: z.string().nullable(),
  observation: sourceObservation,
});
export type DisplaySeed = z.infer<typeof displaySeed>;
const destination = link.refine(
  (value) => classifyDestination(value, 'link').kind === 'external',
);
export const profilePhoto = z
  .string()
  .max(8192)
  .refine((value) => classifyDestination(value, 'image').kind === 'external');
export const accountInput = base.extend({
  link: destination.nullable().optional(),
  observation: observationClass.optional(),
  photo: profilePhoto.nullable().optional(),
  name: label.nullable().optional(),
  handle: label.nullable().optional(),
  kind: z.enum(['person', 'bot', 'app']).optional(),
  deactivated: z.boolean().optional(),
  homeWorkspace: nativeId.nullable().optional(),
});
export const placeInput = base.extend({
  link: destination.nullable().optional(),
  observation: observationClass.optional(),
  type: placeType,
  dmPeer: nativeId.nullable().optional(),
  archived: z.boolean().optional(),
  removed: z.boolean().optional(),
  name: label.nullable().optional(),
});
export const removedPlaceInput = placeInput.omit({ type: true }).extend({
  removed: z.literal(true),
});
export const accountWriteInput = z.union([identityOnlyInput, accountInput]);
export const placeWriteInput = z.union([
  identityOnlyInput,
  placeInput.extend({ externallyShared: z.boolean().optional() }),
  removedPlaceInput,
]);
export const placeAccessInput = z.strictObject({
  place: identity,
  viewer: nativeId,
  visible: z.boolean(),
  sourceVersion,
});
export const mention = z.strictObject({
  kind: z.enum(['user', 'channel', 'user-group']),
  identifier: nativeId,
  label: label.nullable(),
});
export const visibleLink = z.strictObject({
  url: z.url({ protocol: /^(https?|mailto)$/ }).max(8192),
  label: label.nullable(),
  position: z.int().nonnegative(),
});
export const reaction = z.strictObject({
  name: nativeId,
  count: z.int().nonnegative(),
  users: z.array(nativeId).max(2000),
});
export const markup = z.strictObject({
  text: label,
  mentions: z.array(mention).max(2000),
  links: z.array(visibleLink).max(2000),
});
export const recordReferenceInput = z.strictObject({
  position: z.int().nonnegative(),
  namespace: z.enum(['slack', 'linear', 'github', 'amp', 'pylon']),
  identifier: nativeId,
  label: label.nullable(),
  resolution: z.literal('unresolved'),
  nativeEvent: nativeId.nullable(),
});
export const messageInput = base
  .extend({
    sourceVersion: messageVersion,
    // A connector can admit an exact structural identity without an original.
    originalMissing: z.literal(true).optional(),
    place: identity,
    author: identity.nullable().optional(),
    timestamp: exactTime,
    sourceTime: z.int().nonnegative(),
    parent: identity.nullable().optional(),
    markup: markup
      .extend({ references: z.array(recordReferenceInput).max(2000) })
      .optional(),
    reactions: z.array(reaction).max(2000).optional(),
    threadMetadata: z
      .strictObject({
        count: z.int().nonnegative().optional(),
        latest: exactTime.optional(),
      })
      .optional(),
    attachmentNames: z.array(label).max(2000).optional(),
  })
  .refine((m) =>
    [m.place, m.author, m.parent].every((r) => !r || r.sourceId === m.sourceId),
  );
export const recordVisibility = z.strictObject({
  viewer: nativeId,
  place: identity.optional(),
});
export const activityInput = base
  .extend({
    visibility: recordVisibility.optional(),
    affectedKind: z.enum(['account', 'place', 'message', 'work-item']),
    affected: identity,
    actor: identity.nullable(),
    sourceTime: z.int().nonnegative(),
    type: nativeId,
    result: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('membership'),
        joined: z.boolean(),
        member: identity.optional(),
      }),
      z.strictObject({ kind: z.literal('rename'), name: label }),
      z.strictObject({ kind: z.literal('place-state'), archived: z.boolean() }),
      z.strictObject({ kind: z.literal('notice'), text: label }),
      z.strictObject({ kind: z.literal('place-deleted') }),
      z.strictObject({ kind: z.literal('work-item-status'), state: nativeId }),
    ]),
  })
  .refine(
    (event) =>
      event.result.kind !== 'work-item-status' ||
      event.affectedKind === 'work-item',
  );
export const workItemInput = base.extend({
  visibility: recordVisibility.optional(),
  title: label,
  state: nativeId,
  assignee: identity.nullable(),
  requestedActors: z.array(identity).max(2000),
});
const stored = z.strictObject({ id: z.uuid(), materialVersion: sequence });
export const accountRecord = accountInput.omit({ observation: true }).extend({
  kind: accountKind,
  ordered: z.boolean(),
  photo: profilePhoto.nullable(),
  kindObservation: sourceObservation.nullable(),
  nameSeed: displaySeed.nullable(),
  photoSeed: displaySeed.nullable(),
  nameObservation: sourceObservation.nullable(),
  photoObservation: sourceObservation.nullable(),
  destinationObservation: sourceObservation.nullable(),
  name: label.nullable(),
  handle: label.nullable(),
  homeWorkspace: nativeId.nullable(),
  deactivated: z.boolean().nullable(),
  ...stored.shape,
});
export const placeRecord = placeInput.omit({ observation: true }).extend({
  type: z.enum([...placeType.options, 'unknown']),
  ordered: z.boolean(),
  referenceOnly: z.boolean(),
  destinationObservation: sourceObservation.nullable(),
  name: label.nullable(),
  ...stored.shape,
});
export const activityRecord = activityInput.extend(stored.shape);
export const workItemRecord = workItemInput.extend(stored.shape);
export const messageRecord = base.extend({
  ...stored.shape,
  sourceVersion: messageVersion,
  place: identity,
  author: identity.nullable(),
  parent: identity.nullable(),
  timestamp: exactTime,
  sourceTime: z.int().nonnegative(),
  text: label.nullable(),
  mentions: z.array(mention),
  links: z.array(visibleLink),
  reactions: z.array(reaction),
  attachmentNames: z.array(label),
  edited: exactTime.nullable(),
  deleted: z.boolean(),
  observation: sequence.nullable(),
});
export type MessageRecord = z.infer<typeof messageRecord>;

/** Parsed body fields only, never a provider envelope. Text and files are
 * independently optional; connector formatting belongs to the supplied content. */
export type ParsedMessageBody = {
  text?: string;
  files?: unknown;
  [field: string]: unknown;
};

export type EmojiAnchorRequest = { readonly shortcode: string } & (
  | { readonly scope: 'workspace'; readonly workspaceId: string }
  | { readonly scope: 'place' }
);

export type MessageBodyWrite = {
  original: ParsedMessageBody;
  normalize: (
    original: ParsedMessageBody,
    context: {
      messagePermalink: string | null;
      placeId: string;
      externallyShared: boolean | null;
      resolveIdentity: (
        kind: 'account' | 'place',
        identifier: string,
      ) => string;
      resolveEmoji: (request: EmojiAnchorRequest) => string;
    },
  ) => { markdown: string; translation: unknown; context: object };
};

/** Writer-only input. The deferred operation isn't part of the record schema. */
export type MessageWriteInput = z.input<typeof messageInput> & {
  body?: MessageBodyWrite;
};
