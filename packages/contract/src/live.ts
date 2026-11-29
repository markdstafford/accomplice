import { z } from 'zod';
import { identifier } from './service.js';

export const marker = z.string().min(1).max(256).brand<'ViewMarker'>();
export const itemRef = z.object({ kind: identifier, id: identifier });
export const fields = z.record(z.string(), z.json());
export const viewRow = z.object({ itemRef, fields });
export const viewIdParams = z.strictObject({ viewId: identifier });
export const viewSnapshot = z.object({
  viewId: identifier,
  items: z.array(viewRow),
  count: z.int().nonnegative(),
  marker,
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
export const streamEvent = z.discriminatedUnion('type', [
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
]);

export type ViewMarker = z.infer<typeof marker>;
export type ItemRef = z.infer<typeof itemRef>;
export type ViewRow = z.infer<typeof viewRow>;
export type ViewSnapshot = z.infer<typeof viewSnapshot>;
export type StreamEvent = z.infer<typeof streamEvent>;
export type SnapshotRequiredReason = z.infer<typeof snapshotRequiredReason>;
