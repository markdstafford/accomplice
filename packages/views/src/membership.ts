import type { ViewDefinition } from '@accomplice/contract';
import {
  usableFor,
  type ItemRef,
  type PropertyPayload,
  type ValueState,
} from '@accomplice/properties';
import type { Catalog } from './catalog.js';

export type ViewValue = ValueState & { stale: boolean };
export interface ViewInput {
  readonly ref: ItemRef;
  readonly suppressed: boolean;
  readonly choice: 'done' | 'mute' | null;
  value(property: string): ViewValue;
}
export interface ViewReadPort {
  visible(ref: ItemRef): boolean;
  allVisible?(refs: readonly ItemRef[]): boolean;
  accessUnavailable?(ref: ItemRef): boolean;
  referenceName?(ref: ItemRef): string | undefined;
  read(ref: ItemRef): ViewInput;
}
const equal = (a: PropertyPayload, b: unknown) =>
  typeof a === 'object' && 'itemId' in a && 'itemKind' in a
    ? typeof b === 'object' &&
      b !== null &&
      'itemId' in b &&
      'itemKind' in b &&
      a.itemId === b.itemId &&
      a.itemKind === b.itemKind
    : a === b;
export const pending = (): ViewValue => ({
  state: 'pending',
  pendingReason: 'never-computed',
  stale: false,
});
export const known = (
  value: PropertyPayload | null,
  stale = false,
): ViewValue =>
  value === null ? { state: 'empty', stale } : { state: 'set', value, stale };
export function hasActivitySinceOpened(
  activity: ViewValue,
  opened: ViewValue,
): ViewValue {
  if (opened.state === 'pending' || activity.state === 'pending')
    return pending();
  if (opened.state === 'empty') return known(true);
  return known(
    activity.state === 'set' && Number(activity.value) > Number(opened.value),
  );
}
export function matches(
  view: ViewDefinition,
  item: ViewInput,
  catalog: Catalog,
): boolean {
  const conditions = view.filter?.conditions ?? [];
  const test = ({
    property,
    operator,
    operands: [first, last],
  }: (typeof conditions)[number]) => {
    const def = catalog.get(property);
    if (!def) return false;
    const value = item.value(property);
    if (!usableFor(value, def, 'filter') || value.state === 'pending')
      return false;
    if (operator === 'empty') return value.state === 'empty';
    if (operator === 'notEmpty') return value.state === 'set';
    if (value.state === 'empty')
      return operator === 'isNot' || operator === 'notContains';
    const current = value.value;
    const contains = () =>
      Array.isArray(current) &&
      current.some((entry: PropertyPayload) => equal(entry, first));
    switch (operator) {
      case 'is':
        return equal(current, first);
      case 'isNot':
        return !equal(current, first);
      case 'contains':
        return contains();
      case 'notContains':
        return !contains();
      case 'before':
        return Number(current) < Number(first);
      case 'after':
        return Number(current) > Number(first);
      case 'between':
        return (
          Number(first) <= Number(current) && Number(current) <= Number(last)
        );
    }
  };
  if (
    item.suppressed &&
    !conditions.some(
      (c) =>
        c.property === 'activeChoice' &&
        c.operator === 'is' &&
        c.operands[0] === item.choice &&
        test(c),
    )
  )
    return false;
  return view.filter?.match === 'anyOf'
    ? conditions.some(test)
    : conditions.every(test);
}
export function member(
  view: ViewDefinition,
  ref: ItemRef,
  port: ViewReadPort,
  catalog: Catalog,
) {
  if (
    (view.itemKind !== 'eligible' && view.itemKind !== ref.itemKind) ||
    !port.visible(ref)
  )
    return;
  const item = port.read(ref);
  if (!matches(view, item, catalog)) return;
  const unread = item.value('hasActivitySinceOpened');
  return { item, unread: unread.state === 'set' && unread.value === true };
}
