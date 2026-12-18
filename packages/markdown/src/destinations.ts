import {
  inspectInternal,
  isInternalDestination,
  parseReferenceAddress,
  type DestinationContext,
  type MarkdownFailureKind,
  type ReferenceTarget,
} from './references.js';

export type DestinationClassification =
  | { readonly kind: 'external'; readonly destination: string }
  | { readonly kind: 'internal'; readonly target: ReferenceTarget }
  | { readonly kind: 'denied'; readonly reason: MarkdownFailureKind };

/** Classify a Markdown-decoded destination without authorizing or following it. */
export function classifyDestination(
  destination: string,
  context: DestinationContext,
  {
    alt,
    indirect = false,
  }: {
    readonly alt?: string | null | undefined;
    readonly indirect?: boolean;
  } = {},
): DestinationClassification {
  const denied = { kind: 'denied', reason: 'denied-destination' } as const;
  if (isInternalDestination(destination)) {
    const candidate = inspectInternal(destination, context, alt, indirect);
    return candidate.ok
      ? { kind: 'internal', target: candidate.target }
      : { kind: 'denied', reason: candidate.error.kind };
  }
  if (destination !== destination.trim() || destination.includes('\\'))
    return denied;
  for (let index = 0; index < destination.length; index++) {
    const code = destination.charCodeAt(index);
    if (code < 32 || code === 127) return denied;
  }

  const authority = /^https?:\/\/([^/?#]+)/i.exec(destination)?.[1];
  if (
    authority &&
    !authority.includes('@') &&
    (context !== 'image' || /^https:/i.test(destination))
  ) {
    try {
      const parsed = new URL(destination);
      if (parsed.hostname && !parsed.username && !parsed.password)
        return { kind: 'external', destination };
    } catch {
      return denied;
    }
  }
  if (context !== 'image' && /^mailto:[^?#]+$/i.test(destination))
    return { kind: 'external', destination };
  return denied;
}

export function internalLinkFallback(destination: string): string {
  switch (parseReferenceAddress(destination)?.kind) {
    case 'account':
      return '@someone';
    case 'place':
      return '#channel';
    case 'conversation':
      return 'conversation';
    case 'participant':
      return 'participant';
    default:
      return 'reference';
  }
}

export function internalImageFallback(
  destination: string,
  alt: string,
): string {
  const target = parseReferenceAddress(destination);
  return target?.kind === 'workspace-emoji' &&
    alt === ':' + target.shortcode + ':'
    ? alt
    : ':emoji:';
}
