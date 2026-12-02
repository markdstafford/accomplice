import { expect, test } from 'vitest';
import {
  normalizeShortcutEvent,
  reservedStroke,
  shortcutCatalog,
  shortcutsPreference,
} from './shortcuts.js';

const key = (key: string, ...modifiers: ('Control' | 'Shift' | 'Meta')[]) => ({
  key,
  modifiers,
});
const z = key('z', 'Meta');
const u = key('u', 'Meta');
const g = key('g');
const j = key('j');
const k = key('k');

test('the shipped catalog includes fixed arrows and reserved Snooze, but no dev action', () => {
  expect(
    Object.entries(shortcutCatalog).map(([id, action]) => [
      id,
      action.defaults[0]?.[0],
      'fixed' in action ? action.fixed : undefined,
      'reserved' in action ? action.reserved : undefined,
    ]),
  ).toEqual([
    ['nextItem', j, ['ArrowDown'], undefined],
    ['previousItem', k, ['ArrowUp'], undefined],
    ['toggleViews', key('['), undefined, undefined],
    ['togglePreview', key(']'), undefined, undefined],
    ['viewSettings', key('.'), undefined, undefined],
    ['done', key('e'), undefined, undefined],
    ['mute', key('m'), undefined, undefined],
    ['openInSource', key('v'), undefined, undefined],
    ['askAboutThis', key('a'), undefined, undefined],
    ['triage', key('t'), undefined, undefined],
    ['undo', z, undefined, undefined],
    ['snooze', key('s'), undefined, true],
    ['chat', key('j', 'Meta'), undefined, undefined],
    ['searchOrAsk', key('k', 'Meta'), undefined, undefined],
    ['settings', key(',', 'Meta'), undefined, undefined],
    ['shortcuts', key('?'), undefined, undefined],
    ['dismiss', undefined, ['Escape'], undefined],
    ['activate', undefined, ['Enter'], undefined],
    [
      'moveOrResize',
      undefined,
      ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      undefined,
    ],
  ]);
  expect(shortcutsPreference.parse({})).toEqual({});
  expect(reservedStroke(key('d', 'Shift', 'Meta'))).toBe(true);
});

test('only canonical branches with no exact or prefix collision are accepted', () => {
  const accepted = {
    nextItem: [[j], [g, j]],
    previousItem: [[g, k]],
    settings: [[key('1', 'Control', 'Shift', 'Meta')]],
    undo: [[z], [u]],
    done: [],
  };
  expect(shortcutsPreference.parse(accepted)).toEqual(accepted);
  for (const value of [
    { nextItem: [[j]] }, // redundant default
    { bogus: [] },
    { dismiss: [] },
    { snooze: [] },
    { done: [[key('s')]] },
    { done: [[key('ArrowDown')]] },
    { done: [[key('Enter')]] },
    { done: [[key('Tab')]] },
    { done: [[key(' ')]] },
    { done: [[key('c', 'Meta')]] },
    { done: [[key('J')]] },
    { done: [[key('!', 'Shift')]] },
    { done: [[key('b', 'Meta', 'Control')]] },
    { done: [[key('b', 'Meta', 'Meta')]] },
    { done: [[{ key: 'b', modifiers: ['Alt'] }]] },
    { done: [[g, j]] },
    { mute: [[g, j]] },
    { done: [[g], [g]] },
    { done: [[g], [j]] }, // overlaps default nextItem despite different context
    { nextItem: [[g], [g, j]] },
    { nextItem: [[g, j]], done: [[g]] },
    { nextItem: [[g, j]], previousItem: [[g, j]] },
    { done: [[z]], undo: [] },
    { nextItem: [[g, z]], undo: [] },
  ])
    expect(
      shortcutsPreference.safeParse(value).success,
      JSON.stringify(value),
    ).toBe(false);
  expect(shortcutsPreference.safeParse({ undo: [] }).success).toBe(true);
  expect(shortcutsPreference.safeParse({ undo: [[u], [z]] }).success).toBe(
    true,
  );
});

test('logical key normalization rejects Option and composition before recording', () => {
  const base = {
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    getModifierState: () => false,
  };
  expect(normalizeShortcutEvent({ ...base, key: '!', shiftKey: true })).toEqual(
    key('!'),
  );
  expect(
    normalizeShortcutEvent({
      ...base,
      key: '?',
      shiftKey: true,
      metaKey: true,
    }),
  ).toEqual(key('?', 'Meta'));
  expect(
    normalizeShortcutEvent({
      ...base,
      key: 'J',
      shiftKey: true,
      ctrlKey: true,
    }),
  ).toEqual(key('j', 'Control', 'Shift'));
  for (const character of ['∆', 'Dead', '!']) {
    expect(
      normalizeShortcutEvent({ ...base, key: character, altKey: true }),
    ).toBe('Option combinations aren’t supported');
    expect(
      normalizeShortcutEvent({
        ...base,
        key: character,
        getModifierState: (name) => name === 'AltGraph',
      }),
    ).toBe('Option combinations aren’t supported');
  }
  for (const character of ['Control', 'Dead', 'Unidentified', 'Backspace', 'é'])
    expect(typeof normalizeShortcutEvent({ ...base, key: character })).toBe(
      'string',
    );
  expect(
    typeof normalizeShortcutEvent({ ...base, key: 'j', isComposing: true }),
  ).toBe('string');
});
