// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mountDesignLab } from './lab-host.js';

let app: HTMLElement;
let trigger: HTMLButtonElement;
let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  document.body.innerHTML =
    '<main id="app"><h1 tabindex="-1">Accomplice</h1><button>Current selection</button></main>';
  app = document.querySelector<HTMLElement>('#app')!;
  trigger = app.querySelector('button')!;
});

afterEach(async () => {
  await act(async () => cleanup?.());
  cleanup = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function open() {
  trigger.focus();
  await act(async () => {
    cleanup = mountDesignLab(app);
  });
  expect(document.activeElement?.textContent).toBe('Design lab');
  expect(app.getAttribute('aria-hidden')).toBe('true');
}

test('the modal leaves the app mounted and Close lab restores the previous focus', async () => {
  await open();
  const close = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === 'Close lab',
  )!;
  await act(async () => close.click());
  expect(app.querySelector('button')).toBe(trigger);
  expect(app.getAttribute('aria-hidden')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('Escape dismisses the accent picker first, then restores the app heading if needed', async () => {
  await open();
  const accent = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.includes('Accent:'),
  )!;
  await act(async () => accent.click());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
  const escape = () =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  await act(async () => {
    escape();
  });
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  trigger.remove();
  await act(async () => {
    escape();
  });
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  expect(document.activeElement).toBe(app.querySelector('h1'));
});
