import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement, ReactNode, Ref } from 'react';
import { Keys } from './keys.tsx';
import type { KeyHint } from './keys.tsx';

const PortalTarget = createContext<HTMLElement | null | undefined>(undefined);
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
const activeTooltip = new WeakMap<Document, (open: boolean) => void>();

/** The target owns this scope's tokens and must be inside any enclosing modal. */
export function OverlayScope({
  target,
  children,
}: {
  target: HTMLElement | null;
  children: ReactNode;
}) {
  return (
    <PortalTarget.Provider value={target}>{children}</PortalTarget.Provider>
  );
}

export function useOverlayTarget() {
  const target = useContext(PortalTarget);
  if (target === undefined)
    throw new Error('Shared overlays require an OverlayScope');
  return target;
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
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  contentRef,
  onCloseAutoFocus,
}: OverlayProps & {
  width?: 'view-settings';
  trigger: ReactElement;
  contentRef?: Ref<HTMLDivElement>;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const target = useOverlayTarget();
  const origin = useRef<HTMLButtonElement>(null);
  const [internalOpen, setOpen] = useState(false);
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
    if (!origin.current?.isConnected) return;
    event.stopPropagation();
    origin.current.focus({ preventScroll: true });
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
      <PopoverPrimitive.Trigger asChild ref={origin}>
        {trigger}
      </PopoverPrimitive.Trigger>
      {target && (
        <PopoverPrimitive.Portal container={target}>
          <PopoverPrimitive.Content
            ref={contentRef}
            onCloseAutoFocus={(event) => {
              suppressReturnTooltip(origin.current);
              onCloseAutoFocus?.(event);
            }}
            onKeyDownCapture={letTabLeave}
            className="ac-ui-overlay ac-ui-popover"
            data-width={width}
            sideOffset={8}
            collisionPadding={8}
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

export function Tooltip({
  trigger,
  label,
  hint,
}: {
  trigger: ReactElement;
  label: string;
  hint?: KeyHint | undefined;
}) {
  const target = useOverlayTarget();
  const document = target?.ownerDocument;
  const movedInside = useRef(false);
  const [open, setOpen] = useState(false);
  useEffect(
    () => () => {
      if (document && activeTooltip.get(document) === setOpen)
        activeTooltip.delete(document);
    },
    [document],
  );

  useEffect(() => {
    if (!open || !document?.defaultView) return;
    const win = document.defaultView;
    const close = () => setOpen(false);
    win.addEventListener('blur', close);
    return () => win.removeEventListener('blur', close);
  }, [document, open]);

  function changeOpen(next: boolean) {
    if (document) {
      const previous = activeTooltip.get(document);
      if (next && previous !== setOpen) {
        previous?.(false);
        activeTooltip.set(document, setOpen);
      } else if (!next && previous === setOpen) {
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
          }}
        >
          {trigger}
        </TooltipPrimitive.Trigger>
        {target && (
          <TooltipPrimitive.Portal container={target}>
            <TooltipPrimitive.Content
              className="ac-ui-overlay ac-ui-tooltip"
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
