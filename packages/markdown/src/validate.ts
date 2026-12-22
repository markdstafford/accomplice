import type { Nodes, Root } from 'mdast';
import { parseMarkdown } from './dialect.js';
import { classifyDestination } from './destinations.js';
import { projectPlainText } from './plain-text.js';
import {
  createTrustedReference,
  failure,
  referenceAddress,
  type MarkdownFailure,
  type ReferenceTarget,
  type TrustedReference,
} from './references.js';
import { indexDefinitions, referenceKey, walk } from './tree.js';

export interface GeneratedMarkdownOptions {
  readonly kind: 'body' | 'title';
  readonly allowedReferences: Iterable<ReferenceTarget>;
}

export type GeneratedMarkdownResult =
  | {
      readonly ok: true;
      readonly tree: Root;
      readonly trustedReferences: readonly TrustedReference[];
    }
  | { readonly ok: false; readonly errors: readonly MarkdownFailure[] };

const titleInline = new Set<Nodes['type']>([
  'text',
  'inlineCode',
  'emphasis',
  'strong',
  'delete',
  'break',
  'link',
  'image',
]);

export function validateGeneratedMarkdown(
  body: string,
  options: GeneratedMarkdownOptions,
): GeneratedMarkdownResult {
  return validateGeneratedTree(parseMarkdown(body), options);
}

export function validateGeneratedTree(
  tree: Root,
  { kind, allowedReferences }: GeneratedMarkdownOptions,
): GeneratedMarkdownResult {
  const definitions = indexDefinitions(tree);
  const allowed = new Set([...allowedReferences].map(referenceAddress));
  const trusted = new Map<string, TrustedReference>();
  const errors: MarkdownFailure[] = [];
  const paragraph = tree.children[0];
  if (
    kind === 'title' &&
    (tree.children.length !== 1 || paragraph?.type !== 'paragraph')
  ) {
    errors.push(
      failure('invalid-title', tree.children[1] ?? paragraph ?? tree),
    );
  }

  walk(tree, (node) => {
    if (
      kind === 'title' &&
      node !== tree &&
      node !== paragraph &&
      !titleInline.has(node.type)
    ) {
      errors.push(failure('invalid-title', node));
    }
    if (node.type === 'html') errors.push(failure('raw-html', node));
    if (
      node.type === 'footnoteReference' ||
      node.type === 'footnoteDefinition'
    ) {
      errors.push(failure('footnote', node));
    }
    if (
      node.type !== 'link' &&
      node.type !== 'image' &&
      node.type !== 'linkReference' &&
      node.type !== 'imageReference' &&
      node.type !== 'definition'
    )
      return;

    const indirect =
      node.type === 'linkReference' || node.type === 'imageReference';
    const destination = indirect
      ? definitions.get(referenceKey(node.identifier))?.url
      : node.url;
    if (destination === undefined) return;
    const context =
      node.type === 'linkReference'
        ? 'link'
        : node.type === 'imageReference'
          ? 'image'
          : node.type;
    const classification = classifyDestination(destination, context, {
      alt: 'alt' in node ? node.alt : undefined,
      indirect,
    });
    if (classification.kind === 'denied')
      errors.push(failure(classification.reason, node));
    if (classification.kind === 'internal' && !trusted.has(destination)) {
      const result = createTrustedReference(classification.target, (target) =>
        allowed.has(referenceAddress(target)),
      );
      if (result.ok) trusted.set(destination, result.token);
      else errors.push(failure(result.error.kind, node));
    }
  });

  if (kind === 'title' && errors.length === 0 && !projectPlainText(tree)) {
    errors.push(failure('invalid-title', paragraph ?? tree));
  }
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, tree, trustedReferences: [...trusted.values()] };
}
