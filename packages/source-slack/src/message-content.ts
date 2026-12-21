import { z } from 'zod';

// Catch new fields at the leaf. Keep array positions so table columns and
// evidence paths do not move when a child is malformed.
// Expose decoded types at these seams rather than instantiating nested Zod
// wrappers again for every history, reply and live envelope consumer.
const optional = <T extends z.ZodType>(
  schema: T,
): z.ZodOptional<z.ZodType<z.output<T> | undefined>> => {
  const tolerant: z.ZodType<z.output<T> | undefined> = schema
    .optional()
    .catch(undefined);
  return tolerant.optional();
};
const items = <T extends z.ZodType>(
  schema: T,
  max: number,
): z.ZodOptional<z.ZodType<(z.output<T> | null)[] | undefined>> => {
  const bounded: z.ZodType<(z.output<T> | null)[] | undefined> = z.preprocess(
    (value) =>
      Array.isArray(value) && value.length <= max ? value : undefined,
    z.array(schema.nullable().catch(null)).optional(),
  );
  return bounded.optional();
};
const wording = z.string().max(65536);
const address = z.string().max(8192);
const identifier = z.string().regex(/^[A-Z][A-Z0-9]{0,63}$/);
const fileId = z.string().regex(/^F[A-Z0-9]{1,63}$/);

const textObject = z.object({
  type: z.enum(['plain_text', 'mrkdwn']),
  text: optional(wording),
});
export type SlackTextObject = z.output<typeof textObject>;

const style = optional(
  z.object({
    bold: optional(z.boolean()),
    italic: optional(z.boolean()),
    strike: optional(z.boolean()),
    code: optional(z.boolean()),
  }),
);
const inline = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: optional(wording), style }),
  z.object({
    type: z.literal('link'),
    url: optional(address),
    text: optional(wording),
    style,
  }),
  z.object({ type: z.literal('user'), user_id: optional(identifier), style }),
  z.object({
    type: z.literal('channel'),
    channel_id: optional(identifier),
    style,
  }),
  z.object({ type: z.literal('usergroup'), style }),
  z.object({
    type: z.literal('broadcast'),
    range: optional(z.enum(['here', 'channel', 'everyone'])),
    style,
  }),
  z.object({
    type: z.literal('emoji'),
    name: optional(z.string().max(512)),
    unicode: optional(z.string().max(512)),
    skin_tone: z.int().min(2).max(6).nullable().catch(null).optional(),
    style,
  }),
  z.object({ type: z.literal('date'), fallback: optional(wording), style }),
]);
export type SlackRichInline = z.output<typeof inline>;

const inlineElements = { elements: items(inline, 2000) };
const section = z.object({
  type: z.literal('rich_text_section'),
  ...inlineElements,
});
const richElements = items(
  z.discriminatedUnion('type', [
    section,
    z.object({ type: z.literal('rich_text_quote'), ...inlineElements }),
    z.object({ type: z.literal('rich_text_preformatted'), ...inlineElements }),
    z.object({
      type: z.literal('rich_text_list'),
      style: optional(z.enum(['bullet', 'ordered'])),
      indent: optional(z.int().nonnegative().max(64)),
      offset: optional(z.int().nonnegative().max(999999998)),
      elements: items(section, 2000),
    }),
  ]),
  2000,
);

const tableRows = items(
  items(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('raw_text'), text: optional(wording) }),
      z.object({ type: z.literal('rich_text'), elements: richElements }),
    ]),
    20,
  ),
  100,
);

const image = {
  alt_text: optional(wording),
  image_url: optional(address),
  slack_file: optional(
    z.object({ id: optional(fileId), url: optional(address) }),
  ),
};
const blockType = z.string().min(1).max(64);
const contextElements = items(
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('mrkdwn'), text: optional(wording) }),
    z.object({ type: z.literal('plain_text'), text: optional(wording) }),
    z.object({ type: z.literal('image'), ...image }),
  ]),
  10,
);
const supportedBlocks = z.discriminatedUnion('type', [
  z.object({ type: z.literal('rich_text'), elements: richElements }),
  z.object({
    type: z.literal('section'),
    text: optional(textObject),
    fields: items(textObject, 10),
  }),
  z.object({
    type: z.literal('header'),
    text: optional(
      z.object({ type: z.literal('plain_text'), text: optional(wording) }),
    ),
  }),
  z.object({ type: z.literal('context'), elements: contextElements }),
  z.object({ type: z.literal('image'), ...image, title: optional(textObject) }),
  z.object({ type: z.literal('table'), rows: tableRows }),
  z.object({ type: z.literal('markdown'), text: optional(wording) }),
  z.object({
    type: z.literal('video'),
    title: optional(textObject),
    description: optional(textObject),
  }),
]);
export type SlackSupportedBlock = z.output<typeof supportedBlocks>;
export type SlackRichElements = z.output<typeof richElements>;

// Keep only Slack's type, not arbitrary fields on unknown blocks. A file
// block's external_id identifies an embed, not a label or a Slack file ID.
type SlackBlock = SlackSupportedBlock | { type: string };
export type SlackBlocks = (SlackBlock | null)[];
const block: z.ZodType<SlackBlock> = supportedBlocks.or(
  z.object({ type: blockType }),
);
const blocks: z.ZodOptional<z.ZodType<SlackBlocks | undefined>> = items(
  block,
  100,
);

const attachment = z.object({
  title: optional(wording),
  text: optional(wording),
  fallback: optional(wording),
  title_link: optional(address),
  from_url: optional(address),
  original_url: optional(address),
  mrkdwn_in: items(z.enum(['pretext', 'text', 'fields']), 3),
  blocks,
});

type SlackAttachment = z.output<typeof attachment>;
export type SlackAttachments = (SlackAttachment | null)[];
export const slackContentFields: {
  blocks: typeof blocks;
  attachments: z.ZodOptional<z.ZodType<SlackAttachments | undefined>>;
} = {
  blocks,
  attachments: items(attachment, 100),
};

export const slackFileContent = {
  id: optional(fileId),
  title: optional(wording),
  permalink: optional(address),
  url_private: optional(address),
};
