// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { ListOption } from './display.tsx';
import { RowEffects, RowList } from './shell.tsx';
import { useRowEffects } from './row-effects.ts';

type Row = { key: string; rank: number };
const original: Row[] = [
  { key: 'later', rank: 0 },
  { key: 'exit-a', rank: 1 },
  { key: 'earlier', rank: 2 },
  { key: 'displaced', rank: 3 },
  { key: 'exit-b', rank: 4 },
];
const moved: Row[] = [
  { key: 'earlier', rank: -1 },
  { key: 'displaced', rank: 3 },
  { key: 'later', rank: 5 },
];

function Fixture({ rows }: { rows: Row[] }) {
  const list = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useRowEffects({
    commit: { identity: 'fixture', generation: 0, update: true, rows },
    playback: { style: 'lift', speed: 'normal' },
    layout: 'fixture',
    list,
    layer,
  });
  return (
    <RowList ref={list} role="listbox" aria-label="Invented rows">
      {rows.map(({ key }) => (
        <ListOption key={key} data-row-key={key} title={key} selected={false} />
      ))}
      <RowEffects ref={layer} />
    </RowList>
  );
}

test('measured travel, departures, and three stacking bands follow slots, not track creation order', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const top = vi
    .spyOn(HTMLElement.prototype, 'offsetTop', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return Array.from(this.parentElement!.children).indexOf(this) * 32;
    });
  const height = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockReturnValue(32);
  const width = vi
    .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
    .mockReturnValue(240);
  const animation = () => ({
    cancel: vi.fn(),
    finished: new Promise<void>(() => {}),
  });
  const animate =
    vi.fn<(frames: Keyframe[]) => ReturnType<typeof animation>>(animation);
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value: animate,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture rows={original} />));
    expect(animate).not.toHaveBeenCalled();
    await act(async () => root.render(<Fixture rows={moved} />));
    const row = (key: string) =>
      host.querySelector<HTMLElement>(`[data-row-key="${key}"]`)!;
    expect(animate.mock.contexts[0]).toBe(row('later'));
    expect(animate.mock.calls[0]?.[0][0]?.transform).toBe(
      'translate(0px, -64px) scale(1)',
    );
    const silhouettes = [
      ...host.querySelectorAll<HTMLElement>('.ac-ui-row-silhouette'),
    ];
    expect(
      silhouettes.map((silhouette) => ({
        top: silhouette.style.top,
        height: silhouette.style.height,
        width: silhouette.style.width,
        stack: silhouette.style.zIndex,
        text: silhouette.textContent,
        accessible: silhouette.getAttribute('aria-hidden'),
      })),
    ).toEqual([
      {
        top: '32px',
        height: '32px',
        width: '240px',
        stack: '2',
        text: '',
        accessible: 'true',
      },
      {
        top: '128px',
        height: '32px',
        width: '240px',
        stack: '5',
        text: '',
        accessible: 'true',
      },
    ]);
    expect(
      ['displaced', 'earlier', 'later'].map((key) => row(key).style.zIndex),
    ).toEqual(['', '6', '8']);

    // In a real browser, this is the old track's computed transform at
    // interruption, relative to the layout slot (now index 2).
    const later = row('later');
    const oldTrack = animate.mock.results[0]!.value;
    const readStyle = getComputedStyle;
    vi.stubGlobal('getComputedStyle', (node: HTMLElement) => {
      const style = readStyle(node);
      if (node === later) style.transform = 'matrix(1.02, 0, 0, 1.02, 4, -20)';
      return style;
    });
    const matrix = vi.fn(function () {
      return { m41: 4, m42: -20 };
    });
    vi.stubGlobal('DOMMatrixReadOnly', matrix);
    animate.mockClear();
    await act(async () => root.render(<Fixture rows={original} />));
    const replacement = animate.mock.contexts.indexOf(later);
    expect(replacement).toBeGreaterThanOrEqual(0);
    expect(matrix).toHaveBeenCalledWith('matrix(1.02, 0, 0, 1.02, 4, -20)');
    expect(oldTrack.cancel).toHaveBeenCalledOnce();
    expect(animate.mock.calls[replacement]?.[0][0]?.transform).toBe(
      'translate(4px, 44px) scale(1)',
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    for (const mock of [top, height, width]) mock.mockRestore();
    Reflect.deleteProperty(Element.prototype, 'animate');
    vi.unstubAllGlobals();
  }
});
