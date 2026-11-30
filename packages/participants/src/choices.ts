import type { Importance, Label } from './importance.js';
export type Operation =
  | { operation: 'label-add' | 'label-remove'; label: Label }
  | { operation: 'importance-set'; value: Importance }
  | { operation: 'importance-clear' };
export type Choice = Operation & {
  id: string;
  order: number;
  at: number;
  anchors: string[];
};

export function destination(
  choice: Choice,
  membership: ReadonlyMap<string, string>,
) {
  const destinations = new Set<string>();
  for (const anchor of choice.anchors) {
    const view = membership.get(anchor);
    if (!view) return null;
    destinations.add(view);
  }
  return [...destinations].sort();
}

export function resolveChoices(choices: readonly Choice[]) {
  const labels = new Map<Label, Choice>();
  const settings = new Map<string, Choice>();
  for (const choice of [...choices].sort((a, b) => a.order - b.order)) {
    if ('label' in choice) labels.set(choice.label, choice);
    else settings.set(JSON.stringify([...choice.anchors].sort()), choice);
  }
  const contenders = [...settings.values()].sort((a, b) => b.order - a.order);
  return { labels, winner: contenders[0], contenders };
}
