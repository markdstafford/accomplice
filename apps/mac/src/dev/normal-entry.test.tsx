// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

vi.mock('react-dom/client', () => ({
  createRoot: () => ({ render: vi.fn() }),
}));
vi.mock('./lab-host.js', () => {
  throw new Error('The Vitest entry loaded the development lab');
});
vi.mock('@accomplice/ui/lab', () => {
  throw new Error('The Vitest entry loaded the design lab');
});
vi.mock('../index.js', () => ({ App: () => null }));

test('the normal app entry neither loads the lab nor registers a keyboard shortcut', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const windowListener = vi.spyOn(window, 'addEventListener');
  const documentListener = vi.spyOn(document, 'addEventListener');
  try {
    await import('../main.js');
    expect(windowListener.mock.calls.map(([type]) => type)).not.toContain(
      'keydown',
    );
    expect(documentListener.mock.calls.map(([type]) => type)).not.toContain(
      'keydown',
    );
    expect(
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'D',
          metaKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      ),
    ).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  }
});
