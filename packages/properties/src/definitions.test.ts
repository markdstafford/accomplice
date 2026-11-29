import { expect, test } from 'vitest';
import {
  Properties,
  groupMemberships,
  operationsFor,
  propertyJobType,
  propertyKey,
  usableFor,
  valueSchema,
  type Operation,
  type Operations,
  type PropertyDefinitionInput,
  type ValueState,
} from './index.js';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';

const item = { itemKind: 'fixture', itemId: 'a.b-c_1' };
const target = { itemKind: 'target', itemId: 'one' };
const another = { itemKind: 'target', itemId: 'two' };
const common = {
  itemKind: 'fixture',
  origin: 'user',
  scope: 'personal',
} as const;
type KindOptions<T = PropertyDefinitionInput> =
  T extends PropertyDefinitionInput
    ? Omit<T, keyof typeof common | 'name'>
    : never;
const cases = [
  {
    input: { kind: 'choice', choices: ['low', 'high'] },
    valid: ['low', 'high'],
    invalid: ['other', 1],
    modes: ['value', 'declaration-order', 'value', false],
  },
  {
    input: { kind: 'labels', labels: ['red', 'blue'] },
    valid: [['red'], ['blue', 'red']],
    invalid: [[], ['red', 'red'], ['other'], 'red'],
    modes: ['value', false, 'each-label', false],
  },
  {
    input: { kind: 'flag' },
    valid: [false, true],
    invalid: [0, 'false', null],
    modes: ['value', 'value', 'value', false],
  },
  {
    input: { kind: 'reference', targetKind: 'target' },
    valid: [target],
    invalid: [
      item,
      [target],
      { ...target, itemId: 'bad:part' },
      { ...target, note: 'extra' },
    ],
    modes: ['item', false, 'item', 'item-name'],
  },
  {
    input: { kind: 'reference', targetKind: 'target', multiple: true },
    valid: [[target, another]],
    invalid: [[], [target, target], [item], target],
    modes: ['item', false, 'item', 'item-name'],
  },
  {
    input: { kind: 'date' },
    valid: [0, -8_640_000_000_000_000, 8_640_000_000_000_000],
    invalid: [0.5, 8_640_000_000_000_001, '2026-11-29'],
    modes: ['range', 'value', 'period', false],
  },
  {
    input: { kind: 'number' },
    valid: [0, -2, 0.5],
    invalid: ['1', NaN, Infinity],
    modes: ['range', 'value', 'range', false],
  },
  {
    input: { kind: 'text' },
    valid: ['', 'search me'],
    invalid: [false, 0],
    modes: [false, false, false, 'text'],
  },
] satisfies {
  input: KindOptions;
  valid: unknown[];
  invalid: unknown[];
  modes: [
    Operations['filter'],
    Operations['sort'],
    Operations['group'],
    Operations['search'],
  ];
}[];

function registry() {
  const db = new ApplicationDatabase(':memory:');
  const properties = new Properties(db, new Jobs(db));
  properties.registerItemKind('fixture', ({ itemId }) => `test:item:${itemId}`);
  properties.registerItemKind(
    'target',
    ({ itemId }) => `test:target:${itemId}`,
  );
  return { db, properties };
}

test.each(cases)(
  'validates and exposes the complete operations matrix: $input.kind',
  ({ input, valid, invalid, modes }) => {
    const { properties, db } = registry();
    try {
      const def = properties.defineProperty({
        ...common,
        name: 'example',
        ...input,
      });
      const schema = valueSchema(def);
      for (const value of valid)
        expect(schema.safeParse(value).success).toBe(true);
      for (const value of invalid)
        expect(schema.safeParse(value).success).toBe(false);
      const optOut = properties.defineProperty({
        ...common,
        name: 'optout',
        ...input,
        staleUsableForViewOps: false,
      });
      const ops: Operation[] = ['filter', 'sort', 'group', 'search'];
      for (const [i, op] of ops.entries()) {
        const allowed = !!modes[i];
        expect(operationsFor(def)[op]).toBe(modes[i]);
        const states: ValueState[] = [
          { state: 'empty' },
          { state: 'set', value: schema.parse(valid[0]) },
          { state: 'pending', pendingReason: 'never-computed' },
          { state: 'pending', pendingReason: 'withdrawn' },
        ];
        for (const value of states) {
          expect(usableFor({ ...value, stale: false }, def, op)).toBe(
            allowed && value.state !== 'pending',
          );
          expect(usableFor({ ...value, stale: true }, def, op)).toBe(
            allowed && value.state !== 'pending',
          );
          expect(usableFor({ ...value, stale: true }, optOut, op)).toBe(
            allowed && value.state !== 'pending' && op === 'search',
          );
        }
      }
    } finally {
      db.close();
    }
  },
);

test('emits all memberships and distinguishes absence, pending, and stale opt-out', () => {
  const { db, properties } = registry();
  try {
    const refs = properties.defineProperty({
      ...common,
      name: 'refs',
      kind: 'reference',
      targetKind: 'target',
      multiple: true,
    });
    const labels = properties.defineProperty({
      ...common,
      name: 'labels',
      kind: 'labels',
      labels: ['a', 'b'],
      staleUsableForViewOps: false,
    });
    const num = properties.defineProperty({
      ...common,
      name: 'num',
      kind: 'number',
    });
    const date = properties.defineProperty({
      ...common,
      name: 'date',
      kind: 'date',
    });
    const text = properties.defineProperty({
      ...common,
      name: 'text',
      kind: 'text',
    });
    expect(
      groupMemberships(
        { state: 'set', value: [target, another], stale: true },
        refs,
      ),
    ).toEqual([
      { kind: 'value', value: target },
      { kind: 'value', value: another },
    ]);
    expect(
      groupMemberships(
        { state: 'set', value: ['a', 'b'], stale: false },
        labels,
      ),
    ).toEqual([
      { kind: 'value', value: 'a' },
      { kind: 'value', value: 'b' },
    ]);
    expect(
      groupMemberships({ state: 'set', value: ['a'], stale: true }, labels),
    ).toEqual([{ kind: 'not-yet-known' }]);
    expect(groupMemberships({ state: 'empty', stale: true }, refs)).toEqual([
      { kind: 'empty' },
    ]);
    expect(
      groupMemberships(
        { state: 'pending', pendingReason: 'never-computed', stale: false },
        labels,
      ),
    ).toEqual([{ kind: 'not-yet-known' }]);
    expect(groupMemberships({ state: 'empty', stale: false }, text)).toEqual(
      [],
    );
    expect(
      groupMemberships({ state: 'set', value: 4, stale: false }, num, {
        range: (n) => (n < 10 ? 'small' : 'large'),
      }),
    ).toEqual([{ kind: 'value', value: 'small' }]);
    expect(
      groupMemberships({ state: 'set', value: 0, stale: false }, date, {
        period: (n) => String(new Date(n).getUTCFullYear()),
      }),
    ).toEqual([{ kind: 'value', value: '1970' }]);
  } finally {
    db.close();
  }
});

test('rejects invalid definitions and encodes unambiguous bounded identifiers', () => {
  const { db, properties } = registry();
  try {
    const text = { ...common, name: 'example', kind: 'text' } as const;
    expect(properties.defineProperty(text).staleUsableForViewOps).toBe(false);
    for (const invalid of [
      text,
      { ...text, name: 'x:y' },
      { ...text, itemKind: 'missing' },
      { ...text, name: 'x'.repeat(56) },
      { ...text, name: 'search', staleUsableForViewOps: true },
      { ...text, name: 'undefined-option', choices: ['a'] },
      {
        ...common,
        name: 'related',
        kind: 'reference',
        targetKind: 'unregistered',
      },
      { ...common, name: 'choice', kind: 'choice', choices: ['a', 'a'] },
      { ...common, name: 'labels', kind: 'labels', labels: ['a', 'a'] },
      {
        ...common,
        scope: 'shared',
        origin: 'rule',
        name: 'shared',
        kind: 'flag',
        correctable: true,
      },
      { ...common, name: 'authored', kind: 'flag', correctable: true },
    ])
      expect(() =>
        properties.defineProperty(invalid as PropertyDefinitionInput),
      ).toThrow();
    expect(() =>
      properties.registerItemKind('fixture', () => 'test:other'),
    ).toThrow('item kind');
    expect(propertyKey(item, 'priority')).toBe(
      'property:fixture:a.b-c_1:priority',
    );
    expect(propertyJobType('fixture', 'priority')).toBe(
      'property.fixture.priority',
    );
    expect(() => propertyKey({ ...item, itemId: 'x:y' }, 'priority')).toThrow(
      'property identity',
    );
    expect(() => propertyJobType('fixture.part', 'priority')).toThrow(
      'property identity',
    );
    expect(() =>
      propertyKey({ ...item, itemId: 'x'.repeat(129) }, 'priority'),
    ).toThrow('property identity');
    properties.seal();
    expect(() => properties.defineProperty({ ...text, name: 'late' })).toThrow(
      'registration is closed',
    );
  } finally {
    db.close();
  }
});
