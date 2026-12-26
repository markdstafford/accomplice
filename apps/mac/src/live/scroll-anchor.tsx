import { Component, type ReactNode } from 'react';
import { restoreFocusWithoutTooltip } from '@accomplice/ui';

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
    }
  | 'top';

type Props = {
  children?: ReactNode;
  scope: string | undefined;
  port: () => HTMLElement | null;
  kind: 'list' | 'preview';
};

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

/**
 * Snapshot actual geometry before React changes either scrollport. Keep only
 * opaque identities while content is held; never keep old DOM or select a row
 * in order to restore a position.
 */
export class ScrollAnchor extends Component<Props, object, Anchor | null> {
  held: Anchor | undefined;

  getSnapshotBeforeUpdate(before: Props): Anchor | null {
    if (before.scope !== this.props.scope || !before.scope) {
      this.held = undefined;
      return null;
    }
    const port = before.port();
    const old = port && points(port, before.kind);
    if (!old?.length || !port) return this.held ?? null;
    if (!port.scrollTop && before.kind === 'list') return 'top';
    const edge = port.getBoundingClientRect().top;
    // Rows and messages are in document order, including multi-valued rows.
    const index = old.findIndex(
      ({ node }) => node.getBoundingClientRect().bottom > edge,
    );
    if (index < 0) return this.held ?? null;
    const selection = before.kind === 'preview' ? selectionAt(port) : undefined;
    const focus = before.kind === 'preview' ? focusAt(port) : undefined;
    return {
      ...(selection && { selection }),
      ...(focus && { focus }),
      order: old.map(({ id, item }) => ({ id, item })),
      index,
      offset: old[index]!.node.getBoundingClientRect().top - edge,
    };
  }

  componentDidUpdate(_before: Props, _state: object, anchor: Anchor | null) {
    this.held =
      anchor === 'top' || !anchor
        ? (anchor ?? undefined)
        : { order: anchor.order, index: anchor.index, offset: anchor.offset };
    const port = this.props.port();
    if (!anchor || !port) return;
    const next = points(port, this.props.kind);
    if (!next.length) return;
    if (anchor === 'top') {
      port.scrollTop = 0;
    } else {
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
      if (target)
        port.scrollTop +=
          target.getBoundingClientRect().top -
          port.getBoundingClientRect().top -
          anchor.offset;
    }
    this.held = undefined;
  }

  render() {
    return this.props.children;
  }
}
