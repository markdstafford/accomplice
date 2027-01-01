import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { KeyboardEvent, ReactElement, ReactNode, Ref } from 'react';
import { Keys } from './keys.tsx';
import type { KeyHint } from './keys.tsx';

const PortalTarget = createContext<HTMLElement | null | undefined>(undefined);
type TooltipGate = { openSurfaces: number };
const ScopedTooltipGate = createContext<TooltipGate | null>(null);
const NoticeArea = createContext<
  | readonly [HTMLElement | null, (element: HTMLElement | null) => void]
  | undefined
>(undefined);
// Returning focus after dismissal is not a request to describe the trigger.
const restoringFocus = new WeakSet<HTMLElement>();
// Radix restores focus synchronously after its close callback. Leave its
// outside-click handling intact and suppress only the resulting tooltip.
export function suppressReturnTooltip(target: HTMLElement | null) {
  if (!target) return;
  restoringFocus.add(target);
  queueMicrotask(() => restoringFocus.delete(target));
}
export function restoreFocusWithoutTooltip(target: HTMLElement) {
  suppressReturnTooltip(target);
  target.focus({ preventScroll: true });
}
const activeTooltip = new WeakMap<
  Document,
  { gate: TooltipGate | null; close: () => void }
>();

/** The target owns this scope's tokens and must be inside any enclosing modal. */
export function OverlayScope({
  target,
  children,
}: {
  target: HTMLElement | null;
  children: ReactNode;
}) {
  const [gate] = useState<TooltipGate>(() => ({ openSurfaces: 0 }));
  const notices = useState<HTMLElement | null>(null);
  return (
    <PortalTarget.Provider value={target}>
      <ScopedTooltipGate.Provider value={gate}>
        <NoticeArea.Provider value={notices}>{children}</NoticeArea.Provider>
      </ScopedTooltipGate.Provider>
    </PortalTarget.Provider>
  );
}

/** Where notices go while a page keeps a place for them beside its controls. */
export function useNoticeArea() {
  return useContext(NoticeArea)?.[0] ?? null;
}

/** Keeps notices off the page's own controls. The nearest scope uses it. */
export function NoticeSlot() {
  const set = useContext(NoticeArea)?.[1];
  return <div className="ac-ui-notice-slot" ref={set} />;
}

export function useOverlayTarget() {
  const target = useContext(PortalTarget);
  if (target === undefined)
    throw new Error('Shared overlays require an OverlayScope');
  return target;
}

/** Count surfaces, not triggers: a nested Select can close before its Popover. */
export function useMenuSurface(open: boolean) {
  const target = useOverlayTarget();
  const gate = useContext(ScopedTooltipGate);
  useLayoutEffect(() => {
    if (!open || !target || !gate) return;
    const doc = target.ownerDocument;
    gate.openSurfaces++;
    const tooltip = activeTooltip.get(doc);
    if (tooltip?.gate === gate) {
      activeTooltip.delete(doc);
      tooltip.close();
    }
    return () => {
      gate.openSurfaces--;
    };
  }, [gate, open, target]);
}

export type OverlayProps = {
  trigger?: ReactElement;
  title: string;
  description?: string | undefined;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function Dialog({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  closeLabel,
}: OverlayProps & {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: globalThis.KeyboardEvent) => void;
  closeLabel?: string;
}) {
  const target = useOverlayTarget();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && (
        <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      )}
      {target && (
        <DialogPrimitive.Portal container={target}>
          <DialogPrimitive.Overlay className="ac-ui-scrim" />
          <DialogBody
            title={title}
            description={description}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            closeLabel={closeLabel}
            onEscapeKeyDown={onEscapeKeyDown}
          >
            {children}
          </DialogBody>
        </DialogPrimitive.Portal>
      )}
    </DialogPrimitive.Root>
  );
}

function DialogBody({
  title,
  description,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  closeLabel,
}: Pick<OverlayProps, 'title' | 'description' | 'children'> & {
  onOpenAutoFocus: ((event: Event) => void) | undefined;
  onCloseAutoFocus: ((event: Event) => void) | undefined;
  onEscapeKeyDown: ((event: globalThis.KeyboardEvent) => void) | undefined;
  closeLabel: string | undefined;
}) {
  // Using the content itself as the nested target keeps portalled focus and
  // accessibility inside this modal without putting fixed content in its scroller.
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const descriptionProps = description ? {} : { 'aria-describedby': undefined };
  return (
    <DialogPrimitive.Content
      ref={setContent}
      className="ac-ui-overlay ac-ui-dialog"
      aria-modal="true"
      {...(onOpenAutoFocus && { onOpenAutoFocus })}
      {...(onCloseAutoFocus && { onCloseAutoFocus })}
      {...(onEscapeKeyDown && { onEscapeKeyDown })}
      {...descriptionProps}
    >
      <div className="ac-ui-dialog-body">
        <DialogPrimitive.Title className="ac-ui-overlay-title">
          {title}
        </DialogPrimitive.Title>
        {description && (
          <DialogPrimitive.Description>
            {description}
          </DialogPrimitive.Description>
        )}
        <OverlayScope target={content}>{children}</OverlayScope>
        <DialogPrimitive.Close
          className="ac-ui-button"
          data-variant="secondary"
        >
          {closeLabel ?? 'Close dialog'}
        </DialogPrimitive.Close>
      </div>
    </DialogPrimitive.Content>
  );
}

export function Popover({
  width,
  layout,
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  contentRef,
  onCloseAutoFocus,
  boundary,
  preview = false,
}: OverlayProps & {
  width?: 'view-settings';
  layout?: 'scrolling';
  trigger: ReactElement;
  contentRef?: Ref<HTMLDivElement>;
  onCloseAutoFocus?: (event: Event) => void;
  /** Place the panel inside this pane instead of below the trigger. */
  boundary?: HTMLElement | null | undefined;
  /** Opened by pointing at it. It leaves the keyboard where it was. */
  preview?: boolean;
}) {
  const target = useOverlayTarget();
  const [origin, setOrigin] = useState<HTMLButtonElement | null>(null);
  // A single virtual anchor lets placement change without replacing the
  // trigger, content, or the focus scope. Its pane position is the top edge
  // of the collision rectangle, with the panel placed inward from that edge.
  const anchor = useMemo(() => {
    const element = boundary ?? origin;
    return {
      current: {
        contextElement: element ?? undefined,
        getBoundingClientRect: () => {
          const rect = element?.getBoundingClientRect();
          if (!rect) return new DOMRect();
          return boundary ? new DOMRect(rect.x, rect.y, rect.width, 0) : rect;
        },
      },
    };
  }, [boundary, origin]);
  const [internalOpen, setOpen] = useState(false);
  useMenuSurface(open ?? internalOpen);
  function change(next: boolean) {
    if (open === undefined) setOpen(next);
    onOpenChange?.(next);
  }
  function letTabLeave(event: KeyboardEvent<HTMLElement>) {
    if (
      event.key !== 'Tab' ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    // Radix loops even for a non-modal popover. At the boundary, let Tab
    // continue from the trigger, not from the portal's physical DOM order.
    const candidates = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
      ),
    ).filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(':disabled') &&
        !element.closest('[inert], [aria-hidden="true"]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible',
    );
    const edge = event.shiftKey ? candidates[0] : candidates.at(-1);
    if (edge && edge !== document.activeElement) return;
    if (!origin?.isConnected) return;
    event.stopPropagation();
    restoreFocusWithoutTooltip(origin);
    // Closing View settings replaces its trigger with More. Keep it mounted
    // through native Tab navigation and let the outside focus close it.
    if (width !== 'view-settings') change(false);
  }
  return (
    <PopoverPrimitive.Root
      open={open ?? internalOpen}
      onOpenChange={change}
      modal={false}
    >
      {width === 'view-settings' && (
        <PopoverPrimitive.Anchor virtualRef={anchor} />
      )}
      <PopoverPrimitive.Trigger asChild ref={setOrigin}>
        {trigger}
      </PopoverPrimitive.Trigger>
      {target && (
        <PopoverPrimitive.Portal container={target}>
          <PopoverPrimitive.Content
            ref={contentRef}
            data-preview={preview || undefined}
            onOpenAutoFocus={(event) => {
              if (preview) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              suppressReturnTooltip(origin);
              onCloseAutoFocus?.(event);
            }}
            onKeyDownCapture={letTabLeave}
            className="ac-ui-overlay ac-ui-popover"
            data-width={width}
            data-layout={layout}
            data-pane-bounded={boundary ? true : undefined}
            sideOffset={8}
            align={boundary ? 'start' : 'center'}
            alignOffset={boundary ? 8 : 0}
            collisionPadding={8}
            collisionBoundary={boundary ?? []}
            avoidCollisions={!boundary}
          >
            <PopoverPrimitive.Title>
              <strong>{title}</strong>
            </PopoverPrimitive.Title>
            {description && (
              <PopoverPrimitive.Description>
                {description}
              </PopoverPrimitive.Description>
            )}
            {children}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      )}
    </PopoverPrimitive.Root>
  );
}

export type HoverPopoverMode = 'closed' | 'preview' | 'pinned';
/**
 * A popover that also opens while the pointer is over its trigger. That
 * preview takes no focus. A click or Return keeps it open and moves into it.
 */
export function HoverPopover({
  mode,
  onModeChange,
  contentRef,
  onCloseAutoFocus,
  ...props
}: Omit<
  Parameters<typeof Popover>[0],
  'open' | 'onOpenChange' | 'preview' | 'width' | 'boundary'
> & {
  mode: HoverPopoverMode;
  onModeChange: (mode: HoverPopoverMode) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Closing a preview has no focus to give back.
  const wasPinned = useRef(false);
  const arrived = useRef(false);
  const latest = useRef(mode);
  useLayoutEffect(() => {
    latest.current = mode;
    if (mode === 'pinned') wasPinned.current = true;
  }, [mode]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      panel.current = node;
      if (typeof contentRef === 'function') contentRef(node);
      else if (contentRef) contentRef.current = node;
    },
    [contentRef],
  );
  function change(next: HoverPopoverMode) {
    clearTimeout(timer.current);
    if (next === 'pinned') wasPinned.current = true;
    if (next !== latest.current) onModeChange(next);
  }
  // Time to cross the gap between the trigger and the panel.
  function later(from: HoverPopoverMode, to: HoverPopoverMode, ms: number) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (latest.current === from) change(to);
    }, ms);
  }
  return (
    <span
      onPointerEnter={() => {
        clearTimeout(timer.current);
        arrived.current = true;
      }}
      onPointerMove={({ movementX, movementY }) => {
        // A trigger that moved under a still pointer was not pointed at.
        if (!arrived.current || (!movementX && !movementY)) return;
        arrived.current = false;
        later('closed', 'preview', 150);
      }}
      onPointerLeave={() => later('preview', 'closed', 250)}
      onFocusCapture={(event) => {
        if (panel.current?.contains(event.target)) change('pinned');
      }}
      onClickCapture={(event) => {
        clearTimeout(timer.current);
        if (
          mode !== 'preview' ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        // The trigger would close what it now keeps open.
        event.preventDefault();
        event.stopPropagation();
        change('pinned');
        panel.current
          ?.querySelector<HTMLElement>('a[href], button:not(:disabled)')
          ?.focus();
      }}
    >
      <Popover
        {...props}
        open={mode !== 'closed'}
        onOpenChange={(open) => change(open ? 'pinned' : 'closed')}
        preview={mode === 'preview'}
        contentRef={attach}
        onCloseAutoFocus={(event) => {
          if (!wasPinned.current) event.preventDefault();
          wasPinned.current = false;
          onCloseAutoFocus?.(event);
        }}
      />
    </span>
  );
}
/** One heading in a popover, with what belongs under it. */
export function PopoverSection({
  title,
  children,
}: {
  title?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section className="ac-ui-popover-section">
      {title && <h3>{title}</h3>}
      {children}
    </section>
  );
}

/** Only this region scrolls in a scrolling Popover. */
export function PopoverBody({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      className="ac-ui-popover-body"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

/** What will happen, or what is happening, between the body and the footer. */
export function PopoverStatus({ children }: { children: ReactNode }) {
  return <div className="ac-ui-popover-status">{children}</div>;
}

export function PopoverFooter({
  leading,
  children,
}: {
  leading?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ac-ui-popover-footer">
      {leading && <div>{leading}</div>}
      <div>{children}</div>
    </div>
  );
}

/** One read-only inspector, anchored to a control owned by the caller. */
export function AnchoredInspector({
  anchor,
  label,
  children,
  onDismiss,
  contentRef,
}: {
  anchor: HTMLElement;
  label: string;
  children: ReactNode;
  onDismiss: () => void;
  contentRef?: Ref<HTMLDivElement>;
}) {
  const target = useOverlayTarget();
  useMenuSurface(true);
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  return (
    <PopoverPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <PopoverPrimitive.Anchor virtualRef={anchorRef} />
      {target && (
        <PopoverPrimitive.Portal container={target}>
          <PopoverPrimitive.Content
            ref={contentRef}
            className="ac-ui-overlay ac-ui-popover ac-ui-inspector"
            aria-label={label}
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target instanceof Node && anchor.contains(event.target))
                event.preventDefault();
            }}
          >
            {children}
            <PopoverPrimitive.Close asChild>
              <button
                type="button"
                className="ac-ui-button"
                data-variant="ghost"
              >
                Close
              </button>
            </PopoverPrimitive.Close>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      )}
    </PopoverPrimitive.Root>
  );
}

export function Tooltip({
  trigger,
  label,
  hint,
  kind,
}: {
  trigger: ReactElement;
  label: string;
  hint?: KeyHint | undefined;
  kind?: 'destination';
}) {
  const target = useOverlayTarget();
  const gate = useContext(ScopedTooltipGate);
  const document = target?.ownerDocument;
  const movedInside = useRef(false);
  // Set from the request to open until Radix listens for dismissal, which it
  // does only once the tooltip has drawn. A busy page can make that gap long.
  const stopWaiting = useRef<(() => void) | null>(null);
  const [open, setOpen] = useState(false);
  const [registration] = useState(() => ({
    gate,
    close: () => {
      stopWaiting.current?.();
      setOpen(false);
    },
  }));
  useEffect(
    () => () => {
      stopWaiting.current?.();
      if (document && activeTooltip.get(document) === registration)
        activeTooltip.delete(document);
    },
    [document, registration],
  );

  useEffect(() => {
    if (open) stopWaiting.current?.();
  }, [open]);

  useEffect(() => {
    if (!open || !document?.defaultView) return;
    const win = document.defaultView;
    const close = () => setOpen(false);
    win.addEventListener('blur', close);
    return () => win.removeEventListener('blur', close);
  }, [document, open]);

  function cancelWhileWaiting() {
    const win = document?.defaultView;
    if (!win) return;
    const cancel = () => changeOpen(false);
    // Leave the event alone: nothing is showing for Escape to dismiss.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };
    win.addEventListener('keydown', onKeyDown, true);
    win.addEventListener('blur', cancel);
    stopWaiting.current = () => {
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('blur', cancel);
      stopWaiting.current = null;
    };
  }

  function changeOpen(next: boolean) {
    if (next && gate?.openSurfaces) return;
    if (!next) stopWaiting.current?.();
    else if (!open && !stopWaiting.current) cancelWhileWaiting();
    if (document) {
      const previous = activeTooltip.get(document);
      if (next && previous !== registration) {
        previous?.close();
        activeTooltip.set(document, registration);
      } else if (!next && previous === registration) {
        activeTooltip.delete(document);
      }
    }
    setOpen(next);
  }

  return (
    <TooltipPrimitive.Provider delayDuration={0}>
      <TooltipPrimitive.Root open={open} onOpenChange={changeOpen}>
        <TooltipPrimitive.Trigger
          asChild
          onFocus={(event) => {
            if (restoringFocus.has(event.currentTarget)) event.preventDefault();
          }}
          // Layout changes can move a new trigger under a stationary pointer.
          // Require real movement and do not reopen after Escape until re-entry.
          onPointerMove={(event) => {
            event.preventDefault();
            if (
              event.pointerType === 'touch' ||
              movedInside.current ||
              event.buttons
            )
              return;
            movedInside.current = true;
            changeOpen(true);
          }}
          onPointerLeave={() => {
            movedInside.current = false;
            // Once drawn, Radix lets the pointer travel onto the tooltip.
            if (stopWaiting.current) changeOpen(false);
          }}
        >
          {trigger}
        </TooltipPrimitive.Trigger>
        {target && (
          <TooltipPrimitive.Portal container={target}>
            <TooltipPrimitive.Content
              className="ac-ui-overlay ac-ui-tooltip"
              data-kind={kind}
              sideOffset={8}
              collisionPadding={8}
            >
              <span>{label}</span>
              {hint && <Keys hint={hint} />}
            </TooltipPrimitive.Content>
          </TooltipPrimitive.Portal>
        )}
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

export function Confirmation({
  open,
  onOpenChange,
  title,
  description,
  children,
  restoreFocus,
  disabled,
  confirm,
  confirmLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children?: ReactNode;
  restoreFocus: () => void;
  disabled?: boolean;
  confirm: () => void;
  confirmLabel: string;
}) {
  const target = useOverlayTarget();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {target && (
        <DialogPrimitive.Portal container={target}>
          <DialogPrimitive.Overlay className="ac-ui-scrim" />
          <DialogPrimitive.Content
            className="ac-ui-overlay ac-ui-dialog"
            aria-modal="true"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              restoreFocus();
            }}
          >
            <div className="ac-ui-dialog-body">
              <DialogPrimitive.Title className="ac-ui-overlay-title">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description>
                {description}
              </DialogPrimitive.Description>
              {children}
              <DialogPrimitive.Close
                className="ac-ui-button"
                data-variant="secondary"
              >
                Cancel
              </DialogPrimitive.Close>
              <button
                type="button"
                className="ac-ui-button"
                data-variant="primary"
                disabled={disabled}
                onClick={confirm}
              >
                {confirmLabel}
              </button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      )}
    </DialogPrimitive.Root>
  );
}
