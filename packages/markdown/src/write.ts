import type { Nodes, Parent, PhrasingContent, Root, Text } from 'mdast';
import { remark } from 'remark';
import type { Data } from 'unified';
import { contentRemarkPlugins, parseMarkdown } from './dialect.js';
import { classifyDestination, internalLinkFallback } from './destinations.js';
import {
  isInternalDestination,
  trustedAddress,
  type TrustedReference,
} from './references.js';
import { indexDefinitions, mapChildren, referenceKey, walk } from './tree.js';

export type MarkdownWriteInput =
  | {
      readonly kind: 'draft';
      readonly tree: Root;
      readonly trustedReferences: readonly TrustedReference[];
    }
  | { readonly kind: 'stored-normalized'; readonly body: string };

type WriterExtension = NonNullable<Data['toMarkdownExtensions']>[number];
type CodeHandler = NonNullable<
  NonNullable<WriterExtension['handlers']>['code']
>;

const code: CodeHandler = (node, _parent, state, info) => {
  const marker =
    node.lang?.includes('`') || node.meta?.includes('`') ? '~' : '`';
  const runs = marker === '~' ? /~+/g : /`+/g;
  let length = 3;
  for (const [run] of node.value.matchAll(runs))
    length = Math.max(length, run!.length + 1);
  const fence = marker.repeat(length);
  const exit = state.enter('codeFenced');
  let header = fence;
  if (node.lang) {
    const leaveLang = state.enter(
      marker === '~' ? 'codeFencedLangTilde' : 'codeFencedLangGraveAccent',
    );
    if (marker === '~' && node.lang.startsWith('~')) header += ' ';
    header += state.safe(node.lang, { ...info, before: header, after: ' ' });
    leaveLang();
    if (node.meta) {
      const leaveMeta = state.enter(
        marker === '~' ? 'codeFencedMetaTilde' : 'codeFencedMetaGraveAccent',
      );
      header +=
        ' ' + state.safe(node.meta, { ...info, before: ' ', after: '\n' });
      leaveMeta();
    }
  }
  exit();
  const lineEnd = node.value.endsWith('\r') ? '\r' : '\n';
  return header + '\n' + (node.value ? node.value + lineEnd : '') + fence;
};

// Use fresh unsafe entries: the stringifier caches regexes on them.
const contentWriter = (): WriterExtension => ({
  handlers: {
    code,
    break(_node, _parent, state) {
      // GFM cells and ATX headings cannot contain a physical hard break.
      return state.stack.includes('tableCell') ||
        state.stack.includes('headingAtx')
        ? ' '
        : '  \n';
    },
  },
  unsafe: [
    // Encode the first character, breaking both lexical parsing and secondary
    // matching without changing the visible label. Stock GFM escapes the @ in prose.
    ...['h', 'H', 'w', 'W'].map(
      (character): NonNullable<WriterExtension['unsafe']>[number] => ({
        character,
        after:
          character.toLowerCase() === 'h'
            ? '[Tt][Tt][Pp][Ss]?://'
            : '[Ww][Ww]\\.',
        inConstruct: 'phrasing',
        notInConstruct: [
          'autolink',
          'link',
          'image',
          'label',
          'destinationLiteral',
          'destinationRaw',
          'titleQuote',
          'titleApostrophe',
        ],
      }),
    ),
  ],
});

function literal(value: string): Text[] {
  return value ? [{ type: 'text', value }] : [];
}

function mergeText(children: Nodes[]): Nodes[] {
  const merged: Nodes[] = [];
  for (const child of children) {
    const previous = merged.at(-1);
    if (child.type === 'text' && previous?.type === 'text') {
      merged[merged.length - 1] = {
        type: 'text',
        value: previous.value + child.value,
      };
    } else merged.push(child);
  }
  return merged;
}

function visibleLabel(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  if (node.type === 'image' || node.type === 'imageReference')
    return node.alt ?? '';
  return 'children' in node ? node.children.map(visibleLabel).join('') : '';
}

function safeLinkLabel(
  url: string,
  children: PhrasingContent[],
): PhrasingContent[] {
  const child = children[0];
  if (children.length !== 1 || child?.type !== 'text') return children;
  const label = child.value;
  // The stock writer shortens [label](mailto:label) even when <label> is
  // not an email autolink. Check such shortcuts with our own dialect.
  if (url === 'mailto:' + label) {
    const paragraph = parseMarkdown('<' + label + '>').children[0];
    const link =
      paragraph?.type === 'paragraph' && paragraph.children.length === 1
        ? paragraph.children[0]
        : undefined;
    if (link?.type === 'link' && link.url === url && !label.includes('|'))
      return children;
  } else if (url !== label || !label.includes('|')) {
    return children;
  }
  // An extra text run selects a resource link, also avoiding the stock
  // autolink percent-encoding of pipes inside a table cell.
  return [...children, { type: 'text', value: '' }];
}

// Micromark matches reference labels on their source, but mdast serializes
// their decoded labels. Rename only identifiers this would change or collide.
function definitionAliases(tree: Root): ReadonlyMap<string, string> {
  const reserved = new Set<string>();
  const needsAlias = new Set<string>();
  walk(tree, (node) => {
    if (
      node.type !== 'definition' &&
      node.type !== 'linkReference' &&
      node.type !== 'imageReference'
    )
      return;
    const key = referenceKey(node.identifier);
    const label = node.label ?? node.identifier;
    reserved.add(key);
    if (
      key !== referenceKey(label) ||
      /[\]\\[\r\n|]/u.test(label) ||
      label.startsWith('^')
    ) {
      needsAlias.add(key);
    }
  });
  const aliases = new Map<string, string>();
  let next = 1;
  for (const key of needsAlias) {
    while (reserved.has('REF-' + next)) next++;
    aliases.set(key, 'ref-' + next++);
  }
  return aliases;
}

export function prepareMarkdown(
  input: MarkdownWriteInput,
  expandDefinitions: boolean,
): Root {
  const tree = input.kind === 'draft' ? input.tree : parseMarkdown(input.body);
  const trusted = new Set(
    input.kind === 'draft' ? input.trustedReferences.map(trustedAddress) : [],
  );
  const definitions = indexDefinitions(tree);
  const aliases = expandDefinitions ? undefined : definitionAliases(tree);

  function rewrite(node: Nodes, parent: Parent): Nodes[] {
    switch (node.type) {
      case 'definition': {
        if (
          expandDefinitions ||
          classifyDestination(node.url, 'definition').kind !== 'external'
        )
          return [];
        const alias = aliases?.get(referenceKey(node.identifier));
        return [alias ? { ...node, label: alias, identifier: alias } : node];
      }
      case 'html': {
        const text = literal(node.value);
        return parent.type === 'root' ||
          parent.type === 'blockquote' ||
          parent.type === 'listItem' ||
          parent.type === 'footnoteDefinition'
          ? [{ type: 'paragraph', children: text }]
          : text;
      }
      case 'footnoteDefinition':
        return [
          {
            type: 'paragraph',
            children: literal('[^' + (node.label ?? node.identifier) + ']:'),
          },
          ...mapChildren(node, rewrite),
        ];
      case 'footnoteReference':
        return literal('[^' + (node.label ?? node.identifier) + ']');
      case 'link':
      case 'image':
      case 'linkReference':
      case 'imageReference': {
        const indirect =
          node.type === 'linkReference' || node.type === 'imageReference';
        const resource = indirect
          ? definitions.get(referenceKey(node.identifier))
          : node;
        const image = node.type === 'image' || node.type === 'imageReference';
        const children = image
          ? []
          : (mergeText(mapChildren(node, rewrite)) as typeof node.children);
        const alt = image ? (node.alt ?? '') : undefined;
        if (!resource && indirect) {
          const suffix =
            node.referenceType === 'full'
              ? '[' + (node.label ?? node.identifier) + ']'
              : node.referenceType === 'collapsed'
                ? '[]'
                : '';
          return image
            ? literal('![' + alt + ']' + suffix)
            : [...literal('['), ...children, ...literal(']' + suffix)];
        }
        if (!resource) return [];
        const { url, title } = resource;
        const classification = classifyDestination(
          url,
          image ? 'image' : 'link',
          { alt, indirect },
        );
        const admitted =
          classification.kind === 'external' ||
          (classification.kind === 'internal' &&
            (input.kind === 'stored-normalized' || trusted.has(url)));
        if (!admitted) {
          if (image) return literal(alt ?? '');
          if (
            isInternalDestination(url) &&
            visibleLabel(node).trim() === url.trim()
          )
            return literal(internalLinkFallback(url));
          return children;
        }
        if (indirect && !expandDefinitions) {
          const alias = aliases?.get(referenceKey(node.identifier));
          const association = alias
            ? {
                label: alias,
                identifier: alias,
                referenceType: 'full' as const,
              }
            : {};
          return image
            ? [{ ...node, ...association }]
            : [{ ...node, ...association, children }];
        }
        return image
          ? [{ type: 'image', url, title: title ?? null, alt: alt ?? '' }]
          : [
              {
                type: 'link',
                url,
                title: title ?? null,
                children: safeLinkLabel(url, children),
              },
            ];
      }
      default:
        return [
          'children' in node
            ? ({
                ...node,
                children: mergeText(mapChildren(node, rewrite)),
              } as Nodes)
            : node,
        ];
    }
  }

  return {
    type: 'root',
    children: mapChildren(tree, rewrite) as Root['children'],
  };
}

export function serializeMarkdown(tree: Root): string {
  return remark()
    .use(contentRemarkPlugins())
    .use(function () {
      this.data('toMarkdownExtensions', [
        ...(this.data('toMarkdownExtensions') ?? []),
        contentWriter(),
      ]);
    })
    .stringify(tree)
    .replace(/\n$/, '');
}

export function writeMarkdown(input: MarkdownWriteInput): string {
  return serializeMarkdown(prepareMarkdown(input, false));
}
