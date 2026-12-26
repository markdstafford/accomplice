import {
  restoreFocusWithoutTooltip,
  ContextMenu,
  RowGroup,
  FeedbackSlot,
  FeedbackSurface,
  ListOption,
  RowEffects,
  RowList,
  spokenKeys,
  type RowMotionPlayback,
  type Notice,
} from '@accomplice/ui';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type {
  ItemRef,
  ShortcutOverrides,
  ViewMarker,
  ViewRow,
} from '@accomplice/contract';
import { itemReadIsCurrent, viewCheckpointIncludes } from '@accomplice/sdk';
import { interactiveOverlay } from '../keyboard/dispatch.js';
import { controlHint, hintFor } from '../keyboard/hints.js';
import {
  actedOccurrence,
  displayRows,
  occurrenceKey,
  pickOccurrence,
  type Occurrence,
} from './occurrences.js';
import { itemKey } from './reducer.js';
import type { Commands } from '../keyboard/dispatch.js';
import {
  rowDisplay,
  useItemActions,
  type SurfaceResult,
} from './item-actions.js';
import type {
  ReadPreviewAccess,
  Session,
  ViewPresentation,
} from './use-live-view.js';
import {
  accessIsCurrent,
  type AttentionActions,
  type AccessFence,
} from './attention-actions.js';
import { useRowMotion } from '../motion/row-motion.js';
import type { TimelineEnvironment } from './conversation-timeline.js';
import { ScrollAnchor } from './scroll-anchor.js';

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
  notice,
  motion,
  motionPreferenceKey,
  motionLayout,
  suspended,
  retainPreview,
  selectFirstVersion = 0,
  list,
  onEmptyFocus,
  renderPanes,
  movement,
  shortcuts,
  session,
  previewShown,
  previewPort,
  openSource,
  openMarkdownLink,
  timeline,
  readPreviewAccess,
  actionCommands,
  attention,
}: {
  view: ViewPresentation;
  motion: RowMotionPlayback;
  motionPreferenceKey: string;
  motionLayout: string;
  suspended?: boolean;
  notice?: Notice | undefined;
  retainPreview?: boolean;
  selectFirstVersion?: number;
  list: RefObject<HTMLDivElement | null>;
  onEmptyFocus: () => void;
  movement?: RefObject<((delta: 1 | -1) => void) | null>;
  shortcuts?: ShortcutOverrides;
  session?: Session | undefined;
  previewShown?: boolean;
  previewPort?: RefObject<HTMLElement | null>;
  openSource?: ((url: string) => Promise<void>) | undefined;
  openMarkdownLink?: ((url: string) => Promise<void>) | undefined;
  timeline?: TimelineEnvironment | undefined;
  readPreviewAccess?: ReadPreviewAccess | undefined;
  actionCommands?: RefObject<Commands>;
  attention?: AttentionActions | undefined;
  renderPanes: (
    list: ReactNode,
    title: string | undefined,
    preview?: ReactNode,
  ) => ReactNode;
}) {
  const [selected, setSelected] = useState<string>();
  // Reset the cursor on return from triage.
  const [version, setVersion] = useState(selectFirstVersion);
  const previous = useRef<readonly Occurrence[]>([]);
  const previousAccess = useRef<ReadonlyMap<string, number> | undefined>(
    undefined,
  );
  const previousRows = useRef<
    readonly import('@accomplice/contract').ViewRow[]
  >([]);
  // A settings snapshot doesn't carry opened occurrences. Keep only their
  // identity and former slot through a hold; read the preview again to admit it.
  const selectionMemory = useRef<
    | {
        itemRef: ItemRef;
        occurrenceId: string | undefined;
        slot: number;
        marker: ViewMarker;
        generation: number;
        settings: string | undefined;
        opened: boolean;
      }
    | undefined
  >(undefined);
  const [readTitle, setReadTitle] = useState<{
    stamp: string;
    title: string;
  }>();
  const [denied, setDenied] = useState<string>();
  const [lingering, setLingering] =
    useState<import('@accomplice/contract').ViewRow>();
  const [selectionIntent, setSelectionIntent] = useState<{
    origin: { item: string; occurrence?: string };
    ref: ItemRef;
    revision: number;
    generation: number;
    fence: AccessFence;
    invalidations: ReadonlyMap<string, number> | undefined;
    intent: 'advance' | 'stay' | 'return';
    affected: readonly string[];
    order: readonly Occurrence[];
    checkpoint: ViewMarker | undefined;
    through?: ViewMarker;
  }>();
  const [decided, setDecided] = useState<{
    item: string;
    generation: number;
  }>();
  const admitted = useRef(false);
  if (version !== selectFirstVersion) {
    admitted.current = false;
    selectionMemory.current = undefined;
    setVersion(selectFirstVersion);
    setSelected(undefined);
    setLingering(undefined);
    setSelectionIntent(undefined);
    setDecided(undefined);
  }
  const interaction = useRef(0);
  const [openIntent, setOpenIntent] = useState<{
    item: string;
    revision: number;
  }>();
  const held = useRef(false);
  const restoreFocus = useRef(false);
  const layer = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const optionId = useCallback(
    (key: string) => id + '-option-' + encodeURIComponent(key),
    [id],
  );
  const live = view.status === 'live' ? view : undefined;
  const preset = live?.projection.directory?.views.find(
    (v) => v.definition.id === live.viewId,
  );
  const settingsStamp = preset && JSON.stringify(preset.definition);
  const projected = live?.projection.items;
  const visible = new Set(projected?.map((row) => itemKey(row.itemRef)));
  const groups = live?.projection.groups;
  const committed = projected ? displayRows(projected, groups) : undefined;
  const rows = committed && [...committed];
  const memory = selectionMemory.current;
  const selectedItem =
    previous.current.find(({ key }) => key === selected)?.item ??
    (memory && itemKey(memory.itemRef));
  const currentDatabase =
    memory && live?.marker && itemReadIsCurrent(live.marker, memory.marker);
  const databaseChanged = !!(
    live?.viewId !== 'scratch' &&
    live?.marker &&
    memory &&
    !currentDatabase
  );
  const unavailable =
    selectedItem &&
    live &&
    (live.withdrawnAt.get(selectedItem) !==
      previousAccess.current?.get(selectedItem) ||
      databaseChanged);
  const recover = !!(
    live &&
    memory &&
    selectedItem &&
    !visible.has(selectedItem) &&
    currentDatabase &&
    !unavailable &&
    denied !== selectedItem &&
    (held.current ||
      memory.generation !== live.generation ||
      memory.settings !== settingsStamp ||
      memory.opened)
  );
  const readStamp =
    recover &&
    live &&
    selectedItem &&
    !live.previewHeld &&
    JSON.stringify([
      selectedItem,
      live.generation,
      live.previewContentAt,
      live.previewPurges?.get(selectedItem),
      live.projection.invalidations?.get(selectedItem),
    ]);
  const keyFor = (row: ViewRow) => occurrenceKey(row);
  const mayLinger =
    live &&
    !suspended &&
    !unavailable &&
    previewShown &&
    selectedItem &&
    !visible.has(selectedItem) &&
    !(
      decided?.item === selectedItem && decided.generation === live.generation
    ) &&
    (live.projection.opened?.has(selectedItem) ||
      (recover && memory?.opened)) &&
    previousAccess.current?.get(selectedItem) ===
      live.withdrawnAt.get(selectedItem);
  const recoveredRow =
    recover && memory?.opened && readStamp && readTitle?.stamp === readStamp
      ? {
          itemRef: memory.itemRef,
          fields: { title: readTitle.title },
          occurrenceId: memory.occurrenceId,
        }
      : undefined;
  const heldRow = mayLinger
    ? (recoveredRow ??
      (!held.current && memory?.generation === live.generation
        ? lingering && keyFor(lingering) === selected
          ? lingering
          : previousRows.current.find((row) => keyFor(row) === selected)
        : undefined))
    : undefined;
  const priorSlot = heldRow
    ? previous.current.findIndex(({ key }) => key === keyFor(heldRow))
    : -1;
  let heldIndex =
    heldRow && rows
      ? Math.min(rows.length, priorSlot >= 0 ? priorSlot : (memory?.slot ?? 0))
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
  const committedOccurrences =
    committed?.map((row) => ({
      key: keyFor(row),
      item: itemKey(row.itemRef),
    })) ?? [];
  const pending =
    selectionIntent &&
    live &&
    !suspended &&
    selectionIntent.revision === interaction.current &&
    selectionIntent.generation === live.generation &&
    accessIsCurrent(selectionIntent.fence, live.withdrawnAt)
      ? selectionIntent
      : undefined;
  const settled =
    pending &&
    (pending.intent === 'return'
      ? !!pending.through &&
        !!live?.marker &&
        viewCheckpointIncludes(live.marker, pending.through)
      : !visible.has(pending.origin.item) ||
        pending.affected.some((key) => {
          const position = live?.projection.invalidations?.get(key);
          return (
            position !== undefined &&
            position !== pending.invalidations?.get(key)
          );
        }));
  const reconciled =
    pending && (settled || pending.intent === 'return')
      ? actedOccurrence(
          pending.origin,
          pending.order,
          committedOccurrences,
          pending.intent,
        )
      : undefined;
  const withdrawn = !!(
    selectedItem &&
    live?.withdrawnAt.get(selectedItem) !==
      previousAccess.current?.get(selectedItem)
  );
  const active =
    occurrences &&
    (databaseChanged
      ? undefined
      : reconciled ||
        (live?.viewId === 'scratch' ||
        (!held.current &&
          !withdrawn &&
          !unavailable &&
          !recover &&
          denied !== selectedItem)
          ? pickOccurrence(selected, previous.current, occurrences)
          : (occurrences.find(({ key }) => key === selected)?.key ??
            occurrences.find(({ item }) => item === selectedItem)?.key)) ||
        (live?.projection.directory &&
        selected === undefined &&
        !admitted.current
          ? occurrences[0]?.key
          : undefined));
  const selectedRow = rows?.find((row) => keyFor(row) === active);
  const selectionRevision = useRef(0);
  const choose = (key: string | undefined, deliberate = true) => {
    if (key !== active) selectionRevision.current++;
    interaction.current++;
    const item =
      deliberate &&
      occurrences?.find((occurrence) => occurrence.key === key)?.item;
    setOpenIntent(item ? { item, revision: interaction.current } : undefined);
    setSelectionIntent(undefined);
    setSelected(key);
    if (key !== selected) {
      selectionMemory.current = undefined;
      setDenied(undefined);
      setLingering(undefined);
    }
  };
  const returning =
    pending?.intent === 'return' && !reconciled ? pending : undefined;
  const viewId = live?.viewId;
  useEffect(() => {
    if (
      !returning ||
      returning.through ||
      !session ||
      !viewId ||
      !returning.checkpoint
    )
      return;
    const marker = returning.checkpoint;
    const read = new AbortController();
    // The receipt has no stream position. Wait through the head of a
    // post-receipt read, but never insert a row from that read.
    const update = (through?: ViewMarker) => {
      if (read.signal.aborted) return;
      setSelectionIntent((current) =>
        current === returning
          ? through
            ? { ...current, through }
            : undefined
          : current,
      );
    };
    void session.client
      .getItemPreview({
        params: { id: returning.ref.id },
        query: { view: viewId },
        signal: read.signal,
      })
      .then((detail) => {
        if (
          itemKey(detail.itemRef) === returning.origin.item &&
          itemReadIsCurrent(detail.marker, marker)
        )
          update(detail.marker);
        else update();
      })
      .catch(() => update());
    return () => read.abort();
  }, [returning, session, viewId]);
  function accept({
    result,
    fence,
    order,
    invalidations,
    navigate,
  }: SurfaceResult) {
    if (!live) return;
    const { ref, occurrence, intent } = result.selection;
    const item = itemKey(ref);
    const origin = {
      item,
      ...(occurrence !== undefined ? { occurrence } : {}),
    };
    if (result.kind === 'apply') {
      setDecided({ item, generation: live.generation });
      setLingering(undefined);
    }
    if (!navigate) return;
    setSelectionIntent(undefined);
    const affected = result.items.map(({ ref }) => itemKey(ref));
    const present = visible.has(item);
    const committed = affected.some((key) => {
      const position = live.projection.invalidations?.get(key);
      return position !== undefined && position !== invalidations?.get(key);
    });
    if (
      (intent === 'return' && present) ||
      (intent !== 'return' && (!present || committed))
    ) {
      choose(
        actedOccurrence(origin, order, committedOccurrences, intent),
        false,
      );
    } else if (intent !== 'return' || affected.includes(item)) {
      setSelectionIntent({
        origin,
        ref,
        revision: interaction.current,
        generation: live.generation,
        fence,
        invalidations,
        intent,
        affected,
        order,
        checkpoint: live.marker,
      });
    }
  }
  const actions = useItemActions({
    live,
    session,
    controller: attention,
    notice,
    active: !suspended,
    retainPreview: !!retainPreview,
    lingering: !!heldRow || recover,
    row:
      selectedRow ??
      (recover && memory ? { itemRef: memory.itemRef, fields: {} } : undefined),
    onPreviewUnavailable: (ref) => {
      if (recover && itemKey(ref) === selectedItem) setDenied(selectedItem);
    },
    shortcuts,
    shown: !!previewShown && (!suspended || !!retainPreview),
    onPreviewFocusFallback: () => {
      if (suspended || interactiveOverlay()) return;
      if (list.current) restoreFocusWithoutTooltip(list.current);
      if (document.activeElement === document.body) onEmptyFocus();
    },
    openSource,
    openMarkdownLink,
    timeline,
    readPreviewAccess,
    interaction,
    selectionRevision,
    dwellIntent:
      openIntent?.item === (selectedRow && itemKey(selectedRow.itemRef))
        ? openIntent?.revision
        : undefined,
    requireDwellIntent: true,
    previousOrder: previous,
    onResult: accept,
    visibleSlots: () => {
      const surface = list.current?.getBoundingClientRect();
      if (!surface) return [];
      return [
        ...(list.current?.querySelectorAll<HTMLElement>('[data-row-key]') ??
          []),
      ].flatMap((element, index) => {
        const rect = element.getBoundingClientRect();
        return element.dataset.itemKey &&
          element.dataset.rowKey &&
          rect.bottom > surface.top &&
          rect.top < surface.bottom
          ? [
              {
                key: element.dataset.itemKey,
                occurrence: element.dataset.rowKey,
                index,
              },
            ]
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
  useLayoutEffect(() => {
    if (readStamp && actions.admittedPreview)
      setReadTitle({
        stamp: readStamp,
        title: actions.admittedPreview.title,
      });
    else setReadTitle(undefined);
  }, [readStamp, actions.admittedPreview]);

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
    if (!keys || !rows) {
      held.current = true;
      previousRows.current = [];
      setLingering(undefined);
      setOpenIntent(undefined);
      setSelectionIntent(undefined);
      return;
    }
    held.current = false;
    if (active !== undefined) admitted.current = true;
    previousRows.current = rows;
    previousAccess.current = live?.withdrawnAt;
    if (heldRow && !recoveredRow && lingering !== heldRow)
      setLingering(heldRow);
    if ((!heldRow || recoveredRow) && lingering) setLingering(undefined);
    if (selectionIntent && (!pending || reconciled || settled))
      setSelectionIntent(undefined);
    if (
      decided &&
      !visible.has(decided.item) &&
      !live?.projection.opened?.has(decided.item)
    )
      setDecided(undefined);
    previous.current = occurrences!;
    if (selectedRow && !heldRow && live?.marker) {
      const sameItem =
        memory && itemKey(memory.itemRef) === itemKey(selectedRow.itemRef);
      selectionMemory.current = {
        itemRef: selectedRow.itemRef,
        occurrenceId: selectedRow.occurrenceId,
        slot: keys.indexOf(active!),
        marker: live.marker,
        generation: live.generation,
        settings: settingsStamp,
        opened: !!(sameItem && memory.opened),
      };
    } else if (heldRow && memory) {
      selectionMemory.current = {
        ...memory,
        opened: true,
        slot: heldIndex ?? memory.slot,
      };
    } else if (!recover) {
      selectionMemory.current = undefined;
    }
    if (selected !== active && !recover) setSelected(active);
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
  const scrolledIntent = useRef(0);
  useLayoutEffect(() => {
    if (
      scrolledIntent.current !== interaction.current &&
      active !== undefined &&
      list.current === document.activeElement
    )
      document
        .getElementById(optionId(active))
        ?.scrollIntoView?.({ block: 'nearest' });
    scrolledIntent.current = interaction.current;
  });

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
    actions.markers.filter((entry) => entry.slot !== undefined).length +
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

  const pane = (children?: ReactNode) => (
    <ScrollAnchor
      scope={databaseChanged ? undefined : 'list'}
      port={() => list.current}
      kind="list"
    >
      <ScrollAnchor
        scope={
          databaseChanged
            ? undefined
            : selectedRow
              ? itemKey(selectedRow.itemRef)
              : selectedItem
        }
        port={() => previewPort?.current ?? null}
        kind="preview"
      >
        {children}
      </ScrollAnchor>
    </ScrollAnchor>
  );
  if (!live || !keys || !rows) return pane();
  const empty = keys.length === 0;
  const slots = actions.markers
    .filter((entry) => entry.slot !== undefined)
    .sort((a, b) => a.slot!.index - b.slot!.index)
    .map((entry) => ({
      id: id + '-feedback-' + entry.actionId,
      index: (() => {
        const retained =
          occurrences?.findIndex(({ key }) => key === entry.slot!.occurrence) ??
          -1;
        return retained >= 0
          ? retained + 1
          : Math.min(entry.slot!.index, rows.length);
      })(),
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
          items={() => actions.menu(row, 'row_menu')}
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
  const contents = renderPanes(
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
    selectedRow
      ? title(selectedRow.fields.title)
      : actions.admittedPreview?.title,
    actions.previewNode,
  );
  return pane(contents);
}
