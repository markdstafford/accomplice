import { createHash } from 'node:crypto';
import {
  groupMembershipSteps,
  operationsFor,
  type ItemRef,
  type PropertyDefinition,
} from '@accomplice/properties';
import type { Catalog } from './catalog.js';
import type { ViewInput, ViewValue } from './membership.js';

const dayMs = 86_400_000;
const dateLabels = [
  'Today',
  'Yesterday',
  'Earlier this week',
  'Last week',
  'Earlier this month',
  'Older',
] as const;

export function normalizeTimeZone(value: string): string | undefined {
  if (!/^[A-Za-z][A-Za-z0-9_/+-]*$/.test(value)) return;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    return;
  }
}

function calendar(zone: string) {
  const format = new Intl.DateTimeFormat('en', {
    timeZone: zone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    era: 'short',
  });
  return (time: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(time).map(({ type, value }) => [type, value]),
    );
    const date = new Date(0);
    date.setUTCFullYear(
      parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
    );
    return {
      day: Math.floor(+date / dayMs),
      monthDay: Number(parts.day),
      weekday: date.getUTCDay(),
    };
  };
}

export function groupingDateChanged(now: number, zone: string) {
  const date = calendar(zone);
  const capturedDay = date(now).day;
  return (at: number) => date(at).day !== capturedDay;
}

/** The first instant after `low` that passes, given that `high` does. */
function firstInstant(
  low: number,
  high: number,
  passes: (time: number) => boolean,
) {
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (passes(mid)) high = mid;
    else low = mid;
  }
  return high;
}

export function nextLocalDay(now: number, zone: string): number {
  const date = calendar(zone);
  const current = date(now).day;
  // Search for the first change in local date, not an elapsed 24 hours.
  return firstInstant(now, now + 2 * dayMs, (time) => date(time).day > current);
}

/** The local date at `now`, from its first real instant to the next date's. */
export function localDay(now: number, zone: string) {
  const date = calendar(zone);
  const { day } = date(now);
  return {
    date: new Date(day * dayMs).toISOString().slice(0, 10),
    start: firstInstant(now - 2 * dayMs, now, (time) => date(time).day >= day),
    end: nextLocalDay(now, zone),
  };
}

function periodFor(now: number, zone: string) {
  const date = calendar(zone);
  const today = date(now);
  const week = today.day - ((today.weekday + 6) % 7);
  const month = today.day - today.monthDay + 1;
  return (timestamp: number): string => {
    if (timestamp > now) return '0';
    const { day } = date(timestamp);
    return String(
      day >= today.day
        ? 0
        : day === today.day - 1
          ? 1
          : day >= week
            ? 2
            : day >= week - 7
              ? 3
              : day >= month
                ? 4
                : 5,
    );
  };
}

const hash = (prefix: string, identity: unknown[]) =>
  prefix +
  '-' +
  createHash('sha256').update(JSON.stringify(identity)).digest('base64url');
/** Date-group publications are only reusable within their writer calendar day. */
export const groupingBasis = (
  definition: PropertyDefinition | undefined,
  now: number,
  zone: string,
) =>
  definition?.kind === 'date'
    ? hash('d', [zone, calendar(zone)(now).day])
    : 'fixed';

export const groupId = (property: string, bucket: unknown[]) =>
  hash('g', [property, ...bucket]);
export const occurrenceId = (group: string, item: ItemRef) =>
  hash('o', [group, item.itemKind, item.itemId]);

export function canGroup(def: PropertyDefinition) {
  return (
    !!operationsFor(def).group && (def.kind !== 'number' || !!def.groupRanges)
  );
}

export interface Group {
  id: string;
  label: string;
  items: ItemRef[];
}
const names = new Intl.Collator('en-US', { sensitivity: 'variant' });
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type GroupInput = {
  catalog: Catalog;
  property: string;
  itemKind: string;
  now: number;
  zone: string;
  hideEmpty: boolean;
};

type Entry = [string, Group];
const compareReference = ([a, first]: Entry, [b, second]: Entry) =>
  names.compare(first.label, second.label) || compareId(a, b);

/** Bottom-up merge, yielding between comparisons and moves. */
function* sortedReferences(entries: Iterable<Entry>): Generator<void, Entry[]> {
  let from: Entry[] = [];
  for (const entry of entries) {
    from.push(entry);
    yield;
  }
  for (let width = 1; width < from.length; width *= 2) {
    const to: Entry[] = [];
    for (let start = 0; start < from.length; start += width * 2) {
      const middle = Math.min(start + width, from.length);
      const end = Math.min(middle + width, from.length);
      let a = start;
      let b = middle;
      while (a < middle || b < end) {
        to.push(
          b === end || (a < middle && compareReference(from[a]!, from[b]!) <= 0)
            ? from[a++]!
            : from[b++]!,
        );
        yield;
      }
    }
    from = to;
  }
  return from;
}

export function groupingAccumulator(input: GroupInput) {
  const { property, hideEmpty } = input;
  const def = input.catalog.get(property);
  if (
    !def ||
    !canGroup(def) ||
    (input.itemKind !== 'eligible' && def.itemKind !== input.itemKind)
  )
    throw new TypeError('Property cannot group this view');
  const finite: [string | boolean, string][] =
    def.kind === 'choice'
      ? def.choices.map((v) => [v, v])
      : def.kind === 'labels'
        ? def.labels.map((v) => [v, v])
        : def.kind === 'flag'
          ? [
              [true, 'True'],
              [false, 'False'],
            ]
          : def.kind === 'date'
            ? dateLabels.map((label, i) => [String(i), label])
            : def.kind === 'number'
              ? def.groupRanges!.map(({ id, label }) => [id, label])
              : [];
  const groups = new Map(
    finite.map(([id, label]) => [
      id,
      {
        id: groupId(property, ['value', id]),
        label,
        items: [] as ItemRef[],
      },
    ]),
  );
  const references = new Map<string, Group>();
  const empty = {
    id: groupId(property, ['empty']),
    label: 'Empty',
    items: [] as ItemRef[],
  };
  const pending = {
    id: groupId(property, ['pending']),
    label: 'Not yet known',
    items: [] as ItemRef[],
  };
  const period =
    def.kind === 'date' ? periodFor(input.now, input.zone) : undefined;
  const range =
    def.kind === 'number'
      ? (n: number) =>
          def.groupRanges!.find(
            ({ lower, upper }) =>
              (lower === null || n >= lower) && (upper === null || n < upper),
          )!.id
      : undefined;
  return {
    *add(
      item: ItemRef,
      value: ViewValue,
      referenceName: (ref: ItemRef) => Generator<void, string | undefined>,
    ): Generator<void> {
      const memberships = new Set<Group>();
      for (const bucket of groupMembershipSteps(value, def, {
        ...(period ? { period } : {}),
        ...(range ? { range } : {}),
      })) {
        yield;
        if (bucket.kind === 'empty') memberships.add(empty);
        else if (bucket.kind !== 'value') memberships.add(pending);
        else if (typeof bucket.value === 'object') {
          const { itemKind, itemId } = bucket.value;
          const identity = itemKind + ':' + itemId;
          let group = references.get(identity);
          if (!group) {
            const label = yield* referenceName(bucket.value);
            if (!label) {
              memberships.add(pending);
              continue;
            }
            group = {
              id: groupId(property, ['reference', itemKind, itemId]),
              label,
              items: [],
            };
            references.set(identity, group);
          }
          memberships.add(group);
        } else
          memberships.add(
            groups.get(bucket.value as string | boolean) ?? pending,
          );
      }
      for (const group of memberships) {
        group.items.push({ itemKind: item.itemKind, itemId: item.itemId });
        yield;
      }
    },
    *finish(): Generator<void, Group[]> {
      const result: Group[] = [];
      for (const group of groups.values()) {
        if (group.items.length || !hideEmpty) result.push(group);
        yield;
      }
      for (const [, group] of yield* sortedReferences(references)) {
        result.push(group);
        yield;
      }
      for (const group of [empty, pending])
        if (group.items.length) result.push(group);
      return result;
    },
    finishSynchronously(): Group[] {
      return [
        ...Array.from(groups.values()).filter(
          ({ items }) => items.length || !hideEmpty,
        ),
        ...Array.from(references)
          .sort(compareReference)
          .map(([, group]) => group),
        ...[empty, pending].filter(({ items }) => items.length),
      ];
    },
  };
}

export function groupItems(
  input: GroupInput & {
    items: Iterable<ViewInput>;
    referenceName(ref: ItemRef): string | undefined;
    check?: () => void;
  },
): Group[] {
  const accumulator = groupingAccumulator(input);
  function* referenceName(ref: ItemRef): Generator<void, string | undefined> {
    yield;
    return input.referenceName(ref);
  }
  for (const item of input.items) {
    input.check?.();
    const add = accumulator.add(
      item.ref,
      item.value(input.property),
      referenceName,
    );
    while (!add.next().done) input.check?.();
  }
  return accumulator.finishSynchronously();
}
