import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { MotionStyle } from '@accomplice/contract';
import type { ViewPresentation } from '../live/use-live-view.js';
import { itemKey } from '../live/reducer.js';

type Change = 'enter' | 'leave' | 'move';
type Rect = { x: number; y: number; width: number; height: number };
type Track = {
  target: 'row' | 'before' | 'after';
  frames: Keyframe[];
  duration: number;
};
const shift = (x: number, y: number) => `translate(${x}px, ${y}px)`;
const atRest = shift(0, 0);
const fadeOut = [{ opacity: 1 }, { opacity: 0 }];
const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
const accent = [{ opacity: 1 }, { opacity: 0 }];

/** Layout is committed first. Tracks never need a copy of row text. */
export function motionTracks(
  style: MotionStyle,
  change: Change,
  x = 0,
  y = 0,
): Track[] {
  const target = change === 'leave' ? 'before' : 'row';
  if (style === 'calm')
    return [
      {
        target: change === 'leave' ? 'before' : 'after',
        frames: accent,
        duration: 210,
      },
    ];
  if (style === 'crossfade')
    return [
      ...(change === 'move'
        ? [{ target: 'before' as const, frames: fadeOut, duration: 160 }]
        : []),
      { target, frames: change === 'leave' ? fadeOut : fadeIn, duration: 160 },
    ];
  if (style === 'highlight-then-move') {
    if (change === 'enter')
      return [
        {
          target: 'after',
          frames: [
            { opacity: 1 },
            { opacity: 1, offset: 0.35 },
            { opacity: 0 },
          ],
          duration: 280,
        },
        {
          target: 'row',
          frames: [
            { opacity: 0 },
            { opacity: 0, offset: 0.35 },
            { opacity: 1 },
          ],
          duration: 280,
        },
      ];
    if (change === 'leave')
      return [
        {
          target: 'before',
          frames: [
            { opacity: 1, transform: 'scaleY(1)' },
            { opacity: 1, transform: 'scaleY(1)', offset: 0.35 },
            { opacity: 0, transform: 'scaleY(0)' },
          ],
          duration: 280,
        },
      ];
    return [
      {
        target: 'before',
        frames: [{ opacity: 1 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }],
        duration: 280,
      },
      {
        target: 'row',
        frames: [
          { transform: shift(x, y) },
          { transform: shift(x, y), offset: 0.35 },
          { transform: atRest },
        ],
        duration: 280,
      },
    ];
  }
  const from =
    change === 'enter'
      ? shift(0, -10)
      : change === 'move'
        ? shift(x, y)
        : atRest;
  const to = change === 'leave' ? shift(0, -10) : atRest;
  const first = { transform: from, opacity: change === 'enter' ? 0 : 1 };
  const last = { transform: to, opacity: change === 'leave' ? 0 : 1 };
  const frames =
    style === 'spring'
      ? [
          first,
          {
            transform:
              change === 'leave'
                ? shift(0, -13)
                : shift(
                    change === 'move' ? -x * 0.12 : 0,
                    change === 'move' ? -y * 0.12 : 3,
                  ),
            offset: 0.66,
            opacity: change === 'leave' ? 0.25 : 1,
          },
          last,
        ]
      : [first, last];
  return [{ target, frames, duration: style === 'spring' ? 340 : 180 }];
}

interface Running {
  animation: Animation;
  placeholder?: HTMLElement;
}
function clear(effects: Map<string, Running[]>, key?: string) {
  for (const [id, tracks] of effects) {
    if (key !== undefined && id !== key) continue;
    for (const { animation, placeholder } of tracks) {
      animation.cancel();
      placeholder?.remove();
    }
    effects.delete(id);
  }
}

export function useRowMotion(
  view: Extract<ViewPresentation, { status: 'live' }> | undefined,
  style: MotionStyle,
  list: RefObject<HTMLDivElement | null>,
  overlay: RefObject<HTMLDivElement | null>,
) {
  const effects = useRef(new Map<string, Running[]>());
  const last = useRef<{
    geometry: Map<string, Rect>;
    view: typeof view;
    style: MotionStyle;
  }>(undefined);
  useLayoutEffect(() => {
    const running = effects.current;
    return () => clear(running);
  }, []);
  useLayoutEffect(() => {
    const prior = last.current;
    const layer = overlay.current;
    const parent = list.current;
    if (!layer || !parent || !view) {
      clear(effects.current);
      last.current = undefined;
      return;
    }
    const nodes = new Map(
      Array.from(
        parent.querySelectorAll<HTMLElement>('[data-row-key]'),
        (node) => [node.dataset.rowKey!, node],
      ),
    );
    const geometry = new Map(
      Array.from(
        nodes,
        ([key, node]) =>
          [
            key,
            {
              x: node.offsetLeft,
              y: node.offsetTop,
              width: node.offsetWidth,
              height: node.offsetHeight,
            },
          ] as const,
      ),
    );
    last.current = { geometry, view, style };
    if (
      !prior?.view ||
      prior.view.generation !== view.generation ||
      prior.style !== style
    ) {
      clear(effects.current);
      return;
    }
    if (prior.view === view) return;
    const purged = new Set<string>();
    for (const [key, position] of view.withdrawnAt) {
      if (prior.view.withdrawnAt.get(key) === position) continue;
      clear(effects.current, key);
      purged.add(key);
    }
    if (!view.update) return;
    const prevOrder = prior.view.projection.items.map((row) =>
      itemKey(row.itemRef),
    );
    const order = view.projection.items.map((row) => itemKey(row.itemRef));
    for (const key of new Set([...prevOrder, ...order])) {
      if (purged.has(key)) continue;
      const before = prior.geometry.get(key);
      const after = geometry.get(key);
      const moved =
        before &&
        after &&
        (before.y !== after.y ||
          before.x !== after.x ||
          prevOrder.indexOf(key) !== order.indexOf(key));
      const change = !before
        ? 'enter'
        : !after
          ? 'leave'
          : moved
            ? 'move'
            : undefined;
      if (!change) continue;
      clear(effects.current, key);
      const tracks: Running[] = [];
      effects.current.set(key, tracks);
      for (const track of motionTracks(
        style,
        change,
        (before?.x ?? 0) - (after?.x ?? 0),
        (before?.y ?? 0) - (after?.y ?? 0),
      )) {
        const rect = track.target === 'before' ? before : after;
        const placeholder =
          track.target !== 'row' && rect
            ? document.createElement('div')
            : undefined;
        const node = placeholder ?? nodes.get(key);
        if (!node?.animate) continue;
        if (placeholder && rect) {
          placeholder.className = 'row-effect';
          Object.assign(placeholder.style, {
            left: rect.x + 'px',
            top: rect.y + 'px',
            width: rect.width + 'px',
            height: rect.height + 'px',
          });
          layer.append(placeholder);
        }
        const animation = node.animate(track.frames, {
          duration: track.duration,
          easing: 'ease-out',
        });
        const running = { animation, ...(placeholder ? { placeholder } : {}) };
        tracks.push(running);
        const cleanup = () => {
          placeholder?.remove();
          if (effects.current.get(key) !== tracks) return;
          tracks.splice(tracks.indexOf(running), 1);
          if (tracks.length === 0) effects.current.delete(key);
        };
        void animation.finished.then(cleanup, cleanup);
      }
      if (tracks.length === 0) effects.current.delete(key);
    }
  }, [view, style, list, overlay]);
}
