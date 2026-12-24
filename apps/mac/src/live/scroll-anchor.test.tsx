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
