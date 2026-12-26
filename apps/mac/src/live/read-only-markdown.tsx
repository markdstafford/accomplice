import {
  Component,
  createContext,
  memo,
  useContext,
  type MouseEvent,
  type ReactNode,
} from 'react';
import Markdown, { type ExtraProps, type Options } from 'react-markdown';
import {
  classifyDestination,
  contentRemarkPlugins,
  internalImageFallback,
  internalLinkFallback,
  isInternalDestination,
  safeReferenceWording,
} from '@accomplice/markdown';
import {
  MarkdownBlock,
  MarkdownBody,
  MarkdownEmoji,
  MarkdownEmojiPicture,
  type EmojiSlot,
  MarkdownHeading,
  MarkdownLink,
  MarkdownMention,
  MarkdownTaskItem,
  MarkdownTaskState,
  MarkdownTaskWording,
} from '@accomplice/ui';

type Source = { kind: 'reader-projection' | 'display-text'; markdown: string };
export type Mention = { kind: 'account' | 'place'; id: string };
type Block = { kind: 'table' | 'code' | 'image'; ordinal: number };
type Controls = {
  emoji?:
    ((id: string, shortcode: string) => EmojiSlot | undefined) | undefined;
  openExternal?: ((destination: string) => void) | undefined;
  openMention?:
    ((target: Mention, anchor: HTMLButtonElement) => void) | undefined;
  canOpenMention?: ((target: Mention) => boolean) | undefined;
  renderBlock?: ((block: Block, content: ReactNode) => ReactNode) | undefined;
};
type Layout = 'block' | 'inline';
const ControlsContext = createContext<Controls>({});
export const messageUnavailable = 'Message unavailable.';

// mdast-to-hast normalizes URLs. Capture the Markdown-decoded original,
// including reference uses, so the classifier never sees a repaired URL.
type MdNode = {
  type: string;
  children?: MdNode[];
  url?: string;
  identifier?: string;
  data?: { hProperties?: Record<string, unknown> };
};
function captureDestinations() {
  return (root: MdNode) => {
    const definitions = new Map<string, string>();
    function walk(node: MdNode, visit: (node: MdNode) => void) {
      visit(node);
      node.children?.forEach((child) => walk(child, visit));
    }
    walk(root, ({ type, identifier, url }) => {
      if (
        type === 'definition' &&
        identifier &&
        url !== undefined &&
        !definitions.has(identifier.toUpperCase())
      )
        definitions.set(identifier.toUpperCase(), url);
    });
    walk(root, (node) => {
      if (
        !['link', 'image', 'linkReference', 'imageReference'].includes(
          node.type,
        )
      )
        return;
      const indirect = node.identifier !== undefined;
      const decoded = indirect
        ? definitions.get(node.identifier!.toUpperCase())
        : node.url;
      node.data ??= {};
      node.data.hProperties = { decoded, indirect };
    });
  };
}
const remarkPlugins = [...contentRemarkPlugins(), captureDestinations];

type Element = NonNullable<ExtraProps['node']>;
type Child = Element['children'][number];

const element = (
  tagName: string,
  children: Child[],
  properties: Element['properties'] = {},
): Element => ({ type: 'element', tagName, properties, children });
const text = (value: string): Child => ({ type: 'text', value });
const tag = <Name extends string>(
  node: Child,
  name: Name,
): node is Element & { tagName: Name } =>
  node.type === 'element' && node.tagName === name;

function wording(nodes: Child[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.value;
      if (node.type !== 'element') return '';
      if (node.tagName === 'br') return '\n';
      const body = wording(node.children);
      return /^(p|li|blockquote|tr|th|td|pre|md-code|md-heading)$/.test(
        node.tagName,
      )
        ? body + '\n'
        : body;
    })
    .join('');
}
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const emojiPattern =
  /(?<shortcode>(?<![\p{L}\p{Nd}_:]):[A-Za-z0-9_+-]+:(?![\p{L}\p{Nd}_:]))|(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)/gu;

function prose(value: string): Child[] {
  const nodes: Child[] = [];
  let cursor = 0;
  for (const match of value.matchAll(emojiPattern)) {
    if (cursor < match.index)
      nodes.push(text(value.slice(cursor, match.index)));
    nodes.push(
      element('md-emoji', [text(match[0])], {
        shortcode: match.groups?.shortcode !== undefined,
      }),
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < value.length) nodes.push(text(value.slice(cursor)));
  return nodes;
}

function destinationFor(node: Element, context: 'link' | 'image') {
  const decoded =
    typeof node.properties.decoded === 'string' ? node.properties.decoded : '';
  const classification = classifyDestination(decoded, context, {
    indirect: node.properties.indirect === true,
    alt:
      typeof node.properties.alt === 'string' ? node.properties.alt : undefined,
  });
  return { decoded, classification };
}

function externalDestination(decoded: string) {
  // Do not serialize an internal address even inside an otherwise valid URL.
  return safeReferenceWording(decoded) === decoded &&
    classifyDestination(decoded, 'link').kind === 'external'
    ? decoded
    : undefined;
}

function internalSpelling(decoded: string) {
  const safe = safeReferenceWording(decoded);
  return (
    isInternalDestination(decoded) ||
    (safe !== decoded && safe.trim() === 'reference')
  );
}

type LinkPiece = { image: Element } | { prose: Child };
function linkPieces(nodes: Child[]): LinkPiece[] {
  return nodes.flatMap((node): LinkPiece[] => {
    if (tag(node, 'md-image')) return [{ image: node }];
    if (node.type === 'element') {
      const nested = linkPieces(node.children);
      if (nested.some((part) => 'image' in part)) {
        return nested.map((part) =>
          'image' in part
            ? part
            : { prose: element(node.tagName, [part.prose], node.properties) },
        );
      }
    }
    return [{ prose: node }];
  });
}

function safeLink(
  node: Element,
  children: Child[],
  source: Source['kind'],
): Child[] {
  const { decoded, classification } = destinationFor(node, 'link');
  if (internalSpelling(decoded)) {
    if (source === 'reader-projection' && classification.kind === 'internal') {
      const { kind, id } = classification.target;
      if (kind === 'account' || kind === 'place') {
        const label = oneLine(safeReferenceWording(wording(children)));
        return [
          element(
            'md-mention',
            [text(label || internalLinkFallback(decoded))],
            { kind, id },
          ),
        ];
      }
    }
    const images = linkPieces(children).flatMap((piece) =>
      'image' in piece ? [text(' '), piece.image] : [],
    );
    return [text(internalLinkFallback(decoded)), ...images];
  }
  const destination =
    classification.kind === 'external'
      ? externalDestination(decoded)
      : undefined;
  const label = wording(children);
  if (safeReferenceWording(label) !== label)
    children = [text(safeReferenceWording(label))];
  if (!destination) return children;
  const pieces = linkPieces(children);
  const matchesImage = pieces.some(
    (piece) =>
      'image' in piece && piece.image.properties.destination === destination,
  );
  if (!pieces.some((piece) => 'image' in piece))
    return [
      element('md-link', children.length ? children : [text(destination)], {
        destination,
      }),
    ];
  const result: Child[] = [];
  let pending: Child[] = [];
  let opened = matchesImage;
  function flush() {
    if (!pending.length) return;
    if (!opened && wording(pending).trim()) {
      result.push(element('md-link', pending, { destination }));
      opened = true;
    } else result.push(...pending);
    pending = [];
  }
  for (const part of pieces) {
    if ('prose' in part) pending.push(part.prose);
    else {
      flush();
      result.push(part.image);
    }
  }
  flush();
  if (!opened)
    result.push(
      text(' '),
      element('md-link', [text('Open link')], { destination }),
    );
  return result;
}

function taskItem(children: Child[]): Element {
  // GFM puts the checkbox at the start of a tight list item or inside its
  // first paragraph in a loose list. Wrap only wording, never sublists.
  const first = children.find(
    (node) => node.type !== 'text' || node.value.trim(),
  );
  const paragraph = first && tag(first, 'p') ? first : undefined;
  const leading = paragraph?.children ?? children;
  const input = leading[0];
  if (!input || !tag(input, 'input')) return element('li', children);
  const checked = input.properties.checked === true;
  const label =
    oneLine(
      safeReferenceWording(
        wording(
          leading
            .slice(1)
            .filter((node) => !tag(node, 'ul') && !tag(node, 'ol')),
        ),
      ),
    ) || 'Task';
  const checkbox = element('md-task-state', [], { checked, label });
  function strike(nodes: Child[]) {
    const result: Child[] = [];
    let words: Child[] = [];
    function flush() {
      // Preserve the parser's whitespace for selection, but keep it out of
      // the strike at either edge of each run.
      while (words[0]?.type === 'text') {
        const { value } = words[0];
        const start = value.trimStart();
        if (start === value) break;
        result.push(text(value.slice(0, value.length - start.length)));
        if (!start) words.shift();
        else words[0] = text(start);
      }
      const trailing: Child[] = [];
      while (true) {
        const last = words.at(-1);
        if (last?.type !== 'text') break;
        const end = last.value.trimEnd();
        if (end === last.value) break;
        trailing.push(text(last.value.slice(end.length)));
        if (!end) words.pop();
        else words[words.length - 1] = text(end);
      }
      if (words.length) result.push(element('md-task-done', words));
      result.push(...trailing.reverse());
      words = [];
    }
    for (const child of nodes) {
      if (tag(child, 'p')) {
        flush();
        result.push(element('p', strike(child.children)));
      } else if (child.type === 'element' && !phrasing.has(child.tagName)) {
        flush();
        result.push(child);
      } else words.push(child);
    }
    flush();
    return result;
  }
  const tail = leading.slice(1);
  if (paragraph) {
    return element('md-task', [
      element('p', [checkbox, ...(checked ? strike(tail) : tail)]),
      ...(checked
        ? strike(children.slice(children.indexOf(paragraph) + 1))
        : children.slice(children.indexOf(paragraph) + 1)),
    ]);
  }
  return element('md-task', [checkbox, ...(checked ? strike(tail) : tail)]);
}

const phrasing = new Set([
  'em',
  'strong',
  'del',
  'br',
  'code',
  'md-emoji',
  'md-emoji-picture',
  'md-link',
  'md-image',
  'md-mention',
]);
const structural = new Set([
  'p',
  'em',
  'strong',
  'del',
  'br',
  'hr',
  'blockquote',
  'ul',
  'ol',
  'code',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'table',
]);

function safePresentation(
  source: Source['kind'],
  layout: Layout,
): NonNullable<Options['rehypePlugins']> {
  return [
    function project() {
      return (tree: { children: Child[] }) => {
        function convert(node: Child, literal = false): Child[] {
          if (node.type === 'text') {
            const safe = safeReferenceWording(node.value);
            return literal ? [text(safe)] : prose(safe);
          }
          if (node.type !== 'element') return []; // Includes raw HTML.
          const name = node.tagName;
          let children = node.children.flatMap((child) =>
            convert(child, literal || name === 'code' || name === 'pre'),
          );
          if (
            name === 'p' ||
            name === 'th' ||
            name === 'td' ||
            /^h[1-6]$/.test(name)
          ) {
            // An address can become contiguous only after inline formatting
            // is removed (for example, when selected and copied).
            const visible = wording(children);
            const safe = safeReferenceWording(visible);
            if (visible !== safe) children = prose(safe);
          }
          if (name === 'a') return safeLink(node, children, source);
          if (name === 'img') {
            const { decoded, classification } = destinationFor(node, 'image');
            const alt =
              typeof node.properties.alt === 'string'
                ? node.properties.alt
                : '';
            const label = safeReferenceWording(
              internalSpelling(decoded)
                ? source === 'reader-projection'
                  ? internalImageFallback(decoded, alt)
                  : ':emoji:'
                : alt,
            );
            if (
              source === 'reader-projection' &&
              !literal &&
              classification.kind === 'internal' &&
              classification.target.kind === 'emoji'
            )
              return [
                element('md-emoji-picture', [text(label)], {
                  id: classification.target.id,
                }),
              ];
            const destination =
              classification.kind === 'external'
                ? externalDestination(decoded)
                : undefined;
            return [
              element(
                'md-image',
                label.trim() ? prose(label) : [text('Image unavailable.')],
                { destination },
              ),
            ];
          }
          if (/^h[1-6]$/.test(name))
            return [
              element('md-heading', children, { level: Number(name[1]) }),
            ];
          if (name === 'input')
            return [
              element('input', [], {
                checked: node.properties.checked === true,
              }),
            ];
          if (name === 'li') return [taskItem(children)];
          if (name === 'pre')
            return [element('md-code', [element('pre', children)])];
          if (name === 'table')
            return [element('md-table', [element('table', children)])];
          if (!structural.has(name)) return [];
          const { align, start } = node.properties;
          return [
            element(
              name,
              children,
              name === 'ol' && typeof start === 'number'
                ? { start }
                : (name === 'th' || name === 'td') &&
                    (align === 'right' || align === 'center')
                  ? { dataAlign: align }
                  : {},
            ),
          ];
        }

        // react-markdown's HAST may include raw nodes although the public
        // component node type doesn't list them. convert drops them either way.
        const children = tree.children.flatMap((node) => convert(node));
        if (layout === 'inline') {
          const blocks = children.filter(
            (node) => node.type !== 'text' || node.value.trim(),
          );
          const first = blocks[0];
          tree.children =
            blocks.length === 1 && first && tag(first, 'p')
              ? first.children
              : [text(oneLine(safeReferenceWording(wording(children))))];
        } else {
          let ordinal = 0;
          function order(node: Child) {
            if (node.type !== 'element') return;
            if (['md-code', 'md-table', 'md-image'].includes(node.tagName))
              node.properties.ordinal = ordinal++;
            node.children.forEach(order);
          }
          children.forEach(order);
          tree.children = children;
        }
      };
    },
  ];
}

type Part = ExtraProps & { children?: ReactNode };
function externalContent(
  node: Element | undefined,
  children: ReactNode,
  openExternal: Controls['openExternal'],
) {
  const destination = node?.properties.destination;
  if (!openExternal || !node || typeof destination !== 'string')
    return children;
  return (
    <MarkdownLink
      destination={destination}
      label={oneLine(wording(node.children)) || destination}
      onOpen={openExternal}
    >
      {children}
    </MarkdownLink>
  );
}

function External({ node, children }: Part) {
  const { openExternal } = useContext(ControlsContext);
  return externalContent(node, children, openExternal);
}

function MentionText({ node, children }: Part) {
  const { openMention, canOpenMention } = useContext(ControlsContext);
  const { kind, id } = node?.properties ?? {};
  const target =
    (kind === 'account' || kind === 'place') && typeof id === 'string'
      ? ({ kind, id } as const)
      : undefined;
  return (
    <MarkdownMention
      opensPerson={target?.kind === 'account'}
      onOpen={
        openMention && target && (!canOpenMention || canOpenMention(target))
          ? (event: MouseEvent<HTMLButtonElement>) =>
              openMention(target, event.currentTarget)
          : undefined
      }
    >
      {children}
    </MarkdownMention>
  );
}

function blockPart(kind: Block['kind']) {
  return function SafeBlock({ node, children }: Part) {
    const { renderBlock, openExternal } = useContext(ControlsContext);
    const content =
      kind === 'image' ? (
        externalContent(node, children, openExternal)
      ) : (
        <MarkdownBlock kind={kind}>{children}</MarkdownBlock>
      );
    const ordinal = node?.properties.ordinal;
    return renderBlock && typeof ordinal === 'number'
      ? renderBlock({ kind, ordinal }, content)
      : content;
  };
}

function EmojiPicture({ node, children }: Part) {
  const { emoji } = useContext(ControlsContext);
  const id = node?.properties.id;
  const shortcode =
    typeof children === 'string' ? children : wording(node?.children ?? []);
  return (
    <MarkdownEmojiPicture
      shortcode={shortcode}
      slot={
        (typeof id === 'string' && emoji?.(id, shortcode)) || { status: 'text' }
      }
    />
  );
}

const components = {
  'md-emoji-picture': EmojiPicture,
  'md-link': External,
  'md-mention': MentionText,
  'md-emoji': ({ node, children }: Part) => (
    <MarkdownEmoji shortcode={node?.properties.shortcode === true}>
      {children}
    </MarkdownEmoji>
  ),
  'md-heading': ({ node, children }: Part) => (
    <MarkdownHeading level={Number(node?.properties.level)}>
      {children}
    </MarkdownHeading>
  ),
  'md-task': MarkdownTaskItem,
  'md-task-done': MarkdownTaskWording,
  'md-task-state': ({ node }: Part) => (
    <MarkdownTaskState
      checked={node?.properties.checked === true}
      label={String(node?.properties.label ?? 'Task')}
    />
  ),
  'md-image': blockPart('image'),
  'md-code': blockPart('code'),
  'md-table': blockPart('table'),
  input: () => null,
  ul: ({ children }: Part) => <ul role="list">{children}</ul>,
  th: ({ node, children }: Part) => (
    <th scope="col" data-align={node?.properties.dataAlign}>
      {children}
    </th>
  ),
  td: ({ node, children }: Part) => (
    <td data-align={node?.properties.dataAlign}>{children}</td>
  ),
};

const Parsed = memo(function Parsed({
  markdown,
  kind,
  layout,
}: {
  markdown: string;
  kind: Source['kind'];
  layout: Layout;
}) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={remarkPlugins}
      rehypePlugins={safePresentation(kind, layout)}
      components={components}
    >
      {markdown}
    </Markdown>
  );
});

class DocumentBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? messageUnavailable : this.props.children;
  }
}

export function ReadOnlyMarkdown({
  source,
  layout = 'block',
  emoji,
  messageSelection,
  openExternal,
  openMention,
  canOpenMention,
  renderBlock,
}: Controls & { source: Source; layout?: Layout; messageSelection?: string }) {
  if (!source.markdown) return null;
  return (
    <MarkdownBody
      inline={layout === 'inline'}
      messageSelection={messageSelection}
    >
      <DocumentBoundary
        key={JSON.stringify([source.kind, layout, source.markdown])}
      >
        <ControlsContext.Provider
          value={{
            emoji,
            openExternal,
            openMention,
            canOpenMention,
            renderBlock,
          }}
        >
          <Parsed
            markdown={source.markdown}
            kind={source.kind}
            layout={layout}
          />
        </ControlsContext.Provider>
      </DocumentBoundary>
    </MarkdownBody>
  );
}
