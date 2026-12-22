import {
  X,
  Eye,
  ListFilter,
  ArrowDownUp,
  Layers,
  ChevronRight,
  BellOff,
  Check,
  Ellipsis,
  ExternalLink,
  ScanLine,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { Icon } from './keys.tsx';
import { Button, IconButton } from './buttons.tsx';
import { Menu, type MenuItem } from './menus.tsx';
import { restoreFocusWithoutTooltip } from './overlays.tsx';
import { PreviewOverflow } from './shell.tsx';

export const viewIcons = {
  triage: ScanLine,
  exitTriage: X,
  done: Check,
  mute: BellOff,
  openInSource: ExternalLink,
  more: Ellipsis,
};

export function ViewChips({
  children,
  label = 'Conversation views',
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <nav aria-label={label} className="ac-ui-view-chips">
      {children}
    </nav>
  );
}

export function PreviewHeader({
  children,
  actions,
  overflow,
}: {
  children: ReactNode;
  actions: ReactNode;
  overflow?: {
    items: readonly MenuItem[];
    focusOwner: string;
    onFocusFallback?: (() => void) | undefined;
  };
}) {
  const narrow = useContext(PreviewOverflow);
  const more = useRef<HTMLButtonElement>(null);
  const inline = useRef<HTMLDivElement | null>(null);
  const removed = useRef<{ owner: string; element: Element } | null>(null);
  const owner = overflow?.focusOwner;
  const attachInline = useCallback(
    (node: HTMLDivElement | null) => {
      const active = inline.current?.ownerDocument.activeElement;
      if (
        !node &&
        owner !== undefined &&
        active &&
        inline.current?.contains(active)
      )
        removed.current = { owner, element: active };
      inline.current = node;
    },
    [owner],
  );
  useLayoutEffect(() => {
    const previous = removed.current;
    removed.current = null;
    if (
      !narrow ||
      !previous ||
      previous.owner !== owner ||
      previous.element.isConnected
    )
      return;
    const doc = previous.element.ownerDocument;
    if (doc.activeElement !== doc.body) return;
    if (more.current?.isConnected) restoreFocusWithoutTooltip(more.current);
    if (doc.activeElement === doc.body) overflow?.onFocusFallback?.();
  });
  return (
    <div className="ac-ui-preview-heading">
      <span>{children}</span>
      <div>
        {overflow
          ? !narrow && (
              <div className="ac-ui-preview-inline-actions" ref={attachInline}>
                {actions}
              </div>
            )
          : actions}
        {overflow && (
          <Menu
            label="More actions"
            items={overflow.items}
            trigger={
              <IconButton
                ref={more}
                icon={viewIcons.more}
                variant="ghost"
                label="More actions"
              />
            }
          />
        )}
      </div>
    </div>
  );
}

const messageTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function PreviewMessage({
  author,
  at,
  children,
}: {
  author: string | null;
  at: number;
  children: ReactNode;
}) {
  const date = new Date(at);
  return (
    <div className="ac-ui-preview-message">
      <div className="ac-ui-preview-message-byline">
        {author && <strong>{author}</strong>}
        {Number.isFinite(date.getTime()) && (
          <time dateTime={date.toISOString()}>{messageTime.format(date)}</time>
        )}
      </div>
      <div className="ac-ui-preview-message-body">{children}</div>
    </div>
  );
}

export function PreviewProperties({
  pins,
}: {
  pins: readonly { label: string; value: ReactNode }[];
}) {
  if (!pins.length) return null;
  return (
    <dl className="ac-ui-preview-properties">
      {pins.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const settingIcons = {
  properties: Eye,
  filter: ListFilter,
  sort: ArrowDownUp,
  group: Layers,
};
export function ViewSettingLink({
  kind,
  label,
  children,
  onClick,
}: {
  kind: keyof typeof settingIcons;
  label: string;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button variant="ghost" onClick={onClick}>
      <span className="ac-ui-setting-link">
        <Icon icon={settingIcons[kind]} />
        <span>{label}</span>
        <span>{children}</span>
        <Icon icon={ChevronRight} />
      </span>
    </Button>
  );
}
export function ViewSettingsPanel({
  children,
  busy = false,
}: {
  children: ReactNode;
  busy?: boolean;
}) {
  return (
    <fieldset
      className="ac-ui-view-settings"
      disabled={busy}
      aria-busy={busy || undefined}
    >
      {children}
    </fieldset>
  );
}

export function ViewSettingRow({
  label,
  children,
  onReorder,
}: {
  label: ReactNode;
  children: ReactNode;
  onReorder?: { start: () => void; drop: () => void };
}) {
  return (
    <div
      className="ac-ui-view-setting-row"
      draggable={!!onReorder}
      onDragStart={(event) => {
        if (!onReorder) return;
        event.dataTransfer.effectAllowed = 'move';
        // WebKit requires a typed payload even for an in-page drag.
        event.dataTransfer.setData('text/plain', 'property');
        onReorder.start();
      }}
      onDragOver={(event) => {
        if (onReorder) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onReorder) return;
        event.preventDefault();
        onReorder.drop();
      }}
    >
      <span>{label}</span>
      <div>{children}</div>
    </div>
  );
}

export function ActionFailure({
  action,
  retry,
}: {
  action: string;
  retry?: (() => void) | undefined;
}) {
  return (
    <div className="ac-ui-undo" role="status">
      <span>Could not {action}.</span>
      {retry && <Button onClick={retry}>Retry</Button>}
    </div>
  );
}

/** One result can occupy only the earliest visible affected slot. */
export function firstFeedbackSlot<T>(
  visibleOrder: readonly T[],
  affected: readonly T[],
) {
  const targets = new Set(affected);
  return visibleOrder.find((key) => targets.has(key));
}

/** A marker occupies a row-sized hole without becoming a listbox option. */
export function FeedbackSlot({ id }: { id: string }) {
  return <div id={id} className="ac-ui-feedback-slot" aria-hidden="true" />;
}
export function FeedbackSurface({
  children,
  feedback,
  visibleSlots,
}: {
  children: ReactNode;
  feedback: readonly {
    id: string;
    affectedSlots: readonly string[];
    content: ReactNode;
  }[];
  visibleSlots: readonly string[];
}) {
  return (
    <div className="ac-ui-feedback-surface">
      {children}
      {feedback.map(({ id, affectedSlots, content }) => {
        const slotId = firstFeedbackSlot(visibleSlots, affectedSlots);
        return slotId === undefined ? null : (
          <FeedbackOverlay key={id} slotId={slotId}>
            {content}
          </FeedbackOverlay>
        );
      })}
    </div>
  );
}
function FeedbackOverlay({
  slotId,
  children,
}: {
  slotId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const slot = document.getElementById(slotId);
    if (!element || !slot) return;
    const viewport = slot.closest('.ac-ui-row-list');
    const frame = element.parentElement;
    if (!viewport || !frame) return;
    let placement: Animation | undefined;
    function position() {
      if (!element || !slot || !frame || !viewport) return;
      const rect = slot.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      element.hidden = rect.bottom <= bounds.top || rect.top >= bounds.bottom;
      placement?.cancel();
      placement = element.animate?.(
        [
          {
            transform: `translateY(${rect.top - frame.getBoundingClientRect().top}px)`,
          },
        ],
        { duration: 0, fill: 'both' },
      );
    }
    position();
    viewport.addEventListener('scroll', position, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(frame);
    return () => {
      viewport.removeEventListener('scroll', position);
      observer?.disconnect();
      placement?.cancel();
    };
  });
  return (
    <div
      ref={ref}
      className="ac-ui-feedback-overlay"
      data-feedback-slot={slotId}
    >
      {children}
    </div>
  );
}
