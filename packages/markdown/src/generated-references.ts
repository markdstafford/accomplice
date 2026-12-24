import type { Nodes, Root } from 'mdast';
import { parseMarkdown } from './dialect.js';
import {
  classifyDestination,
  internalImageFallback,
  internalLinkFallback,
} from './destinations.js';
import {
  createTrustedReference,
  inspectInternal,
  isInternalDestination,
  referenceNode,
  referenceAddress,
  type ReferenceTarget,
} from './references.js';
import { indexDefinitions, mapChildren, referenceKey, walk } from './tree.js';
import { projectPlainText } from './plain-text.js';
import {
  validateGeneratedMarkdown,
  validateGeneratedTree,
} from './validate.js';
import { serializeMarkdown, writeMarkdown } from './write.js';

const alias = /^ac-ref:r[1-9][0-9]*$/u;
const internalUri = /accomplice:\/\//iu;
const reserved = /(?:accomplice:\/\/|ac-ref:)/iu;
const reservedDestination = (value: string) =>
  isInternalDestination(value) || decodedReserved(value);
const neutralize = (value: string) =>
  value.replace(/(?:accomplice:\/\/|ac-ref:)[^\s<>()[\]"'`|]*/giu, 'reference');

const text = (value: string): Nodes => ({ type: 'text', value });

/**
 * Encode one excerpt, never a concatenation. The owner must supply exact
 * occurrence and access evidence before allocating an alias for a target.
 * Custom emoji always become shortcode text and are never offered.
 */
export function encodeGeneratedExcerpt(
  excerpt: string,
  offer: (target: ReferenceTarget) => string | undefined,
  partial = false,
): string {
  // The dialect treats unfinished destinations as prose. Remove the unfinished
  // construct, including its label, rather than leaking a clipped internal ID.
  const source = partial
    ? excerpt
        .replace(/!?\[(?:\\.|[^\]\r\n])*\]\([^\r\n)]*$/u, 'reference')
        .replace(/<(?:accomplice:|ac-ref:)[^\s>]*$/iu, 'reference')
    : excerpt;
  return encodeGeneratedTree(parseMarkdown(source), offer, source, partial);
}

export function encodeGeneratedTree(
  tree: Root,
  offer: (target: ReferenceTarget) => string | undefined,
  source = '',
  partial = false,
): string {
  // Truncating a closing backtick can turn part of a literal example into a
  // parsed link. Be conservative after unpaired, unescaped ticks in a cut body.
  let referenceEnd = source.length;
  if (partial)
    walk(tree, (node) => {
      if (node.type !== 'text' || !node.position || !node.value.includes('`'))
        return;
      const { start, end } = node.position;
      if (/(?<!\\)`/u.test(source.slice(start.offset, end.offset)))
        referenceEnd = Math.min(referenceEnd, start.offset ?? 0);
    });
  const definitions = indexDefinitions(tree);
  const rewrite = (node: Nodes): Nodes[] => {
    if (node.type === 'link' || node.type === 'image') {
      if (isInternalDestination(node.url)) {
        const candidate = inspectInternal(
          node.url,
          node.type,
          node.type === 'image' ? node.alt : undefined,
        );
        if (
          candidate.ok &&
          candidate.target.kind !== 'emoji' &&
          (node.position?.end.offset ?? Infinity) <= referenceEnd
        ) {
          const destination = offer(candidate.target);
          if (destination && alias.test(destination)) {
            const ref = createTrustedReference(candidate.target, () => true);
            if (ref.ok)
              return [
                {
                  ...referenceNode(ref.token, {
                    label:
                      candidate.target.kind === 'account'
                        ? 'account'
                        : internalLinkFallback(node.url),
                  }),
                  url: destination,
                },
              ];
          }
        }
        return [
          text(
            node.type === 'image'
              ? internalImageFallback(node.url, node.alt ?? '')
              : internalLinkFallback(node.url),
          ),
        ];
      }
    }
    if (node.type === 'imageReference' || node.type === 'linkReference') {
      const definition = definitions.get(referenceKey(node.identifier));
      if (definition && reservedDestination(definition.url))
        return [
          text(
            node.type === 'imageReference'
              ? internalImageFallback(definition.url, node.alt ?? '')
              : 'reference',
          ),
        ];
    }
    if (node.type === 'definition') {
      if (
        reservedDestination(node.url) ||
        classifyDestination(node.url, 'definition').kind !== 'external'
      )
        return [];
    }
    if (node.type === 'link' || node.type === 'image') {
      if (
        reservedDestination(node.url) ||
        classifyDestination(node.url, node.type).kind !== 'external'
      )
        return reservedDestination(node.url)
          ? [text('reference')]
          : node.type === 'link'
            ? mapChildren(node, rewrite)
            : [text(neutralize(node.alt ?? ''))];
    }
    const rewritten = {
      ...Object.fromEntries(
        Object.entries(node).map(([key, value]) => [
          key,
          typeof value === 'string' ? neutralize(value) : value,
        ]),
      ),
      ...('children' in node && { children: mapChildren(node, rewrite) }),
    } as Nodes;
    return [rewritten];
  };
  const encoded: Root = {
    type: 'root',
    children: mapChildren(tree, rewrite) as Root['children'],
  };
  return serializeMarkdown(encoded);
}

const decodedReserved = (text: string) =>
  reserved.test(
    text
      .replace(/%([\da-f]{2})/giu, (_, byte: string) =>
        String.fromCharCode(Number.parseInt(byte, 16)),
      )
      .replace(/[\t\r\n]/gu, ''),
  );

/** Reject before rewriting; an invalid reference is never repaired into a save. */
export function admitGeneratedMarkdown(
  body: string,
  kind: 'title' | 'body',
  offered: ReadonlyMap<string, ReferenceTarget>,
): string | undefined {
  if (internalUri.test(body)) return;
  const tree = parseMarkdown(body);
  if (decodedReserved(projectPlainText(tree))) return;
  const replacements = new Map<Nodes, Nodes>();
  let invalid = false;
  walk(tree, (node) => {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== 'string' || !decodedReserved(value)) continue;
      if (
        key !== 'url' ||
        (node.type !== 'link' && node.type !== 'image') ||
        !alias.test(value)
      ) {
        invalid = true;
        continue;
      }
      const target = offered.get(value);
      const token = target && createTrustedReference(target, () => true);
      const raw = body.slice(
        node.position?.start.offset,
        node.position?.end.offset,
      );
      // Reject autolinks and spellings introduced by decoding. The parsed URL
      // must be written literally as a direct resource destination.
      if (
        !token?.ok ||
        !raw.includes(value) ||
        !/\]\(\s*<?ac-ref:r[1-9][0-9]*(?:[>\s)]|$)/u.test(raw)
      ) {
        invalid = true;
        continue;
      }
      // The shortcode cannot be checked against the record from here, so
      // generated text never cites emoji, even if a caller offers one.
      if (target?.kind === 'emoji' || node.type !== 'link') {
        invalid = true;
        continue;
      }
      const canonical = referenceNode(token.token);
      replacements.set(
        node,
        referenceNode(token.token, {
          label: internalLinkFallback(canonical.url),
        }),
      );
    }
  });
  if (invalid || (body.match(/ac-ref:/giu)?.length ?? 0) !== replacements.size)
    return;

  const replace = (node: Nodes): Nodes[] => [
    replacements.get(node) ??
      ('children' in node
        ? ({ ...node, children: mapChildren(node, replace) } as Nodes)
        : node),
  ];
  const expanded: Root = {
    type: 'root',
    children: mapChildren(tree, replace) as Root['children'],
  };
  const allowedReferences = offered.values();
  const checked = validateGeneratedTree(expanded, {
    kind,
    allowedReferences,
  });
  if (!checked.ok) return;
  const canonical = writeMarkdown({ kind: 'draft', ...checked });
  if (
    validateGeneratedMarkdown(canonical, {
      kind,
      allowedReferences: offered.values(),
    }).ok
  )
    return canonical;
}

/** The caller proves each occurrence before offering a target. Allocation and
 * rollback are shared by bounded and unbounded request builders. */
export function generatedAliases() {
  const aliases = new Map<string, ReferenceTarget>();
  const byTarget = new Map<string, string>();
  return {
    aliases,
    addresses: () => [...byTarget.keys()],
    offer(
      target: ReferenceTarget,
      accept: (alias: string) => boolean = () => true,
    ) {
      const address = referenceAddress(target);
      if (!address || address.length > 128 || target.kind === 'emoji') return;
      const prior = byTarget.get(address);
      if (prior) return prior;
      const alias = 'ac-ref:r' + (aliases.size + 1);
      if (!accept(alias)) return;
      aliases.set(alias, target);
      byTarget.set(address, alias);
      return alias;
    },
    truncate(size: number) {
      for (const [alias, target] of [...aliases].slice(size)) {
        aliases.delete(alias);
        byTarget.delete(referenceAddress(target)!);
      }
    },
  };
}

/** Compare admitted prose plus ordered, case-sensitive targets, not labels. */
export function generatedInlineIdentity(markdown: string) {
  const tree = parseMarkdown(markdown);
  const targets: string[] = [];
  walk(tree, (node) => {
    if (node.type !== 'link' && node.type !== 'image') return;
    const candidate = inspectInternal(
      node.url,
      node.type,
      node.type === 'image' ? node.alt : undefined,
    );
    if (candidate.ok) targets.push(referenceAddress(candidate.target)!);
  });
  return [projectPlainText(tree).toLowerCase(), targets] as const;
}
