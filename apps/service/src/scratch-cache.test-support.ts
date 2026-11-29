import type {
  ItemRef,
  StreamEvent,
  ViewRow,
  ViewSnapshot,
} from '@accomplice/contract';

// An independent consumer model: rank/ID determines order, not event arrival.
export class ScratchCache {
  readonly #rows = new Map<string, ViewRow>();
  #count = 0;
  #installed = false;
  readonly #key = (ref: ItemRef) => `${ref.kind}:${ref.id}`;

  install(snapshot: ViewSnapshot): void {
    this.invalidate();
    this.#installed = true;
    this.#count = snapshot.count;
    for (const row of snapshot.items)
      this.#rows.set(this.#key(row.itemRef), structuredClone(row));
  }

  invalidate(): void {
    this.#installed = false;
    this.#rows.clear();
    this.#count = 0;
  }

  apply(event: StreamEvent): void {
    switch (event.type) {
      case 'withdrawn':
        for (const ref of event.itemRefs) this.#rows.delete(this.#key(ref));
        break;
      case 'entered':
        this.#rows.set(this.#key(event.itemRef), structuredClone(event.row));
        break;
      case 'left':
        this.#rows.delete(this.#key(event.itemRef));
        break;
      case 'moved':
      case 'property': {
        const row = this.#rows.get(this.#key(event.itemRef));
        if (!row) throw new Error('Item update without a cached row');
        Object.assign(row.fields, event.fields);
        break;
      }
      case 'count':
        this.#count = event.count;
        break;
    }
  }

  get view(): Pick<ViewSnapshot, 'items' | 'count'> | undefined {
    if (!this.#installed) return undefined;
    const rank = (row: ViewRow) => {
      if (typeof row.fields.rank !== 'number')
        throw new Error('Scratch rank is missing');
      return row.fields.rank;
    };
    return {
      count: this.#count,
      items: [...this.#rows.values()].sort(
        (a, b) =>
          rank(a) - rank(b) ||
          (a.itemRef.id < b.itemRef.id
            ? -1
            : a.itemRef.id > b.itemRef.id
              ? 1
              : 0),
      ),
    };
  }
}
