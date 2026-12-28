import { expect, test } from 'vitest';
import {
  normalizePropertyDefinition,
  type ItemRef,
  type PropertyDefinitionInput,
} from '@accomplice/properties';
import {
  canGroup,
  groupItems,
  localDay,
  nextLocalDay,
  normalizeTimeZone,
  occurrenceId,
} from './grouping.js';
import { known, pending, type ViewValue } from './membership.js';

const base = {
  itemKind: 'conversation',
  origin: 'rule',
  scope: 'personal',
  name: 'test',
} as const;
const now = Date.parse('2026-06-01T12:00:00Z');
function group(
  def: PropertyDefinitionInput,
  values: ViewValue[],
  options: {
    hideEmpty?: boolean;
    referenceName?: (ref: ItemRef) => string | undefined;
  } = {},
) {
  const definition = normalizePropertyDefinition(def);
  return groupItems({
    catalog: new Map([[def.name, definition]]),
    itemKind: 'conversation',
    property: def.name,
    now,
    zone: 'UTC',
    hideEmpty: false,
    referenceName: () => undefined,
    ...options,
    items: values.map((value, i) => ({
      ref: { itemKind: 'conversation', itemId: String(i) },
      choice: null,
      suppressed: false,
      value: () => value,
    })),
  });
}
const summary = (groups: ReturnType<typeof group>) =>
  groups.map(({ label, items }) => [label, items.map(({ itemId }) => itemId)]);

test('topic duplicates are occurrences only; unreadable labels give a pending occurrence', () => {
  const topics = {
    ...base,
    kind: 'reference',
    targetKind: 'topic',
    multiple: true,
  } as const;
  const ref = (itemId: string) => ({ itemKind: 'topic', itemId });
  const values = [
    known([ref('launch'), ref('docs'), ref('docs'), ref('unreadable')]),
    known([ref('docs')]),
    known(null),
    pending(),
  ];
  const groups = group(topics, values, {
    referenceName: ({ itemId }) => ({ launch: 'Launch', docs: 'Docs' })[itemId],
  });
  expect(summary(groups)).toEqual([
    ['Docs', ['0', '1']],
    ['Launch', ['0']],
    ['Empty', ['2']],
    ['Not yet known', ['0', '3']],
  ]);
  const renamed = group(topics, values, {
    referenceName: ({ itemId }) =>
      ({ launch: 'A new name', docs: 'Docs' })[itemId],
  });
  expect(renamed[0]?.id).toBe(groups[1]?.id);
  expect(occurrenceId(groups[0]!.id, groups[0]!.items[0]!)).not.toBe(
    occurrenceId(groups[1]!.id, groups[1]!.items[0]!),
  );
  const equal = group(topics, [known([ref('launch'), ref('docs')])], {
    referenceName: () => 'Same',
  });
  expect(equal.map(({ id }) => id)).toEqual(
    groups.slice(0, 2).map(({ id }) => id),
  );
});

test('finite choice, labels, flags and ranges follow definition order and empty preference', () => {
  expect(
    summary(
      group(
        {
          ...base,
          kind: 'choice',
          choices: ['input', 'watch', 'none'],
          staleUsableForViewOps: false,
        },
        [known('watch', true), known('none'), known(null)],
      ),
    ),
  ).toEqual([
    ['input', []],
    ['watch', []],
    ['none', ['1']],
    ['Empty', ['2']],
    ['Not yet known', ['0']],
  ]);
  expect(
    summary(
      group({ ...base, kind: 'labels', labels: ['Z', 'A'] }, [
        known(['A', 'Z']),
        known(['Z']),
      ]),
    ),
  ).toEqual([
    ['Z', ['0', '1']],
    ['A', ['0']],
  ]);
  expect(
    summary(
      group({ ...base, kind: 'flag' }, [known(false)], { hideEmpty: true }),
    ),
  ).toEqual([['False', ['0']]]);
  const ranges = [
    { id: 'small', label: 'Fewer than 10', lower: null, upper: 10 },
    { id: 'mid', label: '10–49', lower: 10, upper: 50 },
    { id: 'large', label: '50 or more', lower: 50, upper: null },
  ];
  expect(
    summary(
      group({ ...base, kind: 'number', groupRanges: ranges }, [
        known(9),
        known(10),
        known(49),
        known(50),
      ]),
    ),
  ).toEqual([
    ['Fewer than 10', ['0']],
    ['10–49', ['1', '2']],
    ['50 or more', ['3']],
  ]);
  expect(() =>
    normalizePropertyDefinition({
      ...base,
      kind: 'number',
      groupRanges: [ranges[0]!, { ...ranges[2]!, lower: 11 }],
    }),
  ).toThrow();
  expect(
    canGroup(normalizePropertyDefinition({ ...base, kind: 'number' })),
  ).toBe(false);
  expect(canGroup(normalizePropertyDefinition({ ...base, kind: 'text' }))).toBe(
    false,
  );
});

test('yesterday wins at the week/month boundary; a future timestamp stays in Today', () => {
  const dates = ['2026-06-02', '2026-05-31', '2026-05-29', '2026-05-22'].map(
    (v) => known(Date.parse(v)),
  );
  expect(summary(group({ ...base, kind: 'date' }, dates))).toEqual([
    ['Today', ['0']],
    ['Yesterday', ['1']],
    ['Earlier this week', []],
    ['Last week', ['2']],
    ['Earlier this month', []],
    ['Older', ['3']],
  ]);
  expect(normalizeTimeZone('+08:00')).toBeUndefined();
  expect(normalizeTimeZone('Mars/Valley')).toBeUndefined();
  expect(normalizeTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
  expect(
    nextLocalDay(Date.parse('2026-03-08T08:00Z'), 'America/Los_Angeles'),
  ).toBe(Date.parse('2026-03-09T07:00Z'));
  expect(
    nextLocalDay(Date.parse('2026-11-01T07:00Z'), 'America/Los_Angeles'),
  ).toBe(Date.parse('2026-11-02T08:00Z'));
});

test.each([
  ['a plain day', 'UTC', '2026-07-01T13:00Z', '2026-07-01', 24],
  ['23 hours', 'America/Los_Angeles', '2026-03-08T20:00Z', '2026-03-08', 23],
  ['25 hours', 'America/Los_Angeles', '2026-11-01T20:00Z', '2026-11-01', 25],
  // The clocks go from midnight to 1:00, so the date starts at 1:00.
  ['no midnight', 'Africa/Cairo', '2026-04-24T12:00Z', '2026-04-24', 23],
  // Samoa skipped December 30.
  ['before a gap', 'Pacific/Apia', '2011-12-30T09:59Z', '2011-12-29', 24],
  ['after a gap', 'Pacific/Apia', '2011-12-30T10:00Z', '2011-12-31', 24],
])('a local day is as long as it is: %s', (_, zone, at, date, hours) => {
  const day = localDay(Date.parse(at), zone);
  expect(day.date).toBe(date);
  expect(day.end - day.start).toBe(hours * 3_600_000);
  // Each of its instants gives the same day, and its neighbors do not.
  expect(localDay(day.start, zone)).toEqual(day);
  expect(localDay(day.end - 1, zone)).toEqual(day);
  expect(localDay(day.start - 1, zone).end).toBe(day.start);
  expect(localDay(day.end, zone).start).toBe(day.end);
});
