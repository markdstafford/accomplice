// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import type { ShortcutOverrides } from '@accomplice/contract';
import { ShortcutDispatch, type Commands } from './dispatch.js';

afterEach(() => {
  document.body.replaceChildren();
});

function fixture(value: ShortcutOverrides = {}) {
  const el = document.body.appendChild(document.createElement('button'));
  el.focus();
  let now = 0;
  let list = true;
  let shell = true;
  const next = vi.fn();
  const views = vi.fn();
  const sheet = vi.fn();
  const commands: Commands = {
    nextItem: { available: () => list, run: next, repeats: true },
    toggleViews: { available: () => shell, run: views },
    shortcuts: { available: () => true, run: sheet },
  };
  const dispatch = new ShortcutDispatch(() => now);
  function press(
    key: string,
    options?: KeyboardEventInit,
    target = el as HTMLElement,
    consumed = false,
  ) {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    if (consumed) event.preventDefault();
    target.addEventListener(
      'keydown',
      () => dispatch.keydown(event, value, commands),
      { once: true },
    );
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {
    el,
    press,
    dispatch,
    commands,
    next,
    views,
    sheet,
    advance: (ms: number) => {
      now += ms;
    },
    setList: (value: boolean) => {
      list = value;
    },
    setShell: (value: boolean) => {
      shell = value;
    },
  };
}

test('immediate list repeats and logical punctuation work; unavailable and editing keys pass through', () => {
  const f = fixture();
  expect(f.press('j')).toBe(true);
  expect(f.press('j', { repeat: true })).toBe(true);
  expect(f.next).toHaveBeenCalledTimes(2);
  expect(f.press('?', { shiftKey: true, repeat: true })).toBe(false);
  expect(f.press('?', { shiftKey: true })).toBe(true);
  f.setList(false);
  expect(f.press('j')).toBe(false);
  expect(f.press('e')).toBe(false);
  expect(f.press('ArrowDown')).toBe(false);
  expect(f.press('?', { altKey: true })).toBe(false);
  expect(f.press('?', { isComposing: true })).toBe(false);
  expect(f.press('?', {}, f.el, true)).toBe(true);
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  expect(f.press('?', {}, input)).toBe(false);
  expect(f.sheet).toHaveBeenCalledTimes(1);
  const overlay = document.body.appendChild(document.createElement('div'));
  overlay.setAttribute('role', 'menu');
  overlay.dataset.state = 'open';
  expect(f.press('?', {}, f.el)).toBe(false);
  f.dispatch.invoke(f.commands, 'shortcuts');
  expect(f.sheet).toHaveBeenCalledTimes(1);
});

test('a prefix has a 750ms lifetime; repeats and unavailable sequences do not complete it', () => {
  const g = { key: 'g', modifiers: [] };
  const f = fixture({
    nextItem: [[g, { key: 'j', modifiers: [] }]],
    toggleViews: [[g, { key: 'b', modifiers: [] }]],
  });
  expect(f.press('g', { repeat: true })).toBe(false);
  expect(f.press('g')).toBe(true);
  expect(f.press('j', { repeat: true })).toBe(false);
  f.advance(749);
  expect(f.press('j')).toBe(true);
  expect(f.next).toHaveBeenCalledTimes(1);
  expect(f.press('g')).toBe(true);
  f.advance(750);
  expect(f.press('j')).toBe(false);
  expect(f.press('g')).toBe(true);
  expect(f.press('?')).toBe(true); // mismatch gets one evaluation from idle
  expect(f.sheet).toHaveBeenCalledTimes(1);
  expect(f.press('j')).toBe(false);
  expect(f.press('g')).toBe(true);
  expect(f.press('Escape')).toBe(false);
  expect(f.press('j')).toBe(false);
  expect(f.press('g')).toBe(true);
  expect(f.press('b')).toBe(true);
  expect(f.views).toHaveBeenCalledTimes(1);
  f.setList(false);
  f.setShell(false);
  expect(f.press('g')).toBe(false);
});
