import {
  ContextMenu,
  RowGroup,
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
import type { ShortcutOverrides, ViewRow } from '@accomplice/contract';
import { interactiveOverlay } from '../keyboard/dispatch.js';
import { controlHint, hintFor } from '../keyboard/hints.js';
import {
  displayRows,
  occurrenceKey,
  pickOccurrence,
  type Occurrence,
} from './occurrences.js';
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
  selectFirstVersion = 0,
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
  superseded,
}: {
  view: ViewPresentation;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  motionLayout: string;
  suspended?: boolean;
  selectFirstVersion?: number;
  list: RefObject<HTMLDivElement | null>;
  onEmptyFocus: () => void;
  movement?: RefObject<((delta: 1 | -1) => void) | null>;
  shortcuts?: ShortcutOverrides;
  session?: Session | undefined;
  previewShown?: boolean;
  openSource?: ((url: string) => Promise<void>) | undefined;
  actionCommands?: RefObject<Commands>;
  refresh?: () => void;
  superseded?: ReadonlyMap<string, number> | undefined;
  renderPanes: (
    list: ReactNode,
    title: string | undefined,
    preview?: ReactNode,
  ) => ReactNode;
}) {
  const [selected, setSelected] = useState<string>();
  // Reset the cursor without remounting the list, which would discard Undo.
  const [version, setVersion] = useState(selectFirstVersion);
  const previous = useRef<readonly Occurrence[]>([]);
  const previousRows = useRef<
    readonly import('@accomplice/contract').ViewRow[]
  >([]);
  const [lingering, setLingering] =
    useState<import('@accomplice/contract').ViewRow>();
  const [restoreIntent, setRestoreIntent] = useState<{
    key: string;
    revision: number;
  }>();
  if (version !== selectFirstVersion) {
    setVersion(selectFirstVersion);
    setSelected(undefined);
    setLingering(undefined);
    setRestoreIntent(undefined);
  }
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
  const visible = new Set(projected?.map((row) => itemKey(row.itemRef)));
  const groups = live?.projection.groups;
  const rows = projected ? displayRows(projected, groups) : undefined;
  const selectedItem = previous.current.find(
    ({ key }) => key === selected,
  )?.item;
  const keyFor = (row: ViewRow) => occurrenceKey(row);
  const mayLinger =
    live &&
    !suspended &&
    previewShown &&
    selectedItem &&
    !visible.has(selectedItem) &&
    live.projection.opened?.has(selectedItem) &&
    !live.withdrawnAt.has(selectedItem);
  const heldRow = mayLinger
    ? lingering && keyFor(lingering) === selected
      ? lingering
      : previousRows.current.find((row) => keyFor(row) === selected)
    : undefined;
  let heldIndex = heldRow
    ? Math.max(
        0,
        previous.current.findIndex(({ key }) => key === keyFor(heldRow)),
      )
    : undefined;
  if (heldRow && rows && heldIndex !== undefined) {
    if (groups) {
      const bucket = groups.findIndex(({ id }) => id === heldRow.occurrenceId);
      if (bucket >= 0) {
        const start = groups
          .slice(0, bucket)
          .reduce((sum, group) => sum + group.count, 0);
        heldIndex = Math.max(
          start,
          Math.min(start + groups[bucket]!.count, heldIndex),
        );
      } else {
        const after = rows[heldIndex]?.occurrenceId;
        heldIndex = after
          ? rows.findIndex((row) => row.occurrenceId === after)
          : rows.length;
      }
    }
    rows.splice(heldIndex, 0, { ...heldRow, unread: false });
  }
  const occurrences = rows?.map((row) => ({
    key: keyFor(row),
    item: itemKey(row.itemRef),
  }));
  const keys = occurrences?.map(({ key }) => key);
  const restored =
    returning && occurrences?.find(({ item }) => item === returning)?.key;
  const active =
    occurrences &&
    (restored ||
      pickOccurrence(selected, previous.current, occurrences) ||
      (live?.projection.directory && selected === undefined
        ? occurrences[0]?.key
        : undefined));
  const selectedRow = rows?.find((row) => keyFor(row) === active);
  const preset = live?.projection.directory?.views.find(
    (v) => v.definition.id === live.viewId,
  );
  const choose = (key: string | undefined) => {
    interaction.current++;
    setRestoreIntent(undefined);
    setSelected(key);
    if (key !== selected) setLingering(undefined);
  };
  const latestRows = useRef<readonly Occurrence[]>([]);
  latestRows.current = occurrences ?? [];
  const moveAfter = (origin: ViewRow, prior: readonly Occurrence[]) => {
    choose(pickOccurrence(keyFor(origin), prior, latestRows.current, true));
  };
  const actions = useItemActions({
    live,
    session,
    row: selectedRow,
    shortcuts,
    shown: !!previewShown && !suspended,
    openSource,
    interaction,
    previousOrder: previous,
    superseded,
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
        return element.dataset.itemKey &&
          rect.bottom > surface.top &&
          rect.top < surface.bottom
          ? [{ key: element.dataset.itemKey, index }]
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
    if (restoreIntent && (!returning || restored)) setRestoreIntent(undefined);
    previous.current = occurrences!;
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
    ? (occurrences?.findIndex(({ item }) => item === actions.failure?.key) ??
      -1)
    : -1;
  useRowMotion(
    suspended ? undefined : live,
    motion,
    list,
    layer,
    motionLayout +
      ':' +
      (preset?.definition.group ?? '') +
      ':' +
      (preset?.definition.hideEmptyGroups ?? true),
    motionPreferenceKey,
    actions.markers.filter((entry) => entry.slot !== null).length +
      (failedIndex < 0 ? 0 : 1),
    rows,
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
  const renderOption = (row: ViewRow, index: number) => {
    const key = keyFor(row);
    const option = (
      <ListOption
        id={optionId(key)}
        data-row-key={key}
        data-item-key={itemKey(row.itemRef)}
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
          announceExpanded={false}
          items={actions.menu(row, 'row_menu')}
          returnFocus={() => list.current?.focus({ preventScroll: true })}
        />
      </Fragment>
    );
  };
  const unmatchedLinger =
    heldRow && groups?.every(({ id }) => id !== heldRow.occurrenceId)
      ? heldRow
      : undefined;
  const nextGroup = unmatchedLinger && rows[heldIndex! + 1]?.occurrenceId;
  const groupOptions = new Map(
    groups?.map(({ id }) => [id, [] as ReactNode[]]),
  );
  const ungrouped: ReactNode[] = [];
  for (const [index, row] of rows.entries()) {
    const bucket = row.occurrenceId && groupOptions.get(row.occurrenceId);
    if (bucket) bucket.push(renderOption(row, index));
    else if (!unmatchedLinger || index !== heldIndex)
      ungrouped.push(renderOption(row, index));
  }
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
        aria-hidden={(empty && !groups?.length) || undefined}
        data-motion-empty={(empty && !groups?.length) || undefined}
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
        {groups?.map(({ id, label, count }) => (
          <Fragment key={id}>
            {nextGroup === id &&
              unmatchedLinger &&
              renderOption(unmatchedLinger, heldIndex!)}
            <RowGroup label={label} count={count}>
              {groupOptions.get(id)}
            </RowGroup>
          </Fragment>
        ))}
        {ungrouped}
        {!nextGroup &&
          unmatchedLinger &&
          renderOption(unmatchedLinger, heldIndex!)}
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
