// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

vi.mock('../index.js', () => ({
  App: () => <h1 tabIndex={-1}>Accomplice</h1>,
}));
vi.mock('react-dom/client', { spy: true });

test('the Mac dev entry opens one lab on Cmd+Shift+D and can reopen it after closing', async () => {
  vi.stubEnv('ACCOMPLICE_MAC_DEV', 'true');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  document.body.innerHTML = '<div id="root"></div>';
  const listeners = vi.spyOn(window, 'addEventListener');
  const press = (overrides?: KeyboardEventInit) =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'D',
        metaKey: true,
        shiftKey: true,
        cancelable: true,
        ...overrides,
      }),
    );
  const close = () =>
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Close lab')
      ?.click();
  try {
    await act(async () => {
      await import('../main.js');
    });
    expect(
      listeners.mock.calls.filter(([type]) => type === 'keydown'),
    ).toHaveLength(1);
    expect(press({ shiftKey: false })).toBe(true);
    expect(vi.mocked(createRoot)).toHaveBeenCalledTimes(1);

    await act(async () => {
      expect(press()).toBe(false);
      expect(press()).toBe(false); // The lazy import is still in flight.
      await vi.dynamicImportSettled();
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe('Design lab');
    await act(async () => {
      expect(press()).toBe(false);
      await vi.dynamicImportSettled();
    });
    expect(vi.mocked(createRoot)).toHaveBeenCalledTimes(2);

    await act(async () => close());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      press();
      await vi.dynamicImportSettled();
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    for (const [type, listener] of listeners.mock.calls) {
      if (type === 'keydown') window.removeEventListener(type, listener);
    }
    await act(async () => {
      close();
      const app = vi.mocked(createRoot).mock.results[0];
      if (app?.type === 'return') app.value.unmount();
    });
    listeners.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  }
});
