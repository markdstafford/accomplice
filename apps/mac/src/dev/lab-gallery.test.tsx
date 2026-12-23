// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { mountDesignLab } from './lab-host.js';

let cleanup: (() => void) | undefined;
afterEach(async () => {
  await act(async () => cleanup?.());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test('gallery layers dismiss inner-first inside the Mac host', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  const app = document.createElement('main');
  const launchTarget = document.createElement('button');
  app.append(launchTarget);
  document.body.append(app);
  launchTarget.focus();
  await act(async () => {
    cleanup = mountDesignLab(app);
  });

  const opener = document.querySelector<HTMLButtonElement>(
    '[data-preview="light"] [data-specimen="dialog"] button',
  )!;
  await act(async () => {
    opener.focus();
    opener.click();
  });
  const dialog = document.querySelector<HTMLElement>(
    '[data-overlay-scope="light"] [role="dialog"]',
  )!;
  const openNested = dialog.querySelector('button')!;
  await act(async () => openNested.click());
  const nested = dialog.querySelector('[role="dialog"]')!;
  expect(nested.closest('[aria-hidden="true"]')).toBeNull();
  expect(nested.contains(document.activeElement)).toBe(true);

  const escape = () =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await escape();
  await vi.waitFor(() => expect(document.activeElement).toBe(openNested));
  expect(nested.isConnected).toBe(false);
  expect(dialog.isConnected).toBe(true);
  await escape();
  await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  expect(dialog.isConnected).toBe(false);
  expect(document.querySelector('.ui-lab-host')).not.toBeNull();

  const live = '[data-specimen="live-view"]';
  const labels = [...document.querySelectorAll(live + ' nav')].map((node) =>
    node.getAttribute('aria-label'),
  );
  expect(labels).toEqual([
    'Conversation views, light specimen',
    'Title with a view menu, light specimen',
    'Conversation views, dark specimen',
    'Title with a view menu, dark specimen',
  ]);
  const specimen = document.querySelector('[data-preview="light"] ' + live)!;
  const settings = [...specimen.querySelectorAll('button')].find(
    (button) => button.textContent === 'Sample view settings',
  )!;
  await act(async () => settings.click());
  const popover = document.querySelector(
    '[data-overlay-scope="light"] .ac-ui-popover[data-width="view-settings"]',
  )!;
  expect(specimen.contains(popover)).toBe(false);
  expect(
    document.getElementById(popover.getAttribute('aria-labelledby')!)
      ?.textContent,
  ).toBe('View settings');
  await escape();
  await vi.waitFor(() => expect(popover.isConnected).toBe(false));
  await escape();
  expect(document.querySelector('.ui-lab-host')).toBeNull();
  expect(document.activeElement).toBe(launchTarget);
});
