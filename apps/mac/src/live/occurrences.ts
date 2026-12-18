import type { ViewRow, ViewGroup } from '@accomplice/contract';
import { itemKey } from './reducer.js';

export interface Occurrence {
  key: string;
  item: string;
}

export function occurrenceKey(
  row: Pick<ViewRow, 'itemRef' | 'occurrenceId'>,
): string {
  return row.occurrenceId && row.occurrenceId !== row.itemRef.id
    ? JSON.stringify([row.occurrenceId, row.itemRef.kind, row.itemRef.id])
    : itemKey(row.itemRef);
}

export function displayRows(
  rows: readonly ViewRow[],
  groups: readonly ViewGroup[] | undefined,
) {
  if (!groups) return [...rows];
  const byItem = new Map(rows.map((row) => [itemKey(row.itemRef), row]));
  return groups.flatMap(({ id, items }) =>
    items.flatMap((ref) => {
      const row = byItem.get(itemKey(ref));
      return row ? [{ ...row, occurrenceId: id }] : [];
    }),
  );
}

export function pickOccurrence(
  selected: string | undefined,
  previous: readonly Occurrence[],
  current: readonly Occurrence[],
  advance = false,
) {
  if (!selected) return;
  const byKey = new Map(current.map((row) => [row.key, row]));
  const first = new Map<string, string>();
  for (const row of current)
    if (!first.has(row.item)) first.set(row.item, row.key);
  if (!advance && byKey.has(selected)) return selected;
  const index = previous.findIndex(({ key }) => key === selected);
  const origin = previous[index];
  if (!origin) return;
  if (!advance && first.has(origin.item)) return first.get(origin.item);
  for (const row of [
    ...previous.slice(index + 1),
    ...previous.slice(0, index).reverse(),
  ]) {
    if (row.item === origin.item) continue;
    const match = byKey.get(row.key)?.key ?? first.get(row.item);
    if (match) return match;
  }
}

export function actedOccurrence(
  origin: { item: string; occurrence?: string },
  previous: readonly Occurrence[],
  current: readonly Occurrence[],
  intent: 'advance' | 'stay' | 'return',
) {
  const same =
    current.find(
      ({ key, item }) => key === origin.occurrence && item === origin.item,
    )?.key ?? current.find(({ item }) => item === origin.item)?.key;
  if (intent === 'return' || (intent === 'stay' && same)) return same;
  const start =
    previous.find(({ key }) => key === origin.occurrence) ??
    previous.find(({ item }) => item === origin.item);
  return (
    pickOccurrence(start?.key, previous, current, true) ??
    current.find(({ item }) => item !== origin.item)?.key ??
    same
  );
}
