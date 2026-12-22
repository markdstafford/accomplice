import type { Nodes, Root } from 'mdast';
import { parseMarkdown } from './dialect.js';
import { internalImageFallback, internalLinkFallback } from './destinations.js';
import { isInternalDestination } from './references.js';
import { indexDefinitions, referenceKey } from './tree.js';

export function projectPlainText(tree: Root, resolved = false): string {
  const definitions = indexDefinitions(tree);
  const parts: string[] = [];

  function append(node: Nodes): void {
    switch (node.type) {
      case 'definition':
      case 'footnoteDefinition':
      case 'footnoteReference':
      case 'html':
        return;
      case 'text':
      case 'inlineCode':
        parts.push(node.value);
        return;
      case 'code':
        parts.push(' ', node.value, ' ');
        return;
      case 'break':
      case 'thematicBreak':
        parts.push(' ');
        return;
      case 'image':
        parts.push(
          isInternalDestination(node.url)
            ? internalImageFallback(node.url, node.alt ?? '')
            : (node.alt ?? ''),
        );
        return;
      case 'imageReference': {
        const url = definitions.get(referenceKey(node.identifier))?.url;
        parts.push(
          url && isInternalDestination(url)
            ? internalImageFallback(url, node.alt ?? '')
            : (node.alt ?? ''),
        );
        return;
      }
      case 'link':
      case 'linkReference': {
        const url =
          node.type === 'link'
            ? node.url
            : definitions.get(referenceKey(node.identifier))?.url;
        if (!resolved && url && isInternalDestination(url))
          parts.push(internalLinkFallback(url));
        else for (const child of node.children) append(child);
        return;
      }
      case 'emphasis':
      case 'strong':
      case 'delete':
        for (const child of node.children) append(child);
        return;
      default:
        if ('children' in node) {
          parts.push(' ');
          for (const child of node.children) append(child);
          parts.push(' ');
        }
    }
  }

  append(tree);
  return parts.join('').replace(/\s+/gu, ' ').trim();
}

export function extractPlainText(body: string): string {
  return projectPlainText(parseMarkdown(body));
}
