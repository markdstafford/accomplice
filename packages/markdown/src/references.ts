import type { Image, Link, Node, Root } from 'mdast';
import { indexDefinitions, referenceKey, walk } from './tree.js';

const collections = {
  account: 'accounts',
  place: 'places',
  conversation: 'conversations',
  participant: 'participants',
} as const;

type LinkKind = keyof typeof collections;

export type ReferenceTarget =
  | { readonly kind: LinkKind; readonly id: string }
  | {
      readonly kind: 'workspace-emoji';
      readonly workspace: string;
      readonly shortcode: string;
    };

export type MarkdownFailureKind =
  | 'malformed-reference'
  | 'misplaced-reference'
  | 'missing-reference-evidence'
  | 'denied-destination'
  | 'raw-html'
  | 'footnote'
  | 'invalid-title';

export interface MarkdownFailure {
  readonly kind: MarkdownFailureKind;
  readonly position?: NonNullable<Node['position']>;
}

export function failure(
  kind: MarkdownFailureKind,
  node?: Node,
): MarkdownFailure {
  return node?.position ? { kind, position: node.position } : { kind };
}

function segment(value: string, pattern: RegExp): boolean {
  return typeof value === 'string' && pattern.test(value);
}

const idPattern = /^[A-Za-z0-9_-]+$/;
const shortcodePattern = /^[A-Za-z0-9_+-]+$/;

export function referenceAddress(target: ReferenceTarget): string | undefined {
  if (target.kind === 'workspace-emoji') {
    return segment(target.workspace, idPattern) &&
      segment(target.shortcode, shortcodePattern)
      ? 'accomplice://emoji/' + target.workspace + '/' + target.shortcode
      : undefined;
  }
  return Object.hasOwn(collections, target.kind) &&
    segment(target.id, idPattern)
    ? 'accomplice://' + collections[target.kind] + '/' + target.id
    : undefined;
}

export function parseReferenceAddress(
  address: string,
): ReferenceTarget | undefined {
  const [scheme, empty, collection, id, shortcode, ...rest] =
    address.split('/');
  if (scheme !== 'accomplice:' || empty !== '' || !id || !idPattern.test(id))
    return undefined;
  if (collection === 'emoji') {
    return shortcode && shortcodePattern.test(shortcode) && rest.length === 0
      ? { kind: 'workspace-emoji', workspace: id, shortcode }
      : undefined;
  }
  if (shortcode !== undefined) return undefined;
  for (const kind of Object.keys(collections) as LinkKind[]) {
    if (collection === collections[kind]) return { kind, id };
  }
  return undefined;
}

export function isInternalDestination(destination: string): boolean {
  // Recognize malformed spellings for fallback only; admission uses the exact address.
  return /^accomplice:/i.test(destination.trimStart().replace(/[\t\r\n]/g, ''));
}

export type DestinationContext = 'link' | 'image' | 'definition';

export type ReferenceCandidate =
  | {
      readonly ok: true;
      readonly target: ReferenceTarget;
      readonly context: 'link' | 'image';
      readonly position?: NonNullable<Node['position']>;
    }
  | {
      readonly ok: false;
      readonly context: DestinationContext;
      readonly target?: ReferenceTarget;
      readonly error: MarkdownFailure;
      readonly position?: NonNullable<Node['position']>;
    };

export function inspectInternal(
  address: string,
  context: DestinationContext,
  alt?: string | null,
  // Reference-style uses can never carry internal targets.
  indirect = false,
  node?: Node,
): ReferenceCandidate {
  const target = parseReferenceAddress(address);
  const location = node?.position ? { position: node.position } : {};
  if (!target)
    return {
      ok: false,
      context,
      error: failure('malformed-reference', node),
      ...location,
    };
  if (
    indirect ||
    context === 'definition' ||
    (target.kind === 'workspace-emoji'
      ? context !== 'image' || alt !== ':' + target.shortcode + ':'
      : context !== 'link')
  ) {
    return {
      ok: false,
      context,
      target,
      error: failure('misplaced-reference', node),
      ...location,
    };
  }
  return { ok: true, context, target, ...location };
}

declare const trusted: unique symbol;
export type TrustedReference = { readonly [trusted]: true };
export type ReferenceEvidence = (target: ReferenceTarget) => boolean;
const tokens = new WeakMap<
  TrustedReference,
  { target: ReferenceTarget; address: string }
>();

export type TrustedReferenceResult =
  | { readonly ok: true; readonly token: TrustedReference }
  | { readonly ok: false; readonly error: MarkdownFailure };

export function createTrustedReference(
  target: ReferenceTarget,
  evidence: ReferenceEvidence,
): TrustedReferenceResult {
  const address = referenceAddress(target);
  const canonical = address && parseReferenceAddress(address);
  if (!address || !canonical)
    return { ok: false, error: failure('malformed-reference') };
  if (evidence(Object.freeze(canonical)) !== true) {
    return { ok: false, error: failure('missing-reference-evidence') };
  }
  const token = Object.freeze({}) as TrustedReference;
  tokens.set(token, { target: canonical, address });
  return { ok: true, token };
}

export function trustedAddress(token: TrustedReference): string | undefined {
  return tokens.get(token)?.address;
}

export function referenceNode(
  token: TrustedReference,
  { label }: { readonly label?: string } = {},
): Link | Image {
  const reference = tokens.get(token);
  if (!reference) throw new TypeError('Expected a trusted reference token');
  const { target, address: url } = reference;
  if (target.kind === 'workspace-emoji') {
    if (label !== undefined)
      throw new TypeError('Workspace emoji do not accept a label');
    return { type: 'image', url, alt: ':' + target.shortcode + ':' };
  }
  return {
    type: 'link',
    url,
    children: [{ type: 'text', value: label ?? url }],
  };
}

export function collectReferenceCandidates(tree: Root): ReferenceCandidate[] {
  const definitions = indexDefinitions(tree);
  const candidates: ReferenceCandidate[] = [];
  walk(tree, (node) => {
    if (
      node.type === 'link' ||
      node.type === 'image' ||
      node.type === 'definition'
    ) {
      if (isInternalDestination(node.url)) {
        candidates.push(
          inspectInternal(
            node.url,
            node.type,
            'alt' in node ? node.alt : undefined,
            false,
            node,
          ),
        );
      }
    } else if (
      node.type === 'linkReference' ||
      node.type === 'imageReference'
    ) {
      const definition = definitions.get(referenceKey(node.identifier));
      if (definition && isInternalDestination(definition.url)) {
        const context = node.type === 'linkReference' ? 'link' : 'image';
        candidates.push(
          inspectInternal(
            definition.url,
            context,
            'alt' in node ? node.alt : undefined,
            true,
            node,
          ),
        );
      }
    }
  });
  return candidates;
}
