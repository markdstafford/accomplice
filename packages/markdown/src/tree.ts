import type { Definition, Nodes, Parent, Root } from 'mdast';

export function walk(node: Nodes, visit: (node: Nodes) => void): void {
  visit(node);
  if ('children' in node) {
    for (const child of node.children) walk(child, visit);
  }
}

// CommonMark matches on source identifiers, not decoded display labels.
export function referenceKey(identifier: string): string {
  return identifier
    .replace(/[\t\r\n ]+/g, ' ')
    .replace(/^ | $/g, '')
    .toLowerCase()
    .toUpperCase();
}

export function indexDefinitions(tree: Root): ReadonlyMap<string, Definition> {
  const definitions = new Map<string, Definition>();
  walk(tree, (node) => {
    if (node.type !== 'definition') return;
    const key = referenceKey(node.identifier);
    if (!definitions.has(key)) definitions.set(key, node);
  });
  return definitions;
}

export function mapChildren(
  node: Parent,
  rewrite: (child: Nodes, parent: Parent) => readonly Nodes[],
): Nodes[] {
  return (node.children as Nodes[]).flatMap((child) => rewrite(child, node));
}
