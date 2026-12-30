import {
  createContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import {
  CircleAlert,
  Download,
  ExternalLink,
  List,
  ListTodo,
  MessageCircle,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { Icon } from './keys.tsx';
import { Tooltip } from './overlays.tsx';

export const shellIcons = {
  download: Download,
  externalLink: ExternalLink,
  views: PanelLeft,
  preview: PanelRight,
  chat: MessageCircle,
  viewSettings: SlidersHorizontal,
  appSettings: Settings,
  sourceWarning: TriangleAlert,
  serviceDown: CircleAlert,
  browse: List,
  todo: ListTodo,
} as const;

export const shellGeometry = {
  overlayAt: 900,
  stackAt: 680,
  hideUnavailableChatAt: 440,
  previewOverflowBelow: 400,
  column: { min: 200, max: 420, initial: 244 },
  paneMin: 200,
  paneGap: 8,
  previewMargin: 8,
  previewShare: 0.44,
} as const;

export const clampWidth = (width: number, min: number, max: number) =>
  Math.min(max, Math.max(min, width));

function subscribeWidth(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

export function useShellWidth() {
  return useSyncExternalStore(
    subscribeWidth,
    () => window.innerWidth,
    () => 1280,
  );
}

export function ShellFrame({
  children,
  columnWidth,
  inPlace,
  reducedMotion,
  width,
}: {
  children: ReactNode;
  columnWidth: number;
  inPlace: boolean;
  reducedMotion?: boolean;
  width: number;
}) {
  return (
    <div
      className="ac-ui-shell"
      // eslint-disable-next-line accomplice-style/no-one-off -- Measured splitter geometry feeds this library-owned grid custom property.
      style={{ '--ac-column-width': `${columnWidth}px` } as CSSProperties}
      data-in-place={inPlace}
      data-reduced-motion={reducedMotion}
      data-compact-toolbar={width <= shellGeometry.hideUnavailableChatAt}
      data-narrow-toolbar={width <= shellGeometry.stackAt}
    >
      {children}
    </div>
  );
}

export function ShellToolbar({
  controls,
  title,
  search,
  actions,
  nativeDrag = false,
}: {
  controls: ReactNode;
  title: ReactNode;
  search: ReactNode;
  actions: ReactNode;
  nativeDrag?: boolean;
}) {
  return (
    <header className="ac-ui-shell-toolbar">
      {nativeDrag && (
        <div className="ac-ui-shell-drag" data-tauri-drag-region />
      )}
      <div className="ac-ui-shell-controls">{controls}</div>
      <div className="ac-ui-shell-toolbar-content">
        <div className="ac-ui-shell-title">{title}</div>
        {search}
        <div className="ac-ui-shell-actions">{actions}</div>
      </div>
    </header>
  );
}

export function ShellCount({
  total,
  unread,
}: {
  total: number;
  unread?: number;
}) {
  return (
    <span className="ac-ui-shell-count" role="group" aria-label="Item count">
      {unread === undefined ? null : `${unread} unread | `}
      {total} total
    </span>
  );
}

/**
 * Stands in until search exists. It is a real, read-only field so that focus
 * lands on it and typing there counts as typing, never as a shortcut.
 */
export function SearchPlaceholder() {
  return (
    <div className="ac-ui-shell-search">
      <Icon icon={Search} />
      <Tooltip
        label="Search is coming later"
        trigger={
          <input
            type="search"
            readOnly
            aria-disabled="true"
            aria-label="Search or ask, coming later"
            placeholder="Search is coming later"
          />
        }
      />
    </div>
  );
}

export function ShellIndicator({
  children,
  tone,
  label,
}: {
  children: ReactNode;
  tone: 'warn' | 'danger';
  label?: string;
}) {
  return (
    <span
      className="ac-ui-shell-indicator"
      data-tone={tone}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      {children}
    </span>
  );
}

export function ViewsRegion(
  props: Omit<ComponentPropsWithRef<'div'>, 'className' | 'style'>,
) {
  return <div {...props} className="ac-ui-shell-views-region" />;
}

export function EdgeZone() {
  return <div className="ac-ui-shell-edge" aria-hidden="true" />;
}

export function ViewsColumn({
  children,
  handle,
  mode,
  ...props
}: Omit<ComponentPropsWithRef<'nav'>, 'style' | 'className'> & {
  mode: 'in-place' | 'overlay' | 'peek';
  handle: ReactNode;
}) {
  return (
    <nav {...props} className="ac-ui-shell-views" data-mode={mode}>
      <div className="ac-ui-shell-nav">{children}</div>
      {handle}
    </nav>
  );
}

export function ShellContent({
  children,
  as: Element = 'main',
}: {
  children: ReactNode;
  as?: 'main' | 'div';
}) {
  return <Element className="ac-ui-shell-content">{children}</Element>;
}

export function ShellStatus({
  loading,
  children,
}: {
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <p
      className={loading ? 'ac-ui-shell-loading' : 'ac-ui-sr'}
      role="status"
      aria-live="polite"
    >
      {children}
    </p>
  );
}

export function CenterPane({ children }: { children: ReactNode }) {
  return <div className="ac-ui-shell-center">{children}</div>;
}

export function PaneFrame({
  list,
  preview,
  handle,
  empty,
  stacked,
  previewWidth,
  previewHidden = false,
  listRef,
}: {
  list: ReactNode;
  preview: ReactNode;
  handle?: ReactNode;
  empty?: ReactNode;
  stacked: boolean;
  previewWidth: number;
  previewHidden?: boolean;
  listRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      className="ac-ui-panes"
      data-preview-hidden={previewHidden || undefined}
      data-stacked={stacked}
      // eslint-disable-next-line accomplice-style/no-one-off -- Measured splitter geometry feeds this library-owned grid custom property.
      style={{ '--ac-preview-width': `${previewWidth}px` } as CSSProperties}
    >
      <div className="ac-ui-list-pane" ref={listRef}>
        {list}
      </div>
      {!previewHidden && <div className="ac-ui-pane-gap">{handle}</div>}
      {!previewHidden && preview}
      {empty && <div className="ac-ui-panes-empty">{empty}</div>}
    </div>
  );
}

export const PreviewOverflow = createContext(false);

export function PreviewPane({
  ref,
  children,
  ...props
}: Omit<ComponentPropsWithRef<'section'>, 'style' | 'className'>) {
  const pane = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useImperativeHandle(ref, () => pane.current!, []);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let previous: boolean | undefined;
    function measure(width: number) {
      // A hidden shell has no pane geometry to apply.
      if (width <= 0) return;
      const next = width < shellGeometry.previewOverflowBelow;
      if (next === previous) return;
      previous = next;
      setNarrow(next);
    }
    measure(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      measure(
        entry?.borderBoxSize?.[0]?.inlineSize ??
          node.getBoundingClientRect().width,
      );
    });
    observer.observe(node, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);
  return (
    <section
      {...props}
      ref={pane}
      data-preview-scrollport=""
      className="ac-ui-preview-pane"
    >
      <PreviewOverflow.Provider value={narrow}>
        {children}
      </PreviewOverflow.Provider>
    </section>
  );
}

export function RowList(
  props: Omit<ComponentPropsWithRef<'div'>, 'className' | 'style'>,
) {
  return <div {...props} className="ac-ui-row-list" />;
}

export function RowEffects({ ref }: { ref: Ref<HTMLDivElement> }) {
  return <div ref={ref} aria-hidden="true" className="ac-ui-row-effects" />;
}

export function Splitter({
  ref,
  label,
  controls,
  min,
  max,
  value,
  onResize,
  onResizeEnd,
  onCancel,
  onReset,
  onDragging,
  edge = 'end',
  mode,
}: {
  ref?: Ref<HTMLDivElement>;
  label: string;
  controls: string;
  min: number;
  max: number;
  value: number;
  onResize: (width: number) => void;
  onResizeEnd?: ((width: number) => void) | undefined;
  onCancel?: (() => void) | undefined;
  onReset: () => void;
  onDragging?: (
    dragging: boolean,
    event?: { clientX: number; clientY: number },
  ) => void;
  /** The controlled pane is before an end divider and after a start divider. */
  edge?: 'start' | 'end';
  /** Change when layout changes the pointer's sizing coordinate system. */
  mode: string;
}) {
  const drag = useRef<{
    node: HTMLElement;
    pointer: number;
    x: number;
    width: number;
  }>(null);
  const lastKeyWidth = useRef<number | undefined>(undefined);
  const latest = useRef({ onCancel, onResizeEnd });
  latest.current = { onCancel, onResizeEnd };
  const dragging = useRef(onDragging);
  dragging.current = onDragging;
  function end(event?: { clientX: number; clientY: number }) {
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    if (held.node.hasPointerCapture?.(held.pointer))
      held.node.releasePointerCapture(held.pointer);
    dragging.current?.(false, event);
    if (event && event.clientX !== held.x)
      latest.current.onResizeEnd?.(
        clampWidth(held.width + direction * (event.clientX - held.x), min, max),
      );
    else latest.current.onCancel?.();
  }
  useLayoutEffect(
    () => () => {
      end();
      if (lastKeyWidth.current !== undefined) {
        lastKeyWidth.current = undefined;
        latest.current.onCancel?.();
      }
    },
    [mode],
  );
  const direction = edge === 'end' ? 1 : -1;
  function resize(width: number, keyboard = false) {
    const next = clampWidth(width, min, max);
    if (keyboard) lastKeyWidth.current = next;
    onResize(next);
  }
  return (
    <div
      ref={ref}
      className="ac-ui-splitter"
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${Math.round(value)} pixels`}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        const node = event.currentTarget;
        drag.current = {
          node,
          pointer: event.pointerId,
          x: event.clientX,
          width: value,
        };
        node.setPointerCapture?.(event.pointerId);
        onDragging?.(true);
        node.focus({ preventScroll: true });
      }}
      onPointerMove={(event) => {
        const held = drag.current;
        if (held?.pointer === event.pointerId)
          resize(held.width + direction * (event.clientX - held.x));
      }}
      onPointerUp={(event) => {
        if (event.pointerId === drag.current?.pointer) end(event);
      }}
      onPointerCancel={(event) => {
        if (event.pointerId === drag.current?.pointer) end();
      }}
      onLostPointerCapture={(event) => {
        if (event.pointerId === drag.current?.pointer) end();
      }}
      onDoubleClick={onReset}
      onBlur={() => {
        if (lastKeyWidth.current === undefined) return;
        lastKeyWidth.current = undefined;
        latest.current.onCancel?.();
      }}
      onKeyUp={(event) => {
        if (
          !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) ||
          lastKeyWidth.current === undefined
        )
          return;
        const next = lastKeyWidth.current;
        lastKeyWidth.current = undefined;
        latest.current.onResizeEnd?.(next);
      }}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        switch (event.key) {
          case 'ArrowLeft':
            resize((lastKeyWidth.current ?? value) - direction * 8, true);
            break;
          case 'ArrowRight':
            resize((lastKeyWidth.current ?? value) + direction * 8, true);
            break;
          case 'Home':
            resize(min, true);
            break;
          case 'End':
            resize(max, true);
            break;
          case 'Enter':
            onReset();
            break;
          default:
            return;
        }
        event.preventDefault();
      }}
    />
  );
}
