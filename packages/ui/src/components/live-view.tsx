import {
  X,
  Eye,
  ListFilter,
  ArrowDownUp,
  Layers,
  ChevronDown,
  ChevronRight,
  BellOff,
  Check,
  Ellipsis,
  Pencil,
  ExternalLink,
  ScanLine,
  Undo2,
  Sparkle,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, KeyCap } from './keys.tsx';
import { Chip } from './display.tsx';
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
  undo: Undo2,
  more: Ellipsis,
  edit: Pencil,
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

/** Room for the disabled search icon, and for the "N more…" chip. */
const searchMinimum = 40;
const moreChip = 84;

/**
 * How many views stay as chips in the space they have. The current view keeps
 * its chip while any fit. No chips means the menu names the current view.
 */
export function fittingChips(
  widths: readonly number[],
  current: number,
  gap: number,
  room: number,
): ReadonlySet<number> {
  const all = widths.map((_, index) => index);
  const span = (shown: readonly number[]) =>
    shown.reduce((sum, index) => sum + widths[index]!, 0) +
    gap * Math.max(0, shown.length - 1);
  if (span(all) <= room) return new Set(all);
  const shown: number[] = [];
  for (const index of current < 0
    ? all
    : [current, ...all.filter((i) => i !== current)]) {
    if (span([...shown, index]) + gap + moreChip > room) break;
    shown.push(index);
  }
  return new Set(shown);
}

export type ViewSwitcherEntry = {
  id: string;
  name: string;
  unread?: number | undefined;
};

/**
 * Moves between views from the toolbar. Chips show where they fit; the rest,
 * or all of them with `chips` off, are in a menu that lists every view.
 */
export function ViewSwitcher({
  views,
  current,
  onSelect,
  chips = true,
  label = 'Conversation views',
}: {
  views: readonly ViewSwitcherEntry[];
  current: string | undefined;
  onSelect: (id: string) => void;
  chips?: boolean;
  label?: string;
}) {
  const nav = useRef<HTMLElement>(null);
  const picked = useRef<string | null>(null);
  const currentIndex = views.findIndex(({ id }) => id === current);
  const [shown, setShown] = useState<ReadonlySet<number>>(
    () => new Set(views.keys()),
  );
  const content = views
    .map(({ id, name, unread }) => `${id}:${name}:${unread ?? ''}`)
    .join('|');
  useLayoutEffect(() => {
    const node = nav.current;
    const bar = node?.closest('.ac-ui-shell-toolbar-content');
    if (!chips || !node || !bar || typeof ResizeObserver === 'undefined')
      return;
    const title = node.closest('.ac-ui-shell-title') ?? node;
    const actions = bar.querySelector('.ac-ui-shell-actions');
    const search = bar.querySelector('.ac-ui-shell-search');
    const slots = [...node.querySelectorAll('[data-view-chip]')];
    function measure() {
      const width = bar!.getBoundingClientRect().width;
      if (width <= 0) return;
      const inset = getComputedStyle(title);
      const room =
        width -
        parseFloat(inset.paddingInlineStart) -
        parseFloat(inset.paddingInlineEnd) -
        (actions?.getBoundingClientRect().width ?? 0) -
        (search?.getClientRects().length ? searchMinimum : 0);
      const next = fittingChips(
        slots.map((slot) => slot.getBoundingClientRect().width),
        currentIndex,
        parseFloat(getComputedStyle(node!).columnGap) || 0,
        room,
      );
      setShown((last) =>
        last.size === next.size && [...next].every((index) => last.has(index))
          ? last
          : next,
      );
    }
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [bar, actions, ...slots])
      if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [chips, content, currentIndex]);
  useLayoutEffect(() => {
    // A focused chip that no longer fits hands focus to the menu that lists it.
    const node = nav.current;
    const menu = node?.querySelector<HTMLElement>(':scope > button');
    if (menu && node?.querySelector('[data-overflow] :focus'))
      restoreFocusWithoutTooltip(menu);
  }, [shown]);
  const count = chips ? views.filter((_, index) => shown.has(index)).length : 0;
  const name = views[currentIndex]?.name ?? 'Views';
  return (
    <nav ref={nav} aria-label={label} className="ac-ui-view-chips">
      {chips &&
        views.map(({ id, name, unread }, index) => (
          // A chip that does not fit keeps its measured size, out of sight and
          // out of reach, so widening can bring it back without a redraw.
          <span
            key={id}
            data-view-chip
            data-overflow={!shown.has(index) || undefined}
          >
            <Chip active={id === current} onActivate={() => onSelect(id)}>
              {name}
              {!!unread && <KeyCap>{String(unread)}</KeyCap>}
            </Chip>
          </span>
        ))}
      {count < views.length && (
        <Menu
          label="All views"
          selectionMark="current"
          trigger={
            <Button
              variant="ghost"
              {...(!count && { 'aria-label': `${name}, switch view` })}
            >
              {count ? (
                `${views.length - count} more…`
              ) : (
                <>
                  <span>{name}</span>
                  <Icon icon={ChevronDown} />
                </>
              )}
            </Button>
          }
          options={views.map(({ id, name }) => ({ value: id, label: name }))}
          value={current ?? ''}
          onValueChange={(id) => {
            picked.current = id;
          }}
          onCloseAutoFocus={(event) => {
            const id = picked.current;
            picked.current = null;
            if (!id) return;
            event.preventDefault();
            onSelect(id);
          }}
        />
      )}
    </nav>
  );
}

export function PreviewHeader({
  children,
  title,
  headingAs: Heading = 'h2',
  actions,
  overflow,
}: {
  children?: ReactNode;
  title?: string;
  headingAs?: 'h2' | 'h4';
  actions: ReactNode;
  overflow?:
    | {
        items: readonly MenuItem[];
        focusOwner: string;
        onFocusFallback?: (() => void) | undefined;
      }
    | undefined;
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
      {title === undefined ? (
        <span>{children}</span>
      ) : (
        <Heading dir="auto" data-header-row="title">
          {title}
        </Heading>
      )}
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

export type ConversationFact = {
  key: string;
  value: string;
  label?: string;
  generated?: boolean;
  pending?: boolean;
  stale?: boolean;
  ask?: boolean;
};

function Fact({
  fact,
  compact = false,
}: {
  fact: ConversationFact;
  compact?: boolean;
}) {
  return (
    <div
      className="ac-ui-conversation-fact"
      data-ask={fact.ask || undefined}
      data-pending={fact.pending || undefined}
      data-compact-fact={compact || undefined}
      aria-hidden={compact || undefined}
      {...(!compact && { 'data-header-row': fact.key })}
    >
      {fact.generated && (
        <>
          <Sparkle className="ac-ui-conversation-spark" aria-hidden="true" />
          <span className="ac-ui-conversation-generated-label">
            Generated:{' '}
          </span>
        </>
      )}
      <span className="ac-ui-conversation-fact-wording">
        {fact.label && (
          <span className="ac-ui-conversation-fact-label">{fact.label}: </span>
        )}
        <bdi>{fact.value}</bdi>
      </span>
      {fact.stale && (
        <>
          {' '}
          <span className="ac-ui-conversation-stale">May be out of date</span>
        </>
      )}
    </div>
  );
}

type HeaderMeasure =
  | '--ac-conversation-title-height'
  | '--ac-conversation-dock-height'
  | '--ac-conversation-focus-inset';
function headerGeometry(
  node: HTMLElement,
  name: HeaderMeasure,
  measured?: number,
) {
  if (measured === undefined) {
    // eslint-disable-next-line accomplice-style/no-one-off -- Clear the measured focus inset when the dock leaves.
    node.style.removeProperty(name);
  } else {
    // eslint-disable-next-line accomplice-style/no-one-off -- A measured scrollport dimension feeds library-owned layout, not a style choice.
    node.style.setProperty(name, measured + 'px');
  }
}

/** The inner scrollport, excluding the actual area covered by the dock. */
export function conversationViewport(port: HTMLElement) {
  const innerTop = port.getBoundingClientRect().top + port.clientTop;
  const dock = port.querySelector<HTMLElement>(
    '[data-conversation-dock][data-compact="true"]',
  );
  return {
    innerTop,
    top: Math.max(innerTop, dock?.getBoundingClientRect().bottom ?? innerTop),
    bottom: innerTop + port.clientHeight,
  };
}

/** Measure the single title/actions row in its expanded and docked layouts. */
export function syncConversationHeader(port: HTMLElement, remeasure = false) {
  const dock = port.querySelector<HTMLElement>('[data-conversation-dock]');
  if (!dock) return;
  const opening = dock.parentElement!;
  const compact = dock.dataset.compact === 'true';
  const y = port.scrollTop;
  if (!compact || remeasure) {
    dock.removeAttribute('data-compact');
    const full = dock.getBoundingClientRect().height;
    headerGeometry(opening, '--ac-conversation-title-height', full);
  }
  const full =
    parseFloat(
      opening.style.getPropertyValue('--ac-conversation-title-height'),
    ) || 0;
  const edge = port.getBoundingClientRect().top + port.clientTop;
  // While docked, the spacer marks where the full title would end in flow.
  const fullTitle = compact && !remeasure ? dock.nextElementSibling! : dock;
  const fullBottom =
    fullTitle.getBoundingClientRect().bottom + port.scrollTop - y;
  const shouldDock = y > 0 && full > 0 && fullBottom <= edge;
  if (shouldDock) {
    if (!compact || remeasure) {
      dock.dataset.compact = 'true';
      const height = dock.getBoundingClientRect().height;
      headerGeometry(opening, '--ac-conversation-dock-height', height);
    }
  } else if (compact) {
    dock.removeAttribute('data-compact');
    headerGeometry(port, '--ac-conversation-focus-inset');
  }
  if (port.scrollTop !== y) port.scrollTop = y;
  if (shouldDock) {
    const { top, innerTop } = conversationViewport(port);
    const inset = top - innerTop;
    if (
      port.style.getPropertyValue('--ac-conversation-focus-inset') !==
      inset + 'px'
    )
      headerGeometry(port, '--ac-conversation-focus-inset', inset);
  }
}

export function ConversationHeader({
  title,
  headingAs,
  above,
  details,
  actions,
  overflow,
  expanded,
  onExpandedChange,
  children,
}: {
  title: string;
  headingAs?: 'h2' | 'h4';
  above: readonly ConversationFact[];
  details: readonly ConversationFact[];
  actions: ReactNode;
  overflow?: Parameters<typeof PreviewHeader>[0]['overflow'];
  expanded: boolean;
  onExpandedChange: (value: boolean) => void;
  children?: ReactNode;
}) {
  const opening = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  useLayoutEffect(() => {
    const region = opening.current;
    const port = region?.closest<HTMLElement>('[data-preview-scrollport]');
    if (!region || !port) return;
    const scroll = () => syncConversationHeader(port);
    const resize = () => syncConversationHeader(port, true);
    resize();
    port.addEventListener('scroll', scroll, { passive: true });
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(resize)
        : undefined;
    observer?.observe(port);
    return () => {
      observer?.disconnect();
      port.removeEventListener('scroll', scroll);
      headerGeometry(port, '--ac-conversation-focus-inset');
    };
  }, []);
  useLayoutEffect(() => {
    const port = opening.current?.closest<HTMLElement>(
      '[data-preview-scrollport]',
    );
    if (port) syncConversationHeader(port, true);
  }, [title, above, actions]);
  const [lead, ...facts] = above;
  const ask = above.find((fact) => fact.ask && !fact.pending);
  return (
    <div className="ac-ui-conversation-opening" ref={opening}>
      <div className="ac-ui-conversation-dock" data-conversation-dock="">
        <PreviewHeader
          title={title}
          {...(headingAs && { headingAs })}
          actions={actions}
          overflow={overflow}
        />
        {ask && <Fact fact={ask} compact />}
      </div>
      <div className="ac-ui-conversation-title-space" aria-hidden="true" />
      {lead && (
        <div className="ac-ui-conversation-lead">
          <Fact fact={lead} />
        </div>
      )}
      {facts.length > 0 && (
        <div className="ac-ui-conversation-facts">
          {facts.map((fact) => (
            <Fact key={fact.key} fact={fact} />
          ))}
        </div>
      )}
      {details.length > 0 && (
        <div className="ac-ui-conversation-details">
          <Button
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={detailsId}
            data-header-row="details"
            onClick={({ currentTarget }) => {
              currentTarget.focus({ preventScroll: true });
              onExpandedChange(!expanded);
            }}
          >
            <Icon icon={expanded ? ChevronDown : ChevronRight} />
            Details
          </Button>
          <div id={detailsId} hidden={!expanded} data-conversation-details="">
            {expanded &&
              details.map((fact) => <Fact key={fact.key} fact={fact} />)}
          </div>
        </div>
      )}
      {children}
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
          <dd dir="auto">{value}</dd>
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
  lockWhileBusy = true,
  page,
}: {
  children: ReactNode;
  busy?: boolean;
  /** Set false when the caller blocks edits without disabling its focus owner. */
  lockWhileBusy?: boolean;
  /** Names the open panel. Changing it starts the new panel at its top. */
  page?: string;
}) {
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const shown = useRef(page);
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    // Either the panel or, inside a list pane, the popover scrolls.
    for (const node of [
      fieldset.current,
      fieldset.current?.closest('.ac-ui-popover'),
    ])
      if (node) node.scrollTop = 0;
    // The control that opened this panel left with the last one.
    const panel = fieldset.current;
    if (panel && panel.ownerDocument.activeElement === panel.ownerDocument.body)
      panel.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }, [page]);
  return (
    <fieldset
      ref={fieldset}
      className="ac-ui-view-settings"
      disabled={busy && lockWhileBusy}
      aria-busy={busy || undefined}
    >
      {children}
    </fieldset>
  );
}

export function ViewSettingRow({
  label,
  children,
  divider,
  onReorder,
}: {
  label: ReactNode;
  children: ReactNode;
  divider?: boolean;
  onReorder?: { start: () => void; drop: () => void } | undefined;
}) {
  return (
    <div
      className="ac-ui-view-setting-row"
      data-divider={divider || undefined}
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
