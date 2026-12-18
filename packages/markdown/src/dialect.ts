import type { Nodes, Paragraph, PhrasingContent, Root, Text } from 'mdast';
import type {
  CompileData,
  Extension,
  Transform,
} from 'mdast-util-from-markdown';
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import type { PluggableList, Plugin } from 'unified';
import { mapChildren, walk } from './tree.js';

type Span = readonly [start: number, end: number];
const escapes = Symbol('decoded escapes');
type MarkedText = Text & { [escapes]?: { startOffset: number; spans: Span[] } };

function trackEscapes(): Extension {
  const starts = new WeakMap<CompileData, number>();
  return {
    beforeEnter(token) {
      if (
        token.type !== 'characterEscape' &&
        token.type !== 'characterReference'
      )
        return;
      const parent = this.stack.at(-1);
      const last =
        parent && 'children' in parent ? parent.children.at(-1) : undefined;
      starts.set(this.data, last?.type === 'text' ? last.value.length : 0);
    },
    afterExit(token) {
      if (
        token.type !== 'characterEscapeValue' &&
        token.type !== 'characterReference'
      )
        return;
      const parent = this.stack.at(-1);
      const last =
        parent && 'children' in parent ? parent.children.at(-1) : undefined;
      const start = starts.get(this.data);
      starts.delete(this.data);
      if (
        last?.type !== 'text' ||
        start === undefined ||
        start === last.value.length
      )
        return;
      const mark = ((last as MarkedText)[escapes] ??= {
        startOffset: last.position?.start.offset ?? 0,
        spans: [],
      });
      mark.spans.push([start, last.value.length]);
    },
  };
}

/** The pinned transform returns only text and links carrying a single text label. */
function filterScratch(
  value: string,
  spans: readonly Span[],
  stock: Transform,
): PhrasingContent[] {
  const paragraph: Paragraph = {
    type: 'paragraph',
    children: [{ type: 'text', value }],
  };
  stock({ type: 'root', children: [paragraph] });
  const output: PhrasingContent[] = [];
  let offset = 0;
  let spanIndex = 0;
  for (const node of paragraph.children) {
    const label =
      node.type === 'text'
        ? node.value
        : node.type === 'link' &&
            node.children.length === 1 &&
            node.children[0]?.type === 'text'
          ? node.children[0].value
          : undefined;
    if (
      label === undefined ||
      value.slice(offset, offset + label.length) !== label
    ) {
      throw new Error('Markdown autolink transform changed decoded text');
    }
    const end = offset + label.length;
    while (spans[spanIndex] && spans[spanIndex]![1] <= offset) spanIndex++;
    const span = spans[spanIndex];
    if (node.type === 'text' || (span && span[0] < end)) {
      const previous = output.at(-1);
      if (previous?.type === 'text') previous.value += label;
      else output.push({ type: 'text', value: label });
    } else output.push(node);
    offset = end;
  }
  if (offset !== value.length)
    throw new Error('Markdown autolink transform lost decoded text');
  return output;
}

function filterEscapedAutolinks(stock: Transform): Transform {
  return (tree) => {
    const marked = new Map<Text, PhrasingContent[]>();
    // Mask marked prose during the stock pass. It must not relink restored text.
    function mask(node: Nodes, insideLink = false): void {
      if (node.type === 'text') {
        const mark = (node as MarkedText)[escapes];
        delete (node as MarkedText)[escapes];
        if (!mark || insideLink) return;
        // GFM task-list compilation drops the first space after a checkbox.
        const shift =
          (node.position?.start.offset ?? mark.startOffset) - mark.startOffset;
        const spans = mark.spans.map(([start, end]): Span => [
          start - shift,
          end - shift,
        ]);
        const filtered = filterScratch(node.value, spans, stock);
        if (filtered.some((part) => part.type === 'link'))
          marked.set(node, filtered);
        else marked.set(node, [{ ...node }]);
        node.value = '';
      } else if ('children' in node) {
        const skip =
          insideLink || node.type === 'link' || node.type === 'linkReference';
        for (const child of node.children) mask(child, skip);
      }
    }
    mask(tree);
    const result = stock(tree) ?? tree;
    if (marked.size === 0) return result;
    walk(result, (node) => {
      if (!('children' in node)) return;
      if (
        node.children.some(
          (child) => child.type === 'text' && marked.has(child),
        )
      ) {
        Object.assign(node, {
          children: mapChildren(node, (child) =>
            child.type === 'text' ? (marked.get(child) ?? [child]) : [child],
          ),
        });
      }
    });
    return result;
  };
}

const contentEscapes: Plugin<[], Root> = function () {
  const extensions = this.data('fromMarkdownExtensions');
  const stock = gfmAutolinkLiteralFromMarkdown().transforms?.[0];
  if (!extensions || !stock)
    throw new Error('Missing Markdown autolink extension');

  let wrapped = 0;
  function wrap(extension: Extension): Extension {
    if (!extension.transforms) return extension;
    return {
      ...extension,
      transforms: extension.transforms.map((transform) => {
        if (transform !== stock) return transform;
        wrapped++;
        return filterEscapedAutolinks(transform);
      }),
    };
  }
  const filtered = extensions.map((extension) =>
    Array.isArray(extension) ? extension.map(wrap) : wrap(extension),
  );
  if (wrapped !== 1)
    throw new Error('Expected exactly one Markdown autolink transform');
  this.data('fromMarkdownExtensions', [...filtered, trackEscapes()]);
};

export function contentRemarkPlugins(): PluggableList {
  return [[remarkGfm, { singleTilde: false }], contentEscapes];
}

export function parseMarkdown(body: string): Root {
  return remark().use(contentRemarkPlugins()).parse(body);
}
