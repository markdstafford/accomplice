import {
  classifyDestination,
  createTrustedReference,
  referenceNode,
  writeMarkdown,
  type ReferenceTarget,
  type TrustedReference,
} from '@accomplice/markdown';
import type { EmojiAnchorRequest } from '@accomplice/sources';
import type {
  SlackRichElements,
  SlackRichInline,
  SlackSupportedBlock,
  SlackTextObject,
} from '../message-content.js';
import type { SlackMessageBody } from '../read.js';
import {
  appendInline,
  decodeSlack,
  decorate,
  literal,
  normalizeLines,
  paragraph,
  readMrkdwn,
  text,
  visible,
  type Block,
  type Inline,
  type Range,
} from './mrkdwn.js';

type IdentityKind = 'account' | 'place';
export interface SlackTranslationContext {
  readonly sourceId: string;
  /** Verified auth.test team_id (not a domain or Enterprise Grid org). */
  readonly workspaceId: string | null;
  readonly placeId: string;
  readonly messagePermalink?: string | null;
  readonly place?: { readonly is_ext_shared?: boolean | null | undefined };
  /** The caller binds this lookup to sourceId, not to the workspace catalog. */
  readonly resolveIdentity: (
    kind: IdentityKind,
    slackId: string,
  ) => string | null | undefined;
  /** The caller binds place scope to the accepted source and place. */
  readonly resolveEmoji: (
    request: EmojiAnchorRequest,
  ) => string | null | undefined;
}

type Path = readonly (string | number)[];
interface SourceLocation {
  readonly path: Path;
  readonly range?: Range;
}
type Occurrence = SourceLocation &
  (
    | {
        readonly kind: IdentityKind;
        readonly nativeId: string;
        readonly target?: ReferenceTarget;
      }
    | {
        readonly kind: 'emoji';
        readonly shortcode: string;
        readonly target?: ReferenceTarget;
      }
    | {
        readonly kind: 'image' | 'file' | 'card';
        readonly fileId?: string;
        readonly destination?: string;
        readonly destinationKind?: 'direct' | 'containing-message';
      }
  );
interface BlockOutcome {
  readonly path: Path;
  readonly type: string;
  readonly outcome: 'simplified' | 'omitted';
}
export interface SlackTranslationEvidence {
  readonly representation: 'blocks' | 'text' | 'attachments' | 'empty';
  readonly occurrences: readonly Occurrence[];
  readonly blocks: readonly BlockOutcome[];
}

type OrdinaryLink = SourceLocation & {
  kind: 'ordinary-link';
  destination: string;
};
type Draft = {
  tokens: TrustedReference[];
  occurrences: (Occurrence | OrdinaryLink)[];
};
const draft = (): Draft => ({ tokens: [], occurrences: [] });
const meaningful = (value: string | undefined) =>
  value?.trim() ? value : undefined;
const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ');
const fileName = (file: File | undefined) =>
  meaningful(file?.name) ?? meaningful(file?.title);

function external(raw: string | undefined | null, https = false) {
  if (!raw) return undefined;
  const result = classifyDestination(
    decodeSlack(raw),
    https ? 'image' : 'link',
  );
  return result.kind === 'external' ? result.destination : undefined;
}

function link(label: string, url: string): Inline {
  return { type: 'link', url, children: [text(singleLine(label))] };
}

function ordinary(
  state: Draft,
  raw: string | undefined,
  supplied: string | undefined,
  at: SourceLocation,
): Inline[] {
  const url = external(raw);
  const label = meaningful(supplied) ?? decodeSlack(raw ?? '');
  if (!url) return literal(label);
  state.occurrences.push({ kind: 'ordinary-link', ...at, destination: url });
  return [link(label, url)];
}

function unicodeEmoji(value: string | undefined) {
  if (!value) return undefined;
  let decoded = value;
  if (/^[a-f0-9]{4,6}(?:-[a-f0-9]{4,6})*$/i.test(value)) {
    const points = value.split('-').map((part) => parseInt(part, 16));
    if (
      points.some(
        (point) => point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff),
      )
    )
      return undefined;
    decoded = String.fromCodePoint(...points);
  }
  return /[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20e3]/u.test(
    decoded,
  )
    ? decoded
    : undefined;
}

class SlackText {
  constructor(
    readonly state: Draft,
    private readonly context: SlackTranslationContext,
    private readonly selected: boolean,
  ) {}

  selection(
    kind: IdentityKind,
    nativeId: string | undefined,
    supplied: string | undefined,
    at: SourceLocation,
  ): Inline[] {
    const label =
      meaningful(supplied) ?? (kind === 'account' ? '@someone' : '#channel');
    if (!this.selected || !nativeId) return literal(label);
    const id = this.context.resolveIdentity(kind, nativeId);
    if (id) {
      const target = { kind, id } as const;
      const trusted = createTrustedReference(
        target,
        (candidate) => candidate.kind === kind && candidate.id === id,
      );
      if (trusted.ok) {
        this.state.tokens.push(trusted.token);
        this.state.occurrences.push({ kind, nativeId, target, ...at });
        return [referenceNode(trusted.token, { label: singleLine(label) })];
      }
    }
    this.state.occurrences.push({ kind, nativeId, ...at });
    return literal(label);
  }

  emoji(
    {
      name,
      unicode: supplied,
      skin_tone: tone,
    }: Extract<SlackRichInline, { type: 'emoji' }>,
    at: SourceLocation,
  ): Inline[] {
    const unicode = unicodeEmoji(supplied);
    if (unicode) return literal(unicode);
    if (!name) return [];
    const label = ':' + name + ':';
    if (!/^[A-Za-z0-9_+-]+$/.test(name)) return literal(label);
    if (tone !== undefined)
      return literal(
        tone === null ? label : label + ':skin-tone-' + tone + ':',
      );
    if (!this.selected) return literal(label);

    const { workspaceId, place, resolveEmoji } = this.context;
    const id = resolveEmoji(
      place?.is_ext_shared === false &&
        workspaceId &&
        /^T[A-Z0-9]+$/.test(workspaceId)
        ? { scope: 'workspace', workspaceId, shortcode: name }
        : { scope: 'place', shortcode: name },
    );
    if (id) {
      const target = { kind: 'emoji', id } as const;
      const trusted = createTrustedReference(
        target,
        (candidate) => candidate.kind === 'emoji' && candidate.id === id,
      );
      if (trusted.ok) {
        this.state.tokens.push(trusted.token);
        this.state.occurrences.push({
          kind: 'emoji',
          shortcode: name,
          target,
          ...at,
        });
        return [referenceNode(trusted.token, { alt: label })];
      }
    }
    this.state.occurrences.push({ kind: 'emoji', shortcode: name, ...at });
    return literal(label);
  }

  private angle(value: string, at: SourceLocation): Inline[] {
    const inner = value.slice(1, -1);
    const pipe = inner.indexOf('|');
    const token = pipe < 0 ? inner : inner.slice(0, pipe);
    const label =
      pipe < 0 ? undefined : meaningful(decodeSlack(inner.slice(pipe + 1)));
    const selected = /^([@#])([A-Z][A-Z0-9]{0,63})$/.exec(token);
    if (selected)
      return this.selection(
        selected[1] === '@' ? 'account' : 'place',
        selected[2],
        label,
        at,
      );
    if (/^!(here|channel|everyone)$/.test(token))
      return literal('@' + token.slice(1));
    if (/^!subteam\^[A-Z][A-Z0-9]{0,63}$/.test(token))
      return literal(label ?? '@group');
    if (/^!date\^\d+\^[^^<>]+(?:\^[^<>]+)?$/.test(token))
      return literal(label ?? 'Date');
    if (/^![A-Za-z][^<>\s]*$/.test(token) && label) return literal(label);
    if (/^[a-z][a-z0-9+.-]*:[^<>\s]+$/i.test(token)) {
      // A pasted internal address without a source label stays literal.
      if (!label && /^accomplice:/i.test(token))
        return literal(decodeSlack(value));
      return ordinary(this.state, token, label, at);
    }
    return literal(decodeSlack(value));
  }

  mrkdwn(raw: string, path: Path, formatting = true): Block[] {
    return readMrkdwn(
      raw,
      {
        angle: (value, range) => this.angle(value, { path, range }),
        url: (value, range) =>
          ordinary(this.state, value, undefined, { path, range }),
        emoji: (value) => literal(value),
      },
      formatting,
    );
  }

  object(object: SlackTextObject | null | undefined, path: Path) {
    const value = meaningful(object?.text);
    if (!value) return [];
    return object?.type === 'mrkdwn'
      ? this.mrkdwn(value, [...path, 'text'])
      : paragraph(literal(value));
  }

  richInline(element: SlackRichInline, path: Path): Inline[] {
    const style = element.style;
    let children: Inline[];
    if (style?.code) {
      const value = richLiteral(element);
      children = value ? [{ type: 'inlineCode', value }] : [];
    } else {
      switch (element.type) {
        case 'user':
          children = this.selection('account', element.user_id, undefined, {
            path: [...path, 'user_id'],
          });
          break;
        case 'channel':
          children = this.selection('place', element.channel_id, undefined, {
            path: [...path, 'channel_id'],
          });
          break;
        case 'emoji':
          children = this.emoji(element, { path: [...path, 'name'] });
          break;
        case 'link':
          children = ordinary(this.state, element.url, element.text, {
            path: [...path, 'url'],
          });
          break;
        default:
          children = literal(richLiteral(element));
      }
    }
    if (!style?.bold && !style?.italic && !style?.strike) return children;
    const formatted: Inline[] = [];
    let line: Inline[] = [];
    const flush = () => {
      // Markdown delimiters must not wrap leading/trailing whitespace
      // or span a blank line. Keep those outside Slack's style runs.
      const first = line[0];
      const last = line.at(-1);
      if (!line.some((node) => visible(node).trim())) formatted.push(...line);
      else {
        const leading =
          first?.type === 'text' ? /^\s*/.exec(first.value)![0] : '';
        const trailing =
          last?.type === 'text' ? /\s*$/.exec(last.value)![0] : '';
        if (first?.type === 'text')
          first.value = first.value.slice(leading.length);
        if (last?.type === 'text' && trailing)
          last.value = last.value.slice(0, -trailing.length);
        if (style.strike) line = [decorate('~', line)];
        if (style.italic) line = [decorate('_', line)];
        if (style.bold) line = [decorate('*', line)];
        formatted.push(...literal(leading), ...line, ...literal(trailing));
      }
      line = [];
    };
    for (const node of children) {
      if (node.type === 'break') {
        flush();
        formatted.push(node);
      } else line.push(node);
    }
    flush();
    return formatted;
  }
}

function richLiteral(element: SlackRichInline) {
  switch (element.type) {
    case 'text':
      return element.text ?? '';
    case 'link':
      return meaningful(element.text) ?? element.url ?? '';
    case 'user':
      return '@someone';
    case 'channel':
      return '#channel';
    case 'usergroup':
      return '@group';
    case 'broadcast':
      return element.range ? '@' + element.range : '';
    case 'date':
      return meaningful(element.fallback) ?? 'Date';
    case 'emoji':
      return (
        unicodeEmoji(element.unicode) ??
        (element.name ? ':' + element.name + ':' : '')
      );
  }
}

type List = Extract<Block, { type: 'list' }>;

function richBlocks(
  elements: SlackRichElements,
  path: Path,
  reader: SlackText,
): Block[] {
  const result: Block[] = [];
  const lists: { indent: number; node: List }[] = [];

  const section = (
    leaves: (SlackRichInline | null)[] | undefined,
    location: Path,
  ) => {
    const nodes: Inline[] = [];
    leaves?.forEach((element, index) => {
      if (element)
        appendInline(
          nodes,
          reader.richInline(element, [...location, 'elements', index]),
        );
    });
    return paragraph(nodes);
  };

  elements?.forEach((group, index) => {
    if (!group) return;
    const at = [...path, 'elements', index];
    if (group.type === 'rich_text_list') {
      const items: List['children'] = [];
      group.elements?.forEach((row, i) => {
        if (!row) return;
        const children = section(row.elements, [...at, 'elements', i]);
        if (children.length) items.push({ type: 'listItem', children });
      });
      if (!items.length) return;
      const indent = group.indent ?? 0;
      while (lists.length && lists.at(-1)!.indent > indent) lists.pop();
      const previous = lists.at(-1);
      const ordered = group.style === 'ordered';
      if (
        previous?.indent === indent &&
        previous.node.ordered === ordered &&
        (!ordered ||
          group.offset === undefined ||
          group.offset + 1 ===
            (previous.node.start ?? 1) + previous.node.children.length)
      ) {
        previous.node.children.push(...items);
        return;
      }
      if (previous?.indent === indent) lists.pop();
      const node: List = {
        type: 'list',
        ordered,
        children: items,
        ...(ordered ? { start: (group.offset ?? 0) + 1 } : {}),
      };
      const parent = lists.at(-1)?.node.children.at(-1);
      (parent?.children ?? result).push(node);
      lists.push({ indent, node });
    } else {
      lists.length = 0;
      if (group.type === 'rich_text_preformatted') {
        const value = normalizeLines(
          (group.elements ?? [])
            .map((leaf) => (leaf ? richLiteral(leaf) : ''))
            .join(''),
        );
        if (value.trim()) result.push({ type: 'code', value });
      } else {
        const children = section(group.elements, at);
        if (!children.length) return;
        if (group.type === 'rich_text_quote')
          result.push({ type: 'blockquote', children });
        else result.push(...children);
      }
    }
  });
  return result;
}

function tableInlines(
  elements: SlackRichElements,
  path: Path,
  reader: SlackText,
): Inline[] {
  const content: Inline[] = [];
  const append = (
    leaves: (SlackRichInline | null)[] | undefined,
    at: Path,
    preformatted = false,
  ) => {
    const nodes: Inline[] = [];
    let wording = '';
    leaves?.forEach((leaf, index) => {
      if (!leaf) return;
      if (leaf.type === 'emoji' && !preformatted && !leaf.style?.code) {
        nodes.push(
          ...literal(wording),
          ...reader.emoji(leaf, {
            path: [...at, 'elements', index, 'name'],
          }),
        );
        wording = '';
      } else {
        wording += richLiteral(leaf);
      }
    });
    nodes.push(...literal(wording));
    if (nodes.some((node) => visible(node).trim())) {
      if (content.length) content.push({ type: 'break' });
      content.push(...nodes);
    }
  };
  elements?.forEach((group, index) => {
    if (!group) return;
    const at = [...path, 'elements', index];
    if (group.type === 'rich_text_list')
      group.elements?.forEach((row, i) =>
        append(row?.elements, [...at, 'elements', i]),
      );
    else append(group.elements, at, group.type === 'rich_text_preformatted');
  });
  return content;
}

type File = NonNullable<SlackMessageBody['files']>[number];
type FileLink = { destination: string; field: 'permalink' | 'url_private' };
const fileLinks = (file: File | undefined, https = false): FileLink[] =>
  (['permalink', 'url_private'] as const).flatMap((field) => {
    const destination = external(file?.[field], https);
    return destination ? [{ destination, field }] : [];
  });

type BodyBlock = {
  nodes: Block[];
  readable?: boolean;
  outcome?: BlockOutcome['outcome'];
};

const omission = (): BodyBlock => ({
  nodes: paragraph(literal('Unsupported Slack content')),
  readable: false,
  outcome: 'omitted',
});

function bodyBlock(
  raw: NonNullable<NonNullable<SlackMessageBody['blocks']>[number]>,
  path: Path,
  reader: SlackText,
  filesById: ReadonlyMap<string, File>,
  card: boolean,
): BodyBlock {
  // The schema's unknown-type branch contains only type. All known block
  // fields are optional, including when Slack omits their usable leaves.
  const block = raw as SlackSupportedBlock;
  switch (block.type) {
    case 'rich_text':
      return { nodes: richBlocks(block.elements, path, reader) };
    case 'section':
      return {
        nodes: [
          ...reader.object(block.text, [...path, 'text']),
          ...(block.fields ?? []).flatMap((field, index) =>
            reader.object(field, [...path, 'fields', index]),
          ),
        ],
      };
    case 'header': {
      const value = meaningful(block.text?.text);
      return {
        nodes: value
          ? [{ type: 'heading', depth: 2, children: literal(value) }]
          : [],
      };
    }
    case 'context':
      return {
        nodes: (block.elements ?? []).flatMap((element, index) =>
          !element || element.type === 'image'
            ? []
            : reader.object(element, [...path, 'elements', index]),
        ),
      };
    case 'image': {
      if (card) return { nodes: [] };
      const fileId = block.slack_file?.id;
      const file = fileId ? filesById.get(fileId) : undefined;
      const supplied =
        meaningful(block.alt_text) ??
        meaningful(block.title?.text) ??
        fileName(file);
      const ownImage = external(block.image_url, true);
      const slackFile = external(block.slack_file?.url, true);
      const destination =
        ownImage ?? slackFile ?? fileLinks(file, true)[0]?.destination;
      const at = ownImage
        ? [...path, 'image_url']
        : slackFile
          ? [...path, 'slack_file', 'url']
          : fileId
            ? [...path, 'slack_file', 'id']
            : path;
      reader.state.occurrences.push({
        kind: 'image',
        path: at,
        ...(fileId ? { fileId } : {}),
        ...(destination ? { destination, destinationKind: 'direct' } : {}),
      });
      const label = supplied ?? 'Image';
      return {
        nodes: paragraph(
          destination ? [link(label, destination)] : literal(label),
        ),
        readable: !!(supplied || destination),
        ...(destination
          ? {}
          : { outcome: supplied ? 'simplified' : 'omitted' }),
      };
    }
    case 'table': {
      // Slack table rows do not designate their header cells. Retain
      // column positions, even when a cell could not be parsed.
      const nodes = (block.rows ?? []).flatMap((row, rowIndex) =>
        paragraph(
          (row ?? []).flatMap((cell, index, cells) => {
            if (!cell) return [];
            const content =
              cell.type === 'raw_text'
                ? literal(meaningful(cell.text) ?? '')
                : tableInlines(
                    cell.elements,
                    [...path, 'rows', rowIndex, index],
                    reader,
                  );
            if (!content.length) return [];
            return [
              text('Column ' + (index + 1) + ': '),
              ...content,
              ...(index < cells.length - 1 ? [{ type: 'break' } as const] : []),
            ];
          }),
        ),
      );
      return nodes.length ? { nodes, outcome: 'simplified' } : omission();
    }
    case 'markdown': {
      const nodes = paragraph(literal(block.text ?? ''));
      return nodes.length ? { nodes, outcome: 'simplified' } : omission();
    }
    case 'video': {
      const nodes = [block.title, block.description].flatMap((field) =>
        paragraph(literal(field?.text ?? '')),
      );
      return nodes.length ? { nodes, outcome: 'simplified' } : omission();
    }
    default:
      return raw.type === 'divider' || !raw.type ? { nodes: [] } : omission();
  }
}

function attachments(
  message: SlackMessageBody,
  context: SlackTranslationContext,
  state: Draft,
): Block[] {
  const destinations = new Set<string>();
  const wording = new Set<string>();
  const body: Block[] = [];
  message.attachments?.forEach((card, index) => {
    if (!card) return;
    const path = ['attachments', index];
    const current = draft();
    const reader = new SlackText(current, context, false);
    const field = (['title_link', 'from_url', 'original_url'] as const).find(
      (key) => external(card[key]),
    );
    const url = field && external(card[field]);
    const title = meaningful(card.title);
    const nodes = title
      ? paragraph(url ? [link(title, url)] : literal(title))
      : [];
    let linked = !!(title && url);
    if (card.text)
      nodes.push(
        ...reader.mrkdwn(
          card.text,
          [...path, 'text'],
          card.mrkdwn_in?.includes('text') === true,
        ),
      );
    card.blocks?.forEach((block, i) => {
      if (
        !block ||
        !['section', 'header', 'context', 'rich_text'].includes(block.type)
      )
        return;
      nodes.push(
        ...bodyBlock(block, [...path, 'blocks', i], reader, new Map(), true)
          .nodes,
      );
    });
    if (!nodes.some((node) => visible(node).trim()) && card.fallback)
      nodes.push(...reader.mrkdwn(card.fallback, [...path, 'fallback'], false));
    if (!nodes.some((node) => visible(node).trim()) && url) {
      nodes.push(...paragraph([link(url, url)]));
      linked = true;
    }
    const key = nodes.map(visible).join('\n').trim();
    if (!key || (url ? destinations.has(url) : wording.has(key))) return;
    if (url) destinations.add(url);
    else wording.add(key);

    if (linked && url && field)
      state.occurrences.push({
        kind: 'card',
        path: [...path, field],
        destination: url,
        destinationKind: 'direct',
      });
    state.occurrences.push(
      ...current.occurrences.map((item): Occurrence =>
        item.kind === 'ordinary-link'
          ? { ...item, kind: 'card', destinationKind: 'direct' }
          : item,
      ),
    );
    state.tokens.push(...current.tokens);
    body.push({ type: 'blockquote', children: nodes });
  });
  return body;
}

function appendFiles(
  message: SlackMessageBody,
  context: SlackTranslationContext,
  state: Draft,
  body: Block[],
): Occurrence[] {
  const byDestination = new Map<string, File>();
  message.files?.forEach((file) => {
    for (const { destination } of fileLinks(file))
      if (!byDestination.has(destination)) byDestination.set(destination, file);
  });

  const emittedIds = new Set<string>();
  const emittedDestinations = new Set<string>();
  const occurrences = state.occurrences.flatMap((item): Occurrence[] => {
    if (
      item.kind !== 'ordinary-link' &&
      item.kind !== 'image' &&
      item.kind !== 'card' &&
      item.kind !== 'file'
    )
      return [item];
    const direct =
      item.kind === 'ordinary-link' || item.destinationKind === 'direct'
        ? item.destination
        : undefined;
    const file = direct ? byDestination.get(direct) : undefined;
    if (item.kind === 'ordinary-link' && !file) return [];
    const fileId =
      (item.kind === 'ordinary-link' ? undefined : item.fileId) ?? file?.id;
    if (fileId) emittedIds.add(fileId);
    if (direct) emittedDestinations.add(direct);
    const media: Occurrence =
      item.kind === 'ordinary-link'
        ? { ...item, kind: 'file', destinationKind: 'direct' }
        : item;
    return [fileId ? { ...media, fileId } : media];
  });

  const permalink = external(context.messagePermalink);
  message.files?.forEach((file, index) => {
    const label = fileName(file);
    const direct = fileLinks(file);
    if (
      !label ||
      (file.id && emittedIds.has(file.id)) ||
      direct.some(({ destination }) => emittedDestinations.has(destination))
    )
      return;
    if (file.id) emittedIds.add(file.id);
    const preferred = direct[0];
    for (const { destination } of direct) emittedDestinations.add(destination);
    const destination = preferred?.destination ?? permalink;
    body.push(
      ...paragraph(destination ? [link(label, destination)] : literal(label)),
    );
    occurrences.push({
      kind: 'file',
      path: ['files', index],
      ...(file.id ? { fileId: file.id } : {}),
      ...(destination
        ? {
            destination,
            destinationKind: preferred ? 'direct' : 'containing-message',
          }
        : {}),
    });
  });
  return occurrences;
}

/** Translate one parsed body. This does not change legacy mapping or write anything. */
export function translateSlackMessage(
  message: SlackMessageBody,
  context: SlackTranslationContext,
): { body: string; evidence: SlackTranslationEvidence } {
  let state = draft();
  let nodes: Block[] = [];
  const outcomes: BlockOutcome[] = [];
  const filesById = new Map<string, File>();
  message.files?.forEach((file) => {
    if (file.id && !filesById.has(file.id)) filesById.set(file.id, file);
  });

  let representation: SlackTranslationEvidence['representation'] = 'empty';
  const reader = new SlackText(state, context, true);
  for (const [index, block] of (message.blocks ?? []).entries()) {
    if (!block) continue;
    const path = ['blocks', index];
    const result = bodyBlock(block, path, reader, filesById, false);
    nodes.push(...result.nodes);
    if (result.readable ?? !!result.nodes.length) representation = 'blocks';
    if (result.outcome)
      outcomes.push({ path, type: block.type, outcome: result.outcome });
  }

  if (representation !== 'blocks') {
    state = draft();
    nodes = meaningful(message.text)
      ? new SlackText(state, context, true).mrkdwn(message.text!, ['text'])
      : [];
    if (nodes.some((node) => visible(node).trim())) representation = 'text';
    else {
      state = draft();
      nodes = attachments(message, context, state);
      if (nodes.length) representation = 'attachments';
    }
  }
  const occurrences = appendFiles(message, context, state, nodes);
  return {
    body: writeMarkdown({
      kind: 'draft',
      tree: { type: 'root', children: nodes },
      trustedReferences: state.tokens,
    }),
    evidence: {
      representation,
      occurrences,
      blocks: representation === 'blocks' ? outcomes : [],
    },
  };
}
