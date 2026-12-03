import { describe, expect, test, vi } from 'vitest';
import { builtinDefinition, conversationCatalog } from './catalog.js';
import { definitionSchema } from './model.js';
import {
  hasActivitySinceOpened,
  known,
  member,
  pending,
  type ViewInput,
  type ViewValue,
} from './membership.js';
import { order } from './order.js';
import { placementDiff } from './projection.js';

const catalog = conversationCatalog((name) => {
  const kind =
    name === 'startedAt' || name === 'lastActivityAt' ? 'date' : 'text';
  return {
    name,
    kind,
    itemKind: 'conversation',
    origin: 'rule',
    scope: 'shared',
    correctable: false,
    staleUsableForViewOps: kind === 'date',
  };
});
const view = (key: 'all' | 'todo' | 'catch-up') =>
  builtinDefinition('fixture', key);
const schema = definitionSchema(
  new Map([
    ['conversation', catalog],
    ['eligible', catalog],
  ]),
);
function row(
  itemId: string,
  values: Record<string, ViewValue> = {},
  choice: ViewInput['choice'] = null,
): ViewInput {
  return {
    ref: { itemKind: 'conversation', itemId },
    suppressed: !!choice,
    choice,
    value: (property) => values[property] ?? pending(),
  };
}
const port = (r: ViewInput, visible = true) => ({
  visible: () => visible,
  read: vi.fn(() => r),
});

describe('view definitions and membership', () => {
  test('validates builtin definitions and rejects text sorting, unknown choices, wrong arity and invalid preview widths', () => {
    for (const key of ['all', 'todo', 'catch-up'] as const)
      expect(schema.safeParse(view(key)).success).toBe(true);
    const base = view('all');
    expect(
      schema.safeParse({
        ...base,
        sort: [{ property: 'title', direction: 'asc' }],
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...base, group: 'title' }).success).toBe(false);
    expect(
      schema.safeParse({ ...base, sort: [...base.sort, ...base.sort] }).success,
    ).toBe(false);
    for (const previewWidth of [0, 1, -1, Infinity, NaN])
      expect(schema.safeParse({ ...base, previewWidth }).success).toBe(false);
    for (const operands of [['urgent'], [], ['high', 'low'], [3]]) {
      expect(
        schema.safeParse({
          ...base,
          filter: {
            match: 'anyOf',
            conditions: [{ property: 'importance', operator: 'is', operands }],
          },
        }).success,
      ).toBe(false);
    }
  });
  test('checks visibility first and requires an explicit positive active choice to waive suppression', () => {
    const r = row(
      'a',
      { activeChoice: known('mute'), attention: known('watch') },
      'mute',
    );
    const hidden = port(r, false);
    expect(member(view('all'), r.ref, hidden, catalog)).toBeUndefined();
    expect(hidden.read).not.toHaveBeenCalled();
    const base = view('all');
    const condition = {
      property: 'activeChoice',
      operator: 'isNot' as const,
      operands: ['done'],
    };
    const watch = {
      property: 'attention',
      operator: 'is' as const,
      operands: ['watch'],
    };
    expect(
      member(
        { ...base, filter: { match: 'anyOf', conditions: [condition, watch] } },
        r.ref,
        port(r),
        catalog,
      ),
    ).toBeUndefined();
    const allowed = {
      ...base,
      filter: {
        match: 'anyOf' as const,
        conditions: [
          { ...condition, operator: 'is' as const, operands: ['mute'] },
          watch,
        ],
      },
    };
    expect(member(allowed, r.ref, port(r), catalog)?.item).toBe(r);
    const breakthrough = { ...r, suppressed: false };
    expect(member(base, r.ref, port(breakthrough), catalog)?.item).toBe(
      breakthrough,
    );
  });
  test('pending never satisfies negative filters; another known branch can; stale structured values stay usable', () => {
    const r = row('a', { importance: known('high', true) });
    const conditions = [
      {
        property: 'attention',
        operator: 'isNot' as const,
        operands: ['input'],
      },
      { property: 'importance', operator: 'is' as const, operands: ['high'] },
    ];
    const base = view('all');
    expect(
      member(
        { ...base, filter: { match: 'allOf', conditions } },
        r.ref,
        port(r),
        catalog,
      ),
    ).toBeUndefined();
    expect(
      member(
        { ...base, filter: { match: 'anyOf', conditions } },
        r.ref,
        port(r),
        catalog,
      )?.item,
    ).toBe(r);
  });
  test('Catch up uses qualifying activity strictly after open, independently of undoing suppression', () => {
    for (const [activity, open, unread] of [
      [10, null, true],
      [10, 10, false],
      [11, 10, true],
    ] as const) {
      const values = {
        attention: known('watch'),
        hasActivitySinceOpened: hasActivitySinceOpened(
          known(activity),
          known(open),
        ),
      };
      const suppressed = row('a', values, 'done');
      const restored = row('a', values);
      expect(
        member(view('catch-up'), suppressed.ref, port(suppressed), catalog),
      ).toBeUndefined();
      expect(
        member(view('catch-up'), restored.ref, port(restored), catalog)
          ?.unread ?? false,
      ).toBe(unread);
      expect(
        member(view('all'), restored.ref, port(restored), catalog)?.unread,
      ).toBe(unread);
    }
    expect(hasActivitySinceOpened(pending(), known(null)).state).toBe(
      'pending',
    );
  });
});

test('orders by the oldest ask, then activity, creation and stable identity; pending is last in either direction', () => {
  const older = row('z', {
    importance: known('high'),
    waitedSince: known(5),
    lastActivityAt: known(15),
    startedAt: known(1),
    topAsk: known('Recent ask'),
  });
  const newer = row('a', {
    importance: known('high'),
    waitedSince: known(9),
    lastActivityAt: known(20),
  });
  const unknown = row('b');
  expect(
    [unknown, newer, older].sort((a, b) => order(view('todo'), catalog, a, b)),
  ).toEqual([older, newer, unknown]);
  expect(order(view('all'), catalog, older, newer)).toBeGreaterThan(0);
  expect(
    order(
      {
        ...view('all'),
        sort: [{ property: 'lastActivityAt', direction: 'asc' }],
      },
      catalog,
      unknown,
      newer,
    ),
  ).toBeGreaterThan(0);
  expect(order(view('all'), catalog, unknown, row('a'))).toBeGreaterThan(0);
  const byCreation = row('a', {
    lastActivityAt: known(15),
    startedAt: known(2),
  });
  expect(order(view('all'), catalog, older, byCreation)).toBeLessThan(0);
});

test('an edit script converges using predecessor refs rather than final array indexes', () => {
  const rows = (ids: string[]) =>
    ids.map((itemId) => ({ itemId, itemKind: 'conversation', unread: false }));
  const changes = placementDiff(
    rows(['a', 'b', 'd']),
    rows(['d', 'c', 'a']),
    new Set(['conversation:b']),
  );
  expect(
    changes.map(({ kind, ref, after }) => [kind, ref.itemId, after]),
  ).toEqual([
    ['opened', 'b', 'start'],
    ['move', 'd', 'start'],
    ['enter', 'c', 'd'],
  ]);
});
