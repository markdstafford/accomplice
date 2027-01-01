import { z } from 'zod';
import { displayName, plainDisplayText } from './display-text.js';
import { extendedItemAttention } from './attention.js';
import { conversationAsks } from './conversations.js';
import { identifier } from './service.js';

export const builtinViewKey = z.enum(['todo', 'catch-up', 'all']);
const propertyName = z.string().regex(/^[a-z][A-Za-z0-9_-]{0,63}$/);
const ref = z.strictObject({ kind: identifier, id: identifier });
const operand = z.union([
  z.string().max(128),
  z.number(),
  z.boolean(),
  z.strictObject({ itemKind: identifier, itemId: identifier }),
]);
export const condition = z.strictObject({
  property: propertyName,
  operator: z.enum([
    'is',
    'isNot',
    'contains',
    'notContains',
    'before',
    'after',
    'between',
    'empty',
    'notEmpty',
  ]),
  operands: z.array(operand).max(2),
});
export const viewFilter = z.strictObject({
  match: z.enum(['allOf', 'anyOf']),
  conditions: z.array(condition).min(1).max(32),
});
export const sortKey = z.strictObject({
  property: propertyName,
  direction: z.enum(['asc', 'desc']),
});
const properties = z.array(propertyName).max(32);
export const defaultPreviewWidth = 0.44;
export const defaultPreviewDetails = [
  'whyHeadline',
  'places',
  'participants',
  'topics',
] as const;
const viewShape = z.strictObject({
  id: identifier,
  ownerId: identifier,
  itemKind: identifier,
  name: z.string().trim().min(1).max(128),
  filter: viewFilter.optional(),
  sort: z.array(sortKey).max(32),
  group: propertyName.optional(),
  hideEmptyGroups: z.boolean().optional(),
  rowProperties: properties,
  pinnedPreviewProperties: properties,
  previewFold: z.int().min(0).max(32).optional(),
  pinned: z.boolean(),
  shipped: z.boolean(),
  previewWidth: z.number().gt(0).lt(1).optional(),
});
export const viewDefinition = viewShape.refine(
  ({ previewFold, pinnedPreviewProperties }) =>
    previewFold === undefined || previewFold <= pinnedPreviewProperties.length,
  { path: ['previewFold'], message: 'Details divider is outside the order' },
);
export const viewPatch = viewShape
  .pick({
    sort: true,
    rowProperties: true,
    pinnedPreviewProperties: true,
    previewFold: true,
    previewWidth: true,
    hideEmptyGroups: true,
    pinned: true,
  })
  .extend({ group: propertyName.nullable() })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined));
export const viewPropertyCapability = z.strictObject({
  property: propertyName,
  label: z.string(),
  kind: z.enum([
    'text',
    'flag',
    'number',
    'date',
    'choice',
    'labels',
    'reference',
    'structured',
  ]),
  sortable: z.boolean(),
  groupable: z.boolean(),
  choices: z.array(z.string()).optional(),
});
export const viewCounts = z
  .strictObject({ unread: z.int().nonnegative(), total: z.int().nonnegative() })
  .refine(({ unread, total }) => unread <= total);
export const viewDirectoryEntry = z.strictObject({
  key: builtinViewKey,
  definition: viewDefinition,
  catalog: z.array(viewPropertyCapability),
  counts: viewCounts,
});
export const viewDirectory = z.strictObject({
  views: z.array(viewDirectoryEntry),
});
// Presentation metadata is plain wording, not a property value or reference.
const summarySegments = new Intl.Segmenter();
const fallbackText = plainDisplayText(128_000).optional();
export const displayLabels = z.strictObject({
  names: z.array(displayName).min(1).max(2),
  more: z.int().nonnegative(),
});
export const viewProperty = z
  .discriminatedUnion('state', [
    z.strictObject({
      property: propertyName,
      state: z.literal('pending'),
      fallbackText,
    }),
    z.strictObject({
      property: propertyName,
      state: z.literal('empty'),
      stale: z.boolean(),
      fallbackText,
    }),
    z.strictObject({
      property: propertyName,
      state: z.literal('set'),
      stale: z.boolean(),
      value: z.json(),
      displayLabels: displayLabels.optional(),
      fallbackText,
    }),
  ])
  .refine(
    (record) =>
      (record.fallbackText === undefined ||
        (record.property === 'summary' &&
          [...summarySegments.segment(record.fallbackText)].length <= 160)) &&
      (record.state !== 'set' ||
        record.displayLabels === undefined ||
        ['places', 'participants', 'topics'].includes(record.property)),
  );
export const viewActionContext = extendedItemAttention.options[0]
  .pick({
    scopeVersion: true,
    activeChoice: true,
  })
  .extend({ checking: z.boolean() });
export const previewParams = z.strictObject({ id: identifier });
export const previewQuery = z.strictObject({ view: identifier });
export const emojiRequestLimit = 8 * 1024;
export const emojiBatchBytes = 512 * 1024;
export const emojiPreviewBytes = 4 * 1024 * 1024;
export const emojiPreviewVersions = 32;
const emojiEntry = z.strictObject({
  messageId: identifier,
  emojiId: identifier,
  version: z.int().positive(),
});
export const emojiDescriptor = emojiEntry.extend({
  shortcode: z.string().regex(/^:[A-Za-z0-9_+-]{1,512}:$/),
  encodedBytes: z
    .int()
    .positive()
    .max(256 * 1024),
  animated: z.boolean(),
});
export const previewEmojiInput = z.strictObject({
  entries: z
    .array(emojiEntry)
    .min(1)
    .max(8)
    .refine(
      (entries) =>
        new Set(
          entries.map(({ messageId, emojiId, version }) =>
            JSON.stringify([messageId, emojiId, version]),
          ),
        ).size === entries.length,
    ),
});
export const previewEmojiOutput = z.strictObject({
  pictures: z
    .array(
      emojiEntry.extend({
        mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif']),
        originalBase64: z.base64().min(4).max(174764),
        stillBase64: z.base64().min(4).max(174764).optional(),
      }),
    )
    .max(8),
});
export type EmojiDescriptor = z.infer<typeof emojiDescriptor>;
export type PreviewEmojiInput = z.infer<typeof previewEmojiInput>;
export type PreviewEmojiOutput = z.infer<typeof previewEmojiOutput>;
const sourceUrl = z.url({ protocol: /^https$/ });
export const previewPlace = z
  .strictObject({
    key: identifier,
    name: z.string().min(1),
    sourceKind: identifier,
    openable: z.boolean(),
    openUrl: sourceUrl.nullable(),
  })
  .refine(({ openable, openUrl }) => openable === (openUrl !== null));
export const previewBody = z.strictObject({
  itemRef: ref,
  marker: z.string().min(1).max(256).brand<'ViewMarker'>(),
  title: z.string(),
  place: z.string().nullable(),
  pins: z.array(viewProperty),
  places: z.array(previewPlace),
  emoji: z.array(emojiDescriptor).optional(),
  messages: z.array(
    z.strictObject({
      id: identifier,
      text: z.string(),
      at: z.number(),
      author: z.string().nullable(),
      authorKey: identifier.nullable(),
      placeKey: identifier.nullable(),
      originalUrl: sourceUrl.nullable(),
      resolvedMarkdown: z.string().nullable().optional(),
    }),
  ),
  asks: conversationAsks.nullable(),
  attention: extendedItemAttention.nullable(),
  links: z.array(
    z.strictObject({ label: z.string(), url: z.url({ protocol: /^https$/ }) }),
  ),
});
export type ViewDefinition = z.infer<typeof viewDefinition>;
export type ViewPatch = z.infer<typeof viewPatch>;
export type BuiltinViewKey = z.infer<typeof builtinViewKey>;
export type ViewDirectory = z.infer<typeof viewDirectory>;
export type ViewProperty = z.infer<typeof viewProperty>;
export type ViewPreset = z.infer<typeof viewDirectoryEntry>;
export type ItemPreview = z.infer<typeof previewBody>;
export type PreviewPlace = z.infer<typeof previewPlace>;
