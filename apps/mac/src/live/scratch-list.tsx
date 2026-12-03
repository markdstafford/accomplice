import {
  ContextMenu,
  FeedbackSlot,
  FeedbackSurface,
  ListOption,
  RowEffects,
  RowList,
  spokenKeys,
  type RowMotionPlayback,
} from '@accomplice/ui';
import {
  Fragment,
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
import type { Commands } from '../keyboard/dispatch.js';
import { rowDisplay, useItemActions } from './item-actions.js';
import type { Session, ViewPresentation } from './use-live-view.js';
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
  session,
  previewShown,
  openSource,
  actionCommands,
  refresh,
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
  session?: Session | undefined;
  previewShown?: boolean;
  openSource?: ((url: string) => Promise<void>) | undefined;
  actionCommands?: RefObject<Commands>;
  refresh?: () => void;
  renderPanes: (
    list: ReactNode,
    title: string | undefined,
    preview?: ReactNode,
  ) => ReactNode;
}) {
  const [selected, setSelected] = useState<string>();
  const previous = useRef<readonly string[]>([]);
  const previousRows = useRef<
    readonly import('@accomplice/contract').ViewRow[]
  >([]);
  const [lingering, setLingering] =
    useState<import('@accomplice/contract').ViewRow>();
  const [restoreIntent, setRestoreIntent] = useState<{
    key: string;
    revision: number;
  }>();
  const interaction = useRef(0);
  const returning =
    restoreIntent?.revision === interaction.current
      ? restoreIntent.key
      : undefined;
  const restoreFocus = useRef(false);
  const layer = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const optionId = useCallback(
    (key: string) => id + '-option-' + encodeURIComponent(key),
    [id],
  );
  const live = view.status === 'live' ? view : undefined;
  const projected = live?.projection.items;
  const visible = projected?.map((row) => itemKey(row.itemRef));
  const rows = projected ? [...projected] : undefined;
  const mayLinger =
    live &&
    selected &&
    !visible?.includes(selected) &&
    live.projection.opened?.has(selected) &&
    !live.withdrawnAt.has(selected);
  const heldRow = mayLinger
    ? lingering && itemKey(lingering.itemRef) === selected
      ? lingering
      : previousRows.current.find((row) => itemKey(row.itemRef) === selected)
    : undefined;
  const heldIndex = heldRow
    ? Math.max(0, previous.current.indexOf(itemKey(heldRow.itemRef)))
    : undefined;
  if (heldRow && rows) {
    rows.splice(heldIndex!, 0, { ...heldRow, unread: false });
  }
  const keys = rows?.map((row) => itemKey(row.itemRef));
  const active =
    keys &&
    (returning && keys.includes(returning)
      ? returning
      : resolveSelection(selected, previous.current, keys));
  const selectedRow = rows?.find((row) => itemKey(row.itemRef) === active);
  const preset = live?.projection.directory?.views.find(
    (v) => v.definition.id === live.viewId,
  );
  const choose = (key: string | undefined) => {
    interaction.current++;
    setRestoreIntent(undefined);
    setSelected(key);
    if (key !== selected) setLingering(undefined);
  };
  const moveAfter = (origin: string, prior: readonly string[]) => {
    const current = latestKeys.current.filter((key) => key !== origin);
    choose(resolveSelection(origin, prior, current));
  };
  const latestKeys = useRef<readonly string[]>([]);
  latestKeys.current = keys ?? [];
  const actions = useItemActions({
    live,
    session,
    row: selectedRow,
    shortcuts,
    shown: !!previewShown && !suspended,
    openSource,
    interaction,
    previousOrder: previous,
    advance: moveAfter,
    restore: (key) => setRestoreIntent({ key, revision: interaction.current }),
    refresh: refresh ?? (() => {}),
    visibleSlots: () => {
      const surface = list.current?.getBoundingClientRect();
      if (!surface) return [];
      return [
        ...(list.current?.querySelectorAll<HTMLElement>('[data-row-key]') ??
          []),
      ].flatMap((element, index) => {
        const rect = element.getBoundingClientRect();
        return element.dataset.rowKey &&
          rect.bottom > surface.top &&
          rect.top < surface.bottom
          ? [{ key: element.dataset.rowKey, index }]
          : [];
      });
    },
  });
  useLayoutEffect(() => {
    if (!actionCommands) return;
    actionCommands.current = {
      done: {
        available: () => !!live && !suspended && actions.canChoose,
        run: actions.keyboard.done,
      },
      mute: {
        available: () => !!live && !suspended && actions.canChoose,
        run: actions.keyboard.mute,
      },
      openInSource: {
        available: () => !!live && !suspended && actions.canOpenSource,
        run: actions.keyboard.openInSource,
      },
      undo: {
        available: () => !!live && !suspended && actions.canUndo,
        run: actions.keyboard.undo,
      },
    };
    return () => {
      actionCommands.current = {};
    };
  });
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
      if (event.type === 'pointerdown' || event.target !== list.current)
        interaction.current++;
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
    if (!keys || !rows) {
      previousRows.current = [];
      setLingering(undefined);
      setRestoreIntent(undefined);
      return;
    }
    previousRows.current = rows;
    if (heldRow && lingering !== heldRow) setLingering(heldRow);
    if (!heldRow && lingering) setLingering(undefined);
    if (restoreIntent && (!returning || active === returning))
      setRestoreIntent(undefined);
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

  const failedIndex = actions.failure
    ? (keys?.indexOf(actions.failure.key) ?? -1)
    : -1;
  useRowMotion(
    suspended ? undefined : live,
    motion,
    list,
    layer,
    motionLayout,
    motionPreferenceKey,
    actions.markers.filter((entry) => entry.slot !== null).length +
      (failedIndex < 0 ? 0 : 1),
    heldRow ? { row: heldRow, index: heldIndex! } : undefined,
  );

  const index = active === undefined ? -1 : (keys?.indexOf(active) ?? -1);
  function move(delta: 1 | -1) {
    if (!keys?.length || suspended) return;
    const next =
      index < 0 && delta === -1
        ? keys.length - 1
        : Math.max(0, Math.min(index + delta, keys.length - 1));
    choose(keys[next]);
  }
  useLayoutEffect(() => {
    if (!movement) return;
    movement.current = keys?.length && !suspended ? move : null;
    return () => {
      movement.current = null;
    };
  });

  if (!live || !keys || !rows) return null;
  const empty = keys.length === 0;
  const slots = actions.markers
    .filter((entry) => entry.slot !== null)
    .sort((a, b) => a.slot! - b.slot!)
    .map((entry) => ({
      id: id + '-feedback-' + entry.actionId,
      index: Math.min(entry.slot!, rows.length),
      content: actions.markerNode(entry),
    }));
  if (actions.failure && failedIndex >= 0)
    slots.push({
      id: id + '-feedback-failure',
      index: failedIndex + 1,
      content: actions.failure.content,
    });
  const slotElements = (index: number) =>
    slots
      .filter((slot) => slot.index === index)
      .map((slot) => <FeedbackSlot id={slot.id} key={slot.id} />);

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
    <FeedbackSurface
      visibleSlots={slots.map(({ id }) => id)}
      feedback={slots.map(({ id, content }) => ({
        id,
        affectedSlots: [id],
        content,
      }))}
    >
      <RowList
        ref={attach}
        role={empty ? undefined : 'listbox'}
        aria-label={
          empty
            ? undefined
            : live.viewId === 'scratch'
              ? 'Scratch items'
              : 'Conversations'
        }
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
            !['ArrowDown', 'ArrowUp', 'Enter', 'ContextMenu', 'F10'].includes(
              event.key,
            )
          )
            return;
          if (
            event.key === 'ContextMenu' ||
            (event.key === 'F10' && event.shiftKey)
          ) {
            if (active)
              document.getElementById(optionId(active))?.dispatchEvent(
                new KeyboardEvent('keydown', {
                  key: event.key,
                  shiftKey: event.shiftKey,
                  bubbles: true,
                  cancelable: true,
                }),
              );
            event.preventDefault();
            return;
          }
          if (event.key === 'F10') return;
          event.preventDefault();
          if (event.key === 'Enter') actions.open();
          else move(event.key === 'ArrowDown' ? 1 : -1);
        }}
      >
        {rows.map((row, index) => {
          const key = keys[index]!;
          const option = (
            <ListOption
              id={optionId(key)}
              data-row-key={key}
              {...rowDisplay(row, preset)}
              selected={active === key}
              onClick={() => {
                choose(key);
                list.current?.focus({ preventScroll: true });
              }}
              onDoubleClick={() => {
                if (key === active) actions.open();
              }}
            />
          );
          return !session || live.viewId === 'scratch' ? (
            <Fragment key={key}>{option}</Fragment>
          ) : (
            <Fragment key={key}>
              {slotElements(index)}
              <ContextMenu
                label="Conversation actions"
                trigger={option}
                // Options can announce a menu but do not support aria-expanded.
                announceExpanded={false}
                items={actions.menu(row, 'row_menu')}
                returnFocus={() => list.current?.focus({ preventScroll: true })}
              />
            </Fragment>
          );
        })}
        {slotElements(rows.length)}
        {description && (
          <span hidden id={id + '-bindings'}>
            {description}
          </span>
        )}
        <RowEffects ref={layer} />
      </RowList>
      {failedIndex < 0 && actions.failure?.content}
      {actions.toast}
    </FeedbackSurface>,
    selectedRow ? title(selectedRow.fields.title) : undefined,
    actions.previewNode,
  );
}
