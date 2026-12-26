import { z } from 'zod';
import { displayName } from './display-text.js';
import { viewActionContext, viewDirectory, viewProperty } from './views.js';
import { identifier } from './service.js';

export const marker = z.string().min(1).max(256).brand<'ViewMarker'>();
export const itemRef = z.object({ kind: identifier, id: identifier });
export const fields = z
  .record(z.string(), z.json())
  .refine(
    (value) =>
      value.placeLabel === undefined ||
      displayName.safeParse(value.placeLabel).success,
  );
export const viewRow = z.object({
  itemRef,
  fields,
  occurrenceId: identifier.optional(),
  unread: z.boolean().optional(),
  properties: z.array(viewProperty).optional(),
  action: viewActionContext.optional(),
});
export const viewGroup = z
  .strictObject({
    id: identifier,
    label: z.string().min(1),
    count: z.int().nonnegative(),
    items: z.array(itemRef),
  })
  .refine(({ items, count }) => items.length === count);
export const viewIdParams = z.strictObject({ viewId: identifier });
export const viewSnapshot = z.object({
  viewId: identifier,
  items: z.array(viewRow),
  count: z.int().nonnegative(),
  marker,
  catchingUp: z.boolean().optional(),
  directory: viewDirectory.optional(),
  groups: z.array(viewGroup).optional(),
});
export const streamQuery = z.strictObject({
  views: z
    .string()
    .min(1)
    .refine((value) => {
      const views = value.split(',');
      return (
        new Set(views).size === views.length &&
        views.every((view) => identifier.safeParse(view).success)
      );
    }),
  after: marker.optional(),
});

export const snapshotRequiredReason = z.enum([
  'unknown-database',
  'too-old',
  'ahead-of-head',
  'not-replayable',
  'gap-too-large',
]);
const frame = z.object({ position: z.int().nonnegative() });
const placement = { index: z.int().nonnegative() };
const genericFrames = [
  frame.extend({
    type: z.literal('withdrawn'),
    itemRefs: z.array(itemRef).min(1),
    early: z.boolean(),
  }),
  frame.extend({
    type: z.literal('entered'),
    viewId: identifier,
    itemRef,
    row: viewRow,
    ...placement,
  }),
  frame.extend({ type: z.literal('left'), viewId: identifier, itemRef }),
  frame.extend({
    type: z.literal('moved'),
    viewId: identifier,
    itemRef,
    ...placement,
    fields: fields.optional(),
  }),
  frame.extend({ type: z.literal('property'), itemRef, fields }),
  frame.extend({
    type: z.literal('count'),
    viewId: identifier,
    count: z.int().nonnegative(),
  }),
  frame.extend({ type: z.literal('caught-up'), marker }),
  frame.extend({
    type: z.literal('snapshot-required'),
    reason: snapshotRequiredReason,
  }),
  frame.extend({ type: z.literal('heartbeat') }),
] as const;

// A caller opts into additional frame variants by subscribing to a built-in.
export const legacyStreamEvent = z.discriminatedUnion('type', genericFrames);
export const streamEvent = z.discriminatedUnion('type', [
  ...genericFrames,
  frame.extend({
    type: z.literal('view-entered'),
    viewId: identifier,
    itemRef,
    row: viewRow,
    after: itemRef.nullable(),
  }),
  frame.extend({
    type: z.literal('view-moved'),
    viewId: identifier,
    itemRef,
    after: itemRef.nullable(),
  }),
  frame.extend({
    type: z.literal('view-left'),
    viewId: identifier,
    itemRef,
    reason: z.enum(['opened', 'ordinary']),
  }),
  frame.extend({
    type: z.literal('view-row'),
    viewId: identifier,
    itemRef,
    row: viewRow,
  }),
  frame.extend({
    type: z.literal('view-transition'),
    viewId: identifier,
    itemRef,
    transition: z.enum(['merge', 'split']),
    related: z.array(itemRef).min(1),
  }),
  frame.extend({
    type: z.literal('view-groups'),
    viewId: identifier,
    order: z.array(identifier).nullable(),
    replacements: z.array(viewGroup),
  }),
  frame.extend({ type: z.literal('view-directory'), directory: viewDirectory }),
  frame.extend({
    type: z.literal('preview-content-invalidated'),
    soft: z.literal(true).optional(),
    emojiOnly: z.literal(true).optional(),
  }),
  frame.extend({
    type: z.literal('preview-invalidated'),
    itemRef,
    retired: z.literal(true).optional(),
    purge: z.literal(true).optional(),
  }),
]);

export type ViewMarker = z.infer<typeof marker>;
export type ItemRef = z.infer<typeof itemRef>;
export type ViewRow = z.infer<typeof viewRow>;
export type ViewGroup = z.infer<typeof viewGroup>;
export type ViewSnapshot = z.infer<typeof viewSnapshot>;
export type StreamEvent = z.infer<typeof streamEvent>;
export type SnapshotRequiredReason = z.infer<typeof snapshotRequiredReason>;
