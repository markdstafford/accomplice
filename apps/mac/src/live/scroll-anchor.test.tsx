// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { ScrollAnchor } from './scroll-anchor.js';

test('keeps the visible occurrence offset through a hold and tries another occurrence first', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const port = document.createElement('div');
  const root = createRoot(port);
  const height = 20;
  const rectangle = (top: number) => new DOMRect(0, top, 100, height);
  port.getBoundingClientRect = () => rectangle(0);
  const show = (rows: [string, string][]) =>
    act(async () =>
      root.render(
        <ScrollAnchor kind="list" scope="same-view" port={() => port}>
          {rows.map(([id, item], i) => (
            <div
              key={id}
              data-row-key={id}
              data-item-key={item}
              ref={(node) => {
                if (node)
                  node.getBoundingClientRect = () =>
                    rectangle(i * height - port.scrollTop);
              }}
            />
          ))}
        </ScrollAnchor>,
      ),
    );
  try {
    await show([
      ['1', 'one'],
      ['a', 'two'],
      ['3', 'three'],
      ['b', 'two'],
    ]);
    port.scrollTop = 25; // a is five pixels above the visible edge.
    await show([]);
    port.scrollTop = 0;
    await show([
      ['3', 'three'],
      ['1', 'one'],
      ['b', 'two'],
    ]);
    expect(port.scrollTop).toBe(45);
    await show([
      ['1', 'one'],
      ['3', 'three'],
    ]);
    expect(port.scrollTop).toBe(5);
    port.scrollTop = 0;
    await show([
      ['4', 'four'],
      ['1', 'one'],
      ['3', 'three'],
    ]);
    expect(port.scrollTop).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

async function withPreview(
  exercise: (fixture: ReturnType<typeof previewFixture>) => Promise<void>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fixture = previewFixture();
  try {
    await exercise(fixture);
  } finally {
    await act(async () => fixture.root.unmount());
    fixture.port.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
}

function previewFixture() {
  const port = document.createElement('div');
  document.body.append(port);
  const root = createRoot(port);
  const innerTop = 102;
  let height = 200;
  const setHeight = (value: number) => (height = value);
  Object.defineProperties(port, {
    clientTop: { value: 2 },
    clientHeight: { get: () => height },
    scrollHeight: { value: 1000 },
  });
  port.getBoundingClientRect = () => new DOMRect(0, 100, 300, height + 4);
  const rect = (y: number, h: number) => new DOMRect(0, innerTop + y, 300, h);
  const flow = (y: number, h: number) => (node: HTMLElement | null) => {
    if (node) node.getBoundingClientRect = () => rect(y - port.scrollTop, h);
  };
  const toggle = () =>
    port.querySelector<HTMLButtonElement>('[data-header-row="details"]')!;
  const message = (id: number) =>
    port.querySelector<HTMLAnchorElement>('#message-' + id)!;
  const range = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() =>
    Object.assign(range(), {
      getClientRects: () => [rect(150 - port.scrollTop, 18)],
    }),
  );
  const show = ({
    expanded = false,
    notice = false,
    ids = [0, 1, 2, 3, 4, 5],
  } = {}) =>
    act(async () =>
      root.render(
        <ScrollAnchor
          scope="admitted"
          kind="preview"
          detailsOpen={expanded}
          port={() => port}
        >
          <div>
            <div
              data-conversation-dock=""
              ref={(node) => {
                if (node)
                  node.getBoundingClientRect = () =>
                    // Deliberately offset the dock so a height-only
                    // measurement selects a message that's fully obscured.
                    rect(node.dataset.compact ? 16 : 16 - port.scrollTop, 30);
              }}
            />
            <div ref={flow(16, 30)} />
            <button data-header-row="details" ref={flow(120, 24)}>
              Details
            </button>
            {expanded && (
              <div data-conversation-details="">
                <span className="ac-ui-conversation-fact-wording">
                  Review the sample.
                </span>
              </div>
            )}
            {ids.map((id, i) => (
              <a
                href="https://example.test/"
                id={'message-' + id}
                key={id}
                ref={flow(
                  166 + i * 40 + (notice ? 18 : 0) + (expanded ? 60 : 0),
                  40,
                )}
              >
                Message {id}
              </a>
            ))}
          </div>
        </ScrollAnchor>,
      ),
    );
  return { root, port, setHeight, toggle, message, show };
}

test('passive preview changes measure the dock bottom and fall back to the next surviving message', () =>
  withPreview(async ({ port, message, show }) => {
    await show();
    const first = message(0).getBoundingClientRect().top;
    await show({ notice: true });
    expect(port.scrollTop).toBe(0);
    expect(message(0).getBoundingClientRect().top).toBe(first + 18);
    await show();

    port.scrollTop = 202;
    port.dispatchEvent(new Event('scroll'));
    expect(port.style.getPropertyValue('--ac-conversation-focus-inset')).toBe(
      '46px',
    );
    const offset = message(2).getBoundingClientRect().top;
    await show({ notice: true });
    expect(port.scrollTop).toBe(220);
    expect(message(2).getBoundingClientRect().top).toBe(offset);

    await show({ ids: [0, 1, 8, 3, 4, 5] });
    expect(port.scrollTop).toBe(242);
    expect(message(3).getBoundingClientRect().top).toBe(offset);

    message(3).focus({ preventScroll: true });
    expect(message(3).getBoundingClientRect().top).toBe(148);
    expect(port.scrollTop).toBe(240);
  }));

test('Details holds the partway toggle on open and close rather than a visible message', () =>
  withPreview(async ({ port, message, toggle, show }) => {
    await show();
    port.scrollTop = 25;
    toggle().focus({ preventScroll: true });
    const top = toggle().getBoundingClientRect().top;
    const first = message(0).getBoundingClientRect().top;
    await show({ expanded: true });
    expect(port.scrollTop).toBe(25);
    expect(toggle().getBoundingClientRect().top).toBe(top);
    expect(message(0).getBoundingClientRect().top).toBe(first + 60);
    await show();
    expect(port.scrollTop).toBe(25);
    expect(toggle().getBoundingClientRect().top).toBe(top);
    expect(document.activeElement).toBe(toggle());
  }));

test('Details scrolls just enough for the first line, or keeps the toggle if both cannot fit', () =>
  withPreview(async ({ port, setHeight, toggle, show }) => {
    setHeight(158);
    await show();
    await show({ expanded: true });
    expect(port.scrollTop).toBe(10);
    await show();
    setHeight(75);
    port.scrollTop = 70;
    toggle().focus({ preventScroll: true });
    await show({ expanded: true });
    expect(port.scrollTop).toBe(70);
    expect(document.activeElement).toBe(toggle());
    expect(toggle().getBoundingClientRect().bottom).toBeLessThanOrEqual(177);
  }));
