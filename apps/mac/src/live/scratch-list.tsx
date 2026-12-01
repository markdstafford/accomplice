import type { MotionStyle } from '@accomplice/contract';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { itemKey } from './reducer.js';
import type { ViewPresentation } from './use-live-view.js';
import { useRowMotion } from '../motion/row-motion.js';

export function resolveSelection(
  selected: string | undefined,
  previous: readonly string[],
  current: readonly string[],
) {
  if (!selected || current.includes(selected)) return selected;
  const index = previous.indexOf(selected);
  if (index === -1) return undefined;
  return (
    previous.slice(index + 1).find((key) => current.includes(key)) ??
    previous
      .slice(0, index)
      .reverse()
      .find((key) => current.includes(key))
  );
}

export function ScratchList({
  view,
  motionStyle,
}: {
  view: ViewPresentation;
  motionStyle: MotionStyle;
}) {
  const [selected, setSelected] = useState<string>();
  const previous = useRef<readonly string[]>([]);
  const restoreFocus = useRef(false);
  const list = useRef<HTMLDivElement | null>(null);
  const layer = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const live = view.status === 'live' ? view : undefined;
  const keys = live?.projection.items.map((row) => itemKey(row.itemRef));
  const active = keys && resolveSelection(selected, previous.current, keys);
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node && list.current === document.activeElement)
      restoreFocus.current = true;
    list.current = node;
  }, []);

  useLayoutEffect(() => {
    const abandon = (event: Event) => {
      if (event.target !== list.current) restoreFocus.current = false;
    };
    document.addEventListener('focusin', abandon);
    document.addEventListener('pointerdown', abandon);
    return () => {
      document.removeEventListener('focusin', abandon);
      document.removeEventListener('pointerdown', abandon);
    };
  }, []);

  useLayoutEffect(() => {
    if (!keys) return;
    previous.current = keys;
    if (selected !== active) setSelected(active);
    if (list.current && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) list.current.focus();
    }
  });
  useRowMotion(live, motionStyle, list, layer);

  if (view.status === 'absent') return <p role="status">No views available</p>;
  if (!live || !keys) return null;
  const index = active === undefined ? -1 : keys.indexOf(active);
  return (
    <section>
      <header className="flex justify-between items-baseline">
        <h2 id={id}>Scratch view</h2>
        {live.projection.count !== null && (
          <output aria-label="Item count">{live.projection.count}</output>
        )}
      </header>
      {keys.length === 0 && <p>No items yet</p>}
      <div
        ref={attach}
        className="scratch-list"
        role="listbox"
        aria-labelledby={id}
        tabIndex={0}
        aria-activedescendant={index < 0 ? undefined : id + '-option-' + index}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            !keys.length ||
            (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
          )
            return;
          event.preventDefault();
          const next =
            event.key === 'ArrowDown'
              ? Math.min(index + 1, keys.length - 1)
              : index < 0
                ? keys.length - 1
                : Math.max(index - 1, 0);
          setSelected(keys[next]);
        }}
      >
        {live.projection.items.map((row, index) => {
          const key = keys[index]!;
          return (
            <div
              key={key}
              id={id + '-option-' + index}
              className="scratch-row"
              data-row-key={key}
              role="option"
              aria-selected={active === key}
            >
              {typeof row.fields.title === 'string' ? row.fields.title : ''}
            </div>
          );
        })}
        <div ref={layer} aria-hidden="true" className="row-effects" />
      </div>
    </section>
  );
}
