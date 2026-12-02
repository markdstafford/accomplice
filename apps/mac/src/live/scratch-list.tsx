import {
  ListOption,
  RowEffects,
  RowList,
  spokenKeys,
  type RowMotionPlayback,
} from '@accomplice/ui';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { ShortcutOverrides } from '@accomplice/contract';
import { interactiveOverlay } from '../keyboard/dispatch.js';
import { controlHint, hintFor } from '../keyboard/hints.js';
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
  motion,
  motionPreferenceKey,
  motionLayout,
  suspended,
  list,
  onEmptyFocus,
  renderPanes,
  movement,
  shortcuts,
}: {
  view: ViewPresentation;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  motionLayout: string;
  suspended?: boolean;
  list: RefObject<HTMLDivElement | null>;
  onEmptyFocus: () => void;
  movement?: RefObject<((delta: 1 | -1) => void) | null>;
  shortcuts?: ShortcutOverrides;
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
    if (!keys.length && list.current === document.activeElement) onEmptyFocus();
    if (suspended) restoreFocus.current = false;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) {
        if (!keys.length) onEmptyFocus();
        else list.current?.focus();
      }
    }
  });
  useLayoutEffect(() => {
    if (active !== undefined && list.current === document.activeElement)
      document
        .getElementById(optionId(active))
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [active, live, list, optionId]);

  useRowMotion(
    suspended ? undefined : live,
    motion,
    list,
    layer,
    motionLayout,
    motionPreferenceKey,
  );

  const index = active === undefined ? -1 : (keys?.indexOf(active) ?? -1);
  function move(delta: 1 | -1) {
    if (!keys?.length || suspended) return;
    const next =
      index < 0 && delta === -1
        ? keys.length - 1
        : Math.max(0, Math.min(index + delta, keys.length - 1));
    setSelected(keys[next]);
  }
  useLayoutEffect(() => {
    if (!movement) return;
    movement.current = keys?.length && !suspended ? move : null;
    return () => {
      movement.current = null;
    };
  });

  if (!live || !keys) return null;
  const empty = keys.length === 0;
  const ariaKeys =
    shortcuts && !empty && !suspended
      ? [
          'ArrowUp',
          'ArrowDown',
          controlHint(shortcuts, 'nextItem').shortcut,
          controlHint(shortcuts, 'previousItem').shortcut,
        ]
          .filter(Boolean)
          .join(' ')
      : undefined;
  const title = (value: unknown) => (typeof value === 'string' ? value : '');
  const description =
    shortcuts && ariaKeys
      ? 'Next item: ' +
        spokenKeys(hintFor(shortcuts, 'nextItem')) +
        '. Previous item: ' +
        spokenKeys(hintFor(shortcuts, 'previousItem'))
      : undefined;
  return renderPanes(
    <RowList
      ref={attach}
      role={empty ? undefined : 'listbox'}
      aria-label={empty ? undefined : 'Scratch items'}
      aria-hidden={empty || undefined}
      data-motion-empty={empty || undefined}
      aria-keyshortcuts={ariaKeys}
      aria-describedby={description ? id + '-bindings' : undefined}
      tabIndex={empty ? undefined : 0}
      aria-activedescendant={
        active === undefined ? undefined : optionId(active)
      }
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          interactiveOverlay() ||
          event.target !== event.currentTarget ||
          (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
        )
          return;
        event.preventDefault();
        move(event.key === 'ArrowDown' ? 1 : -1);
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
      {description && (
        <span hidden id={id + '-bindings'}>
          {description}
        </span>
      )}
      <RowEffects ref={layer} />
    </RowList>,
    active === undefined
      ? undefined
      : title(live.projection.items[index]?.fields.title),
  );
}
