import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  EdgeZone,
  Icon,
  NavItem,
  SectionLabel,
  shellGeometry,
  shellIcons,
  Splitter,
  ViewsColumn,
  ViewsRegion,
} from '@accomplice/ui';
import type { ViewPreset } from '@accomplice/contract';
import { shellActions } from './actions.js';
import { activeModal, focusAvailable, useRemovalFocus } from './focus.js';

const column = shellGeometry.column;
type Mode = 'in-place' | 'overlay' | 'peek';

export function useViewsColumn({
  width,
  focusContent,
  modal,
  popoverOpen,
  live,
  selected,
  directory,
  onView,
  onBrowse,
}: {
  width: number;
  focusContent: () => void;
  modal: boolean;
  popoverOpen: boolean;
  live?: boolean;
  selected?: string | undefined;
  directory?: readonly ViewPreset[] | undefined;
  onView?: (id: string) => void;
  onBrowse?: () => void;
}) {
  const todo = directory?.find(({ key }) => key === 'todo');
  const pins =
    directory?.filter(
      ({ key, definition }) => key !== 'todo' && definition.pinned,
    ) ?? [];
  const wide = width > shellGeometry.overlayAt;
  const [wideOpen, setWideOpen] = useState(true);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  const [savedWidth, setWidth] = useState<number>(column.initial);
  const [dragging, setDragging] = useState(false);
  const nearEdge = useRef(false);
  const restore = useRef(false);
  const opening = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const removedWithFocus = useRef(false);
  const attachColumn = useRemovalFocus<HTMLElement>(removedWithFocus);
  const id = useId();
  const explicit = wide ? wideOpen : overlayOpen;
  const mode: Mode | undefined = explicit
    ? wide
      ? 'in-place'
      : 'overlay'
    : peek
      ? 'peek'
      : undefined;
  const max = Math.max(column.min, Math.min(column.max, width));
  const columnWidth = Math.min(savedWidth, max);

  function inside(target: EventTarget | null) {
    return target instanceof Node && region.current?.contains(target);
  }

  function toggle() {
    if (modal || activeModal()) return;
    if (explicit) {
      restore.current = !!inside(document.activeElement);
      if (wide) setWideOpen(false);
      else setOverlayOpen(false);
      // The column leaves from under the pointer without a leave event.
      nearEdge.current = false;
    } else {
      if (wide) setWideOpen(true);
      else {
        opening.current = true;
        setOverlayOpen(true);
      }
    }
    setPeek(false);
  }

  useLayoutEffect(() => {
    if (wide) setOverlayOpen(false);
  }, [wide]);

  useLayoutEffect(() => {
    if (mode === 'overlay' && opening.current) {
      opening.current = false;
      if (!modal && !activeModal()) browse.current?.focus();
    }
    if (!mode) {
      const returnFocus = restore.current || removedWithFocus.current;
      restore.current = false;
      removedWithFocus.current = false;
      if (
        returnFocus &&
        !modal &&
        !activeModal() &&
        document.activeElement === document.body
      )
        focusAvailable(button.current);
    }
  }, [mode, modal]);

  useEffect(() => {
    if (modal) setPeek(false);
  }, [modal]);

  useEffect(() => {
    if (
      mode === 'peek' &&
      !nearEdge.current &&
      !dragging &&
      !inside(document.activeElement)
    )
      setPeek(false);
  }, [mode, dragging]);

  useLayoutEffect(() => {
    let outsideTimer: ReturnType<typeof setTimeout> | undefined;
    function keydown(event: KeyboardEvent) {
      if (modal || activeModal()) return;
      // Passive tooltips do not own Escape; the interactive popover does.
      if (
        event.key === 'Escape' &&
        !popoverOpen &&
        (mode === 'peek' || mode === 'overlay')
      ) {
        event.preventDefault();
        restore.current = !!inside(document.activeElement);
        setPeek(false);
        setOverlayOpen(false);
      }
    }
    function focusin(event: FocusEvent) {
      if (modal || activeModal() || inside(event.target)) return;
      if (mode === 'overlay' && event.target !== button.current)
        setOverlayOpen(false);
      if (mode === 'peek' && !nearEdge.current && !dragging) setPeek(false);
    }
    function focusout(event: FocusEvent) {
      if (
        mode !== 'peek' ||
        !inside(event.target) ||
        event.relatedTarget ||
        nearEdge.current ||
        dragging ||
        modal ||
        activeModal()
      )
        return;
      // A blur to the body need not produce focusin.
      setPeek(false);
    }
    function pointerdown(event: PointerEvent) {
      if (
        mode !== 'overlay' ||
        modal ||
        activeModal() ||
        inside(event.target) ||
        (event.target instanceof Node && button.current?.contains(event.target))
      )
        return;
      const owned = inside(document.activeElement);
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              'button, [tabindex], a[href], input, select, textarea, [contenteditable="true"]',
            )
          : null;
      // Let native pointer focus settle. A focusable outside target already
      // dismisses via focusin and retains its normal click/keyboard action.
      clearTimeout(outsideTimer);
      outsideTimer = setTimeout(() => {
        if (activeModal()) return;
        if (
          owned &&
          (inside(document.activeElement) ||
            document.activeElement === document.body)
        ) {
          // WebKit may not give a clicked button pointer focus. Use the
          // outside control when possible, not the Views fallback.
          restore.current = !focusAvailable(target);
        }
        setOverlayOpen(false);
      }, 0);
    }
    document.addEventListener('keydown', keydown);
    document.addEventListener('focusin', focusin);
    document.addEventListener('focusout', focusout);
    document.addEventListener('pointerdown', pointerdown, true);
    return () => {
      clearTimeout(outsideTimer);
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('focusin', focusin);
      document.removeEventListener('focusout', focusout);
      document.removeEventListener('pointerdown', pointerdown, true);
    };
  }, [mode, wide, modal, popoverOpen, dragging]);

  function onDragging(
    next: boolean,
    point?: { clientX: number; clientY: number },
  ) {
    if (!next && point && document.elementFromPoint)
      nearEdge.current = !!inside(
        document.elementFromPoint(point.clientX, point.clientY),
      );
    setDragging(next);
  }

  function navigate(run: () => void) {
    run();
    focusContent();
    setOverlayOpen(false);
    setPeek(false);
  }

  return {
    button,
    id,
    mode,
    explicit,
    columnWidth,
    toggle,
    column: (
      <ViewsRegion
        ref={region}
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch' || nearEdge.current) return;
          nearEdge.current = true;
          if (!explicit && !modal && !activeModal()) setPeek(true);
        }}
        onPointerLeave={() => {
          nearEdge.current = false;
          if (mode === 'peek' && !inside(document.activeElement) && !dragging)
            setPeek(false);
        }}
      >
        {!mode || mode === 'peek' ? <EdgeZone /> : null}
        {mode && (
          <ViewsColumn
            ref={attachColumn}
            id={id}
            aria-label="Views"
            mode={mode}
            handle={
              <Splitter
                label="Resize views"
                controls={id}
                mode={mode}
                min={column.min}
                max={max}
                value={columnWidth}
                onResize={setWidth}
                onReset={() => setWidth(column.initial)}
                onDragging={onDragging}
              />
            }
          >
            <NavItem
              disabled={!live}
              current={!!todo && selected === todo.definition.id}
              {...(todo
                ? {
                    count: todo.counts.total,
                    onActivate: () =>
                      navigate(() => onView?.(todo.definition.id)),
                  }
                : {})}
              icon={<Icon icon={shellIcons.todo} />}
            >
              To do
            </NavItem>
            {pins.length > 0 && (
              <>
                <SectionLabel as="h2">Pinned</SectionLabel>
                {pins.map(({ definition, counts }) => (
                  <NavItem
                    key={definition.id}
                    current={selected === definition.id}
                    count={counts.total}
                    onActivate={() => navigate(() => onView?.(definition.id))}
                  >
                    {definition.name}
                  </NavItem>
                ))}
              </>
            )}
            <NavItem
              ref={browse}
              current={selected === 'browse'}
              onActivate={() => navigate(() => onBrowse?.())}
              icon={<Icon icon={shellActions.browse.icon} />}
            >
              {shellActions.browse.label}
            </NavItem>
          </ViewsColumn>
        )}
      </ViewsRegion>
    ),
  };
}
