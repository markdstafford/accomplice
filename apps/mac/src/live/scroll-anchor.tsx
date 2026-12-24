import { Component, type ReactNode } from 'react';

type Point = { id: string; item: string };
type Anchor = { order: Point[]; index: number; offset: number } | 'top';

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
    return {
      order: old.map(({ id, item }) => ({ id, item })),
      index,
      offset: old[index]!.node.getBoundingClientRect().top - edge,
    };
  }

  componentDidUpdate(_before: Props, _state: object, anchor: Anchor | null) {
    this.held = anchor ?? undefined;
    const port = this.props.port();
    if (!anchor || !port) return;
    const next = points(port, this.props.kind);
    if (!next.length) return;
    if (anchor === 'top') {
      port.scrollTop = 0;
    } else {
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
