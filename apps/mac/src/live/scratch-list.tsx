import { ListOption, RowEffects, RowList } from '@accomplice/ui';
import type { MotionStyle } from '@accomplice/contract';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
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
  motionLayout,
  list,
  onEmptyFocus,
  renderPanes,
}: {
  view: ViewPresentation;
  motionStyle: MotionStyle;
  motionLayout: string;
  list: RefObject<HTMLDivElement | null>;
  onEmptyFocus: () => void;
  renderPanes: (list: ReactNode, title: string | undefined) => ReactNode;
}) {
  const [selected, setSelected] = useState<string>();
  const previous = useRef<readonly string[]>([]);
  const restoreFocus = useRef(false);
  const layer = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const optionId = useCallback(
    (key: string) => id + '-option-' + encodeURIComponent(key),
    [id],
  );
  const live = view.status === 'live' ? view : undefined;
  const keys = live?.projection.items.map((row) => itemKey(row.itemRef));
  const active = keys && resolveSelection(selected, previous.current, keys);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node && list.current === document.activeElement)
        restoreFocus.current = true;
      list.current = node;
    },
    [list],
  );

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
  }, [list]);

  useLayoutEffect(() => {
    if (!keys) return;
    previous.current = keys;
    if (selected !== active) setSelected(active);
    if (restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) {
        if (!keys.length) onEmptyFocus();
        else list.current?.focus();
      }
    }
  });
  useRowMotion(live, motionStyle, list, layer, motionLayout);
  useLayoutEffect(() => {
    if (active !== undefined && list.current === document.activeElement)
      document
        .getElementById(optionId(active))
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [active, live, list, optionId]);

  if (!live || !keys?.length) return null;
  const index = active === undefined ? -1 : keys.indexOf(active);
  const title = (value: unknown) => (typeof value === 'string' ? value : '');
  return renderPanes(
    <RowList
      ref={attach}
      role="listbox"
      aria-label="Scratch items"
      tabIndex={0}
      aria-activedescendant={
        active === undefined ? undefined : optionId(active)
      }
      onKeyDown={(event) => {
        if (
          event.target !== event.currentTarget ||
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
        setSelected(keys[next]!);
      }}
    >
      {live.projection.items.map((row, index) => {
        const key = keys[index]!;
        return (
          <ListOption
            key={key}
            id={optionId(key)}
            data-row-key={key}
            title={title(row.fields.title)}
            selected={active === key}
            onClick={() => {
              setSelected(key);
              list.current?.focus({ preventScroll: true });
            }}
          />
        );
      })}
      <RowEffects ref={layer} />
    </RowList>,
    active === undefined
      ? undefined
      : title(live.projection.items[index]?.fields.title),
  );
}
