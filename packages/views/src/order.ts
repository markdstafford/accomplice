import type { ViewDefinition } from '@accomplice/contract';
import { usableFor } from '@accomplice/properties';
import type { Catalog } from './catalog.js';
import { pending, type ViewInput } from './membership.js';

const compare = <T extends string | number>(a: T, b: T) =>
  a < b ? -1 : a > b ? 1 : 0;
export function order(
  view: ViewDefinition,
  catalog: Catalog,
  a: ViewInput,
  b: ViewInput,
): number {
  const keys = [
    ...view.sort,
    { property: 'lastActivityAt', direction: 'desc' },
    { property: 'startedAt', direction: 'asc' },
  ];
  for (const { property, direction } of keys) {
    const def = catalog.get(property);
    if (!def) continue;
    const read = (item: ViewInput) => {
      const value = item.value(property);
      return usableFor(value, def, 'sort') ? value : pending();
    };
    const x = read(a);
    const y = read(b);
    if (x.state !== 'set' || y.state !== 'set') {
      const rank = { set: 0, empty: 1, pending: 2 };
      const delta = rank[x.state] - rank[y.state];
      if (delta) return delta;
      continue;
    }
    const value = (v: unknown) =>
      def.kind === 'choice' ? def.choices.indexOf(String(v)) : Number(v);
    const delta = compare(value(x.value), value(y.value));
    if (delta) return direction === 'desc' ? -delta : delta;
  }
  return (
    compare(a.ref.itemKind, b.ref.itemKind) ||
    compare(a.ref.itemId, b.ref.itemId)
  );
}
