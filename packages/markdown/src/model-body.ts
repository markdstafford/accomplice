import type { Nodes, Root } from 'mdast';
import { classifyDestination } from './destinations.js';
import { parseMarkdown } from './dialect.js';
import {
  encodeGeneratedExcerpt,
  encodeGeneratedTree,
} from './generated-references.js';
import { projectPlainText } from './plain-text.js';
import { indexDefinitions, mapChildren, referenceKey } from './tree.js';

const noAliases = () => undefined;
const maxEntries = 4096;
const maxBytes = 16 * 1024 * 1024;
const cache = new Map<
  string,
  {
    plain: string;
    excerpt: string;
    meaningful: boolean;
    bytes: number;
    variants: Map<number, string>;
  }
>();
let total = 0;

// Source permissions and occurrence evidence never enter this cache.
function cachedModelBody(markdown: string) {
  const existing = cache.get(markdown);
  if (existing) {
    cache.delete(markdown);
    cache.set(markdown, existing);
    return existing;
  }
  const tree = parseMarkdown(markdown);
  const definitions = indexDefinitions(tree);
  let external = false;
  const rewrite = (node: Nodes): Nodes[] => {
    const space: Nodes = { type: 'text', value: ' ' };
    if (
      node.type === 'link' ||
      node.type === 'linkReference' ||
      node.type === 'image' ||
      node.type === 'imageReference'
    ) {
      const url =
        'url' in node
          ? node.url
          : definitions.get(referenceKey(node.identifier))?.url;
      if (url) {
        if (/^(?:accomplice:\/\/|ac-ref:)/iu.test(url)) return [space];
        if (
          classifyDestination(
            url,
            node.type.startsWith('image') ? 'image' : 'link',
          ).kind === 'external'
        ) {
          external = true;
          const label =
            'children' in node
              ? projectPlainText({
                  type: 'root',
                  children: [{ type: 'paragraph', children: node.children }],
                })
              : node.alt;
          if (
            label &&
            [url, url.replace(/^(?:https?:\/\/|mailto:)/iu, '')].includes(label)
          )
            return [space];
        }
      }
    }
    if (node.type === 'text') {
      return [
        {
          ...node,
          value: node.value
            .replace(/(?:accomplice:\/\/|ac-ref:)[^\s<>()[\]"'|]+/giu, ' ')
            .replace(/(?:https?:\/\/|www\.)[^\s<>()[\]"'|]+/giu, ' ')
            .replace(
              /(?<![\p{L}\p{N}_])(?:@(?:group|here|channel|everyone)|:[\w+-]+:)(?![\p{L}\p{N}_])/gu,
              ' ',
            ),
        },
      ];
    }
    return [
      'children' in node
        ? ({ ...node, children: mapChildren(node, rewrite) } as Nodes)
        : node,
    ];
  };
  const plain = projectPlainText({
    type: 'root',
    children: mapChildren(tree, rewrite) as Root['children'],
  });
  const excerpt = encodeGeneratedTree(tree, noAliases);
  // Charge UTF-16 storage conservatively, including keys and both outputs.
  const bytes = (markdown.length + plain.length + excerpt.length) * 2;
  const result = {
    plain,
    excerpt,
    meaningful: !!plain || external,
    bytes,
    variants: new Map<number, string>(),
  };
  if (bytes <= maxBytes) {
    while (cache.size >= maxEntries || total + bytes > maxBytes) {
      const oldest = cache.keys().next().value!;
      total -= cache.get(oldest)!.bytes;
      cache.delete(oldest);
    }
    cache.set(markdown, result);
    total += bytes;
  }
  return result;
}

export function projectModelBody(markdown: string): Readonly<{
  plain: string;
  excerpt: string;
  meaningful: boolean;
}> {
  return cachedModelBody(markdown);
}

export function modelExcerpt(markdown: string, maxChars = Infinity) {
  const body = cachedModelBody(markdown);
  if (body.excerpt.length <= maxChars) return body.excerpt;
  const prior = body.variants.get(maxChars);
  if (prior !== undefined) return prior;
  const excerpt = encodeGeneratedExcerpt(
    markdown.slice(0, maxChars),
    noAliases,
    true,
  );
  const charge = excerpt.length * 2 + 16;
  if (
    cache.has(markdown) &&
    body.variants.size < 8 &&
    body.bytes + charge <= maxBytes
  ) {
    while (total + charge > maxBytes) {
      const oldest = cache.keys().next().value!;
      total -= cache.get(oldest)!.bytes;
      cache.delete(oldest);
    }
    body.variants.set(maxChars, excerpt);
    body.bytes += charge;
    total += charge;
  }
  return excerpt;
}
