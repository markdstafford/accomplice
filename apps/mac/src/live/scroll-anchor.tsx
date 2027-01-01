import { Component, type ReactNode } from 'react';
import type { ViewMarker } from '@accomplice/contract';
import { viewCheckpointIncludes } from '@accomplice/sdk';
import {
  restoreFocusWithoutTooltip,
  syncConversationHeader,
} from '@accomplice/ui';

type Point = { id: string; item: string };
type TextPoint = { id: string; offset: number; wording: string };
type PreviewSelection = { anchor: TextPoint; focus: TextPoint };
type LinkFocus = {
  node: HTMLElement;
  message: string;
  href: string;
  ordinal: number;
};
type Anchor =
  | {
      order: Point[];
      index: number;
      offset: number;
      selection?: PreviewSelection;
      focus?: LinkFocus;
      header?: boolean;
    }
  | 'top'
  | { toggle: number; top: boolean; expand: boolean };

type Props = {
  children?: ReactNode;
  scope: string | undefined;
  port: () => HTMLElement | null;
  kind: 'list' | 'preview';
  detailsOpen?: boolean;
  marker?: ViewMarker;
  previewMemory?: PreviewAnchorMemory;
};

export type PreviewAnchorMemory = {
  current:
    | {
        scope: string;
        marker: ViewMarker;
        anchor: Anchor | null;
        detailsOpen: boolean;
      }
    | undefined;
};

export function recoverPreviewAnchor(
  memory: PreviewAnchorMemory,
  scope: string,
  marker: ViewMarker,
) {
  const saved = memory.current;
  return saved?.scope === scope && viewCheckpointIncludes(marker, saved.marker)
    ? saved
    : undefined;
}

const points = (port: HTMLElement, kind: Props['kind']) =>
  [
    ...port.querySelectorAll<HTMLElement>(
      kind === 'list' ? '[data-row-key][data-item-key]' : '[id^="message-"]',
    ),
  ].map((node) => ({
    node,
    id: node.dataset.rowKey ?? node.id,
    item: node.dataset.itemKey ?? node.id,
  }));

function messageBody(port: HTMLElement, id: string) {
  return [...port.querySelectorAll('[data-message-selection]')].find(
    (node) => node.getAttribute('data-message-selection') === id,
  );
}

function focusAt(port: HTMLElement): LinkFocus | undefined {
  const node = port.ownerDocument.activeElement;
  if (
    !(node instanceof HTMLElement) ||
    !node.matches('a[href]') ||
    !port.contains(node)
  )
    return;
  const body = node.closest('[data-message-selection]');
  const message = body?.getAttribute('data-message-selection');
  const href = node.getAttribute('href');
  if (!body || !message || !href) return;
  const ordinal = [...body.querySelectorAll('a[href]')]
    .filter((link) => link.getAttribute('href') === href)
    .indexOf(node);
  return { node, message, href, ordinal };
}

function restoreLink(port: HTMLElement, saved: LinkFocus) {
  const document = port.ownerDocument;
  if (saved.node.isConnected || document.activeElement !== document.body)
    return;
  const body = messageBody(port, saved.message);
  const link =
    body &&
    [...body.querySelectorAll<HTMLElement>('a[href]')].filter(
      (node) => node.getAttribute('href') === saved.href,
    )[saved.ordinal];
  if (link) restoreFocusWithoutTooltip(link);
}

function selectionAt(port: HTMLElement): PreviewSelection | undefined {
  const selection = port.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed) return;
  function endpoint(node: Node | null, offset: number): TextPoint | undefined {
    const element = node instanceof Element ? node : node?.parentElement;
    const body = element?.closest('[data-message-selection]');
    if (!node || !body || !port.contains(body)) return;
    const range = port.ownerDocument.createRange();
    range.selectNodeContents(body);
    range.setEnd(node, offset);
    const id = body.getAttribute('data-message-selection');
    if (id)
      return {
        id,
        offset: range.toString().length,
        wording: body.textContent ?? '',
      };
  }
  const anchor = endpoint(selection.anchorNode, selection.anchorOffset);
  const focus = endpoint(selection.focusNode, selection.focusOffset);
  if (anchor && focus) return { anchor, focus };
}

function restoreSelection(port: HTMLElement, saved: PreviewSelection) {
  const selection = port.ownerDocument.getSelection();
  // Leave a selection React/DOM preserved alone.
  if (!selection || !selection.isCollapsed) return;
  function locate(point: TextPoint) {
    const body = messageBody(port, point.id);
    if (!body || body.textContent !== point.wording) return;
    const walker = port.ownerDocument.createTreeWalker(
      body,
      NodeFilter.SHOW_TEXT,
    );
    let offset = point.offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (offset <= length) return { node, offset };
      offset -= length;
    }
  }
  const anchor = locate(saved.anchor),
    focus = locate(saved.focus);
  if (anchor && focus)
    selection.setBaseAndExtent(
      anchor.node,
      anchor.offset,
      focus.node,
      focus.offset,
    );
}

function viewport(port: HTMLElement) {
  const top = port.getBoundingClientRect().top + port.clientTop;
  const compact = port.querySelector<HTMLElement>(
    '[data-conversation-dock][data-compact]',
  );
  return {
    top: top + (compact?.getBoundingClientRect().height ?? 0),
    bottom: top + port.clientHeight,
  };
}

const details = (port: HTMLElement) =>
  port.querySelector<HTMLElement>('[data-header-row="details"]');
const headerPoints = (port: HTMLElement) =>
  [...port.querySelectorAll<HTMLElement>('[data-header-row]')]
    .filter(
      (node) =>
        !node.closest('[hidden], [data-conversation-dock][data-compact]'),
    )
    .map((node) => ({
      node,
      id: node.dataset.headerRow!,
      item: node.dataset.headerRow!,
    }));

function capturePreview(
  port: HTMLElement,
  interactive = false,
  neighbors = interactive,
): Anchor | null {
  if (!port.scrollTop) return 'top';
  const edge = viewport(port);
  const firstVisible = ({ node }: { node: HTMLElement }) => {
    const rect = node.getBoundingClientRect();
    return rect.bottom > edge.top && rect.top < edge.bottom;
  };
  const messages = port.querySelectorAll<HTMLElement>('[id^="message-"]');
  let lo = 0;
  let hi = messages.length;
  // Timeline boxes are ordered and disjoint. Scrolling should not measure
  // every message before a deep reading position.
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (messages[mid]!.getBoundingClientRect().bottom > edge.top) hi = mid;
    else lo = mid + 1;
  }
  const message = messages[lo];
  const header = !message || !firstVisible({ node: message });
  const order = header
    ? headerPoints(port)
    : (neighbors ? [...messages] : [message]).map((node) => ({
        id: node.id,
        item: node.id,
        node,
      }));
  const index = header ? order.findIndex(firstVisible) : neighbors ? lo : 0;
  if (index < 0) return null;
  const selection = interactive ? selectionAt(port) : undefined;
  const focus = interactive ? focusAt(port) : undefined;
  return {
    order: order.map(({ id, item }) => ({ id, item })),
    index,
    offset: order[index]!.node.getBoundingClientRect().top - edge.top,
    ...(header && { header }),
    ...(selection && { selection }),
    ...(focus && { focus }),
  };
}

function revealDetails(port: HTMLElement, button: HTMLElement) {
  const first = port.querySelector(
    '[data-conversation-details] .ac-ui-conversation-fact-wording',
  );
  if (!first) return;
  const range = port.ownerDocument.createRange();
  range.selectNodeContents(first);
  const firstLine = range.getClientRects()[0] ?? first.getBoundingClientRect();
  const edge = viewport(port);
  const toggle = button.getBoundingClientRect();
  if (
    firstLine.bottom > edge.bottom &&
    firstLine.bottom - toggle.top <= edge.bottom - edge.top
  )
    port.scrollTop += firstLine.bottom - edge.bottom;
  else if (toggle.top < edge.top) port.scrollTop += toggle.top - edge.top;
  else if (toggle.bottom > edge.bottom)
    port.scrollTop += Math.min(
      toggle.top - edge.top,
      toggle.bottom - edge.bottom,
    );
}

/**
 * Snapshot actual geometry before React changes either scrollport. Keep only
 * opaque identities while content is held; never keep old DOM or select a row
 * in order to restore a position.
 */
export class ScrollAnchor extends Component<Props, object, Anchor | null> {
  held: Anchor | undefined;
  private observed: HTMLElement | undefined;
  private resize: ResizeObserver | undefined;
  private last: Anchor | null = null;
  private measured: { y: number; height: number; extent: number } | undefined;

  private remember = () => {
    const port = this.observed;
    if (!port) return;
    syncConversationHeader(port);
    this.last = capturePreview(port);
    this.measured = {
      y: port.scrollTop,
      height: port.clientHeight,
      extent: port.scrollHeight,
    };
  };

  private focus = (event: FocusEvent) => {
    const port = this.observed;
    const target = event.target;
    if (
      !port ||
      !(target instanceof HTMLElement) ||
      target.closest('[data-conversation-dock]') ||
      !target.closest('[id^="message-"], [data-header-row="details"]')
    )
      return;
    syncConversationHeader(port);
    const top = target.getBoundingClientRect().top;
    const edge = viewport(port).top;
    if (top < edge) port.scrollTop += top - edge;
    this.remember();
  };

  private observe() {
    const port = this.props.kind === 'preview' ? this.props.port() : null;
    if (!port || this.observed === port) return;
    this.detach();
    this.observed = port;
    port.addEventListener('scroll', this.remember, { passive: true });
    port.addEventListener('focusin', this.focus);
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => {
        if (this.observed !== port) return;
        const before = this.measured;
        // A real scroll should not be undone by a queued resize notification.
        // A resized scroll bound, on the other hand, may already have clamped.
        if (
          before &&
          (before.y === port.scrollTop ||
            ((before.height !== port.clientHeight ||
              before.extent !== port.scrollHeight) &&
              port.scrollTop ===
                Math.max(0, port.scrollHeight - port.clientHeight)))
        ) {
          this.restore(port, this.last);
        }
        this.remember();
      });
      this.resize.observe(port);
      const opening = port.querySelector('.ac-ui-conversation-opening');
      if (opening) this.resize.observe(opening);
    }
    this.remember();
  }

  componentDidMount() {
    if (this.props.kind !== 'preview') return;
    const port = this.props.port();
    const { previewMemory, scope, marker } = this.props;
    const prior =
      previewMemory && scope && marker
        ? recoverPreviewAnchor(previewMemory, scope, marker)
        : undefined;
    if (previewMemory) previewMemory.current = undefined;
    if (port) {
      port.scrollTop = 0;
      if (prior) this.restore(port, prior.anchor);
    }
    this.observe();
  }

  componentWillUnmount() {
    const { previewMemory, scope, marker, detailsOpen } = this.props;
    if (previewMemory && scope && marker) {
      const port = this.observed;
      // Retain only geometry and opaque keys across an ordinary read hold.
      // Hard access barriers change the scope, including on a later admission.
      previewMemory.current = {
        scope,
        marker,
        detailsOpen: !!detailsOpen,
        anchor:
          port && (port.clientHeight || port.scrollTop)
            ? (capturePreview(port, false, true) ?? this.last)
            : this.last,
      };
    }
    this.detach();
  }

  private detach() {
    this.observed?.removeEventListener('scroll', this.remember);
    this.observed?.removeEventListener('focusin', this.focus);
    this.resize?.disconnect();
    this.observed = undefined;
    this.last = null;
    this.measured = undefined;
  }

  getSnapshotBeforeUpdate(before: Props): Anchor | null {
    if (before.scope !== this.props.scope || !before.scope) {
      this.held = undefined;
      return null;
    }
    const port = before.port();
    if (port && before.kind === 'preview') {
      const toggle = details(port);
      if (toggle && before.detailsOpen !== this.props.detailsOpen)
        return {
          toggle: toggle.getBoundingClientRect().top - viewport(port).top,
          top: port.scrollTop === 0,
          expand: this.props.detailsOpen === true,
        };
      return capturePreview(port, true);
    }
    const old = port && points(port, before.kind);
    if (!old?.length || !port) return this.held ?? null;
    if (!port.scrollTop && before.kind === 'list') return 'top';
    const edge = port.getBoundingClientRect().top;
    // Rows and messages are in document order, including multi-valued rows.
    const index = old.findIndex(
      ({ node }) => node.getBoundingClientRect().bottom > edge,
    );
    if (index < 0) return this.held ?? null;
    return {
      order: old.map(({ id, item }) => ({ id, item })),
      index,
      offset: old[index]!.node.getBoundingClientRect().top - edge,
    };
  }

  componentDidUpdate(_before: Props, _state: object, anchor: Anchor | null) {
    const port = this.props.port();
    if (this.props.kind === 'preview') {
      if (!port) return;
      this.observe();
      this.restore(port, anchor);
      this.remember();
      return;
    }
    this.held = anchor ?? undefined;
    if (port && points(port, 'list').length && this.restore(port, anchor))
      this.held = undefined;
  }

  private restore(port: HTMLElement, anchor: Anchor | null) {
    if (!anchor) return false;
    const preview = this.props.kind === 'preview';
    if (preview) syncConversationHeader(port, true);
    if (anchor === 'top') {
      port.scrollTop = 0;
    } else if ('toggle' in anchor) {
      const button = details(port);
      if (!button) return false;
      if (anchor.top) port.scrollTop = 0;
      else
        port.scrollTop +=
          button.getBoundingClientRect().top -
          viewport(port).top -
          anchor.toggle;
      syncConversationHeader(port);
      if (anchor.expand) {
        revealDetails(port, button);
        const edge = viewport(port).top;
        syncConversationHeader(port);
        if (edge !== viewport(port).top) revealDetails(port, button);
      }
    } else {
      const next = anchor.header
        ? headerPoints(port)
        : points(port, this.props.kind);
      if (!next.length) return false;
      if (anchor.selection) restoreSelection(port, anchor.selection);
      if (anchor.focus) restoreLink(port, anchor.focus);
      const byId = new Map(next.map(({ node, id }) => [id, node]));
      const first = anchor.order[anchor.index]!;
      let target =
        byId.get(first.id) ??
        next.find(({ item }) => item === first.item)?.node;
      for (
        let distance = 1;
        !target && distance < anchor.order.length;
        distance++
      ) {
        const after = anchor.order[anchor.index + distance];
        const before = anchor.order[anchor.index - distance];
        target =
          (after && byId.get(after.id)) ?? (before && byId.get(before.id));
      }
      if (target) {
        const restoreOffset = () => {
          port.scrollTop +=
            target.getBoundingClientRect().top -
            (preview ? viewport(port).top : port.getBoundingClientRect().top) -
            anchor.offset;
        };
        const inset = preview ? viewport(port).top : undefined;
        restoreOffset();
        if (preview) {
          syncConversationHeader(port);
          if (inset !== viewport(port).top) restoreOffset();
        }
      }
    }
    return true;
  }

  render() {
    return this.props.children;
  }
}
