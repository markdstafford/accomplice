import type {
  ItemRef,
  StreamEvent,
  ViewRow,
  ViewGroup,
  ViewDirectory,
} from '@accomplice/contract';
import type { ChangeRow, ReadDatabase } from '@accomplice/store';

type OrdinaryEvent = Extract<
  StreamEvent,
  {
    type:
      | 'entered'
      | 'left'
      | 'moved'
      | 'property'
      | 'count'
      | 'view-entered'
      | 'view-left'
      | 'view-moved'
      | 'view-row'
      | 'view-directory'
      | 'view-groups'
      | 'preview-invalidated'
      | 'view-transition';
  }
>;
export type CheckBudget = () => void;

/** One response, built from indexed pages of an unchanged committed head. */
export interface PagedSnapshot {
  /** Render at most one page. False means more pages remain. */
  readPage(db: ReadDatabase, check: CheckBudget): boolean;
  readonly items: readonly string[];
  readonly directory: ViewDirectory;
}

export interface ViewProjection {
  snapshot(): readonly ViewRow[];
  groups?(): readonly ViewGroup[] | undefined;
}

export interface VisibilityProjection {
  isVisible(id: string): boolean;
  denied(): Iterable<ItemRef>;
  /** Only return refs which could have been published. Undefined is unsafe. */
  withdrawal(row: ChangeRow): ItemRef | undefined;
  structure?(
    row: ChangeRow,
  ): { refs: readonly ItemRef[]; retired: readonly ItemRef[] } | undefined;
  project(row: ChangeRow, views: ReadonlySet<string>): readonly OrdinaryEvent[];
}

export interface LiveProvider {
  kind: string;
  ready?(db: ReadDatabase): boolean;
  directory?(db: ReadDatabase, check: CheckBudget): ViewDirectory;
  pagedSnapshot?(db: ReadDatabase, viewId: string): PagedSnapshot | undefined;
  views: readonly string[];
  read(
    db: ReadDatabase,
    check: CheckBudget,
  ): {
    visibility: VisibilityProjection;
    view(viewId: string): ViewProjection;
    directory?(): ViewDirectory;
  };
}

export class UnsafeProjection extends Error {}

export class LiveProviders {
  readonly #views = new Map<string, LiveProvider>();
  readonly #kinds = new Map<string, LiveProvider>();

  constructor(providers: readonly LiveProvider[] = []) {
    for (const provider of providers) {
      if (this.#kinds.has(provider.kind))
        throw new Error('Duplicate live kind');
      this.#kinds.set(provider.kind, provider);
      for (const view of provider.views) {
        if (this.#views.has(view)) throw new Error('Duplicate live view');
        this.#views.set(view, provider);
      }
    }
  }

  has(view: string) {
    return this.#views.has(view);
  }

  hasDirectory(viewId: string) {
    return !!this.#views.get(viewId)?.directory;
  }
  supportsPagedSnapshot(viewId: string) {
    return !!this.#views.get(viewId)?.pagedSnapshot;
  }
  pagedSnapshot(db: ReadDatabase, viewId: string) {
    return this.#views.get(viewId)?.pagedSnapshot?.(db, viewId);
  }
  directory(db: ReadDatabase, check: CheckBudget) {
    return this.#kinds.get('conversation')?.directory?.(db, check);
  }
  isReady(db: ReadDatabase, views: ReadonlySet<string>) {
    return [...views].every(
      (view) => this.#views.get(view)?.ready?.(db) ?? true,
    );
  }
  read(db: ReadDatabase, check: CheckBudget) {
    const cache = new Map<LiveProvider, ReturnType<LiveProvider['read']>>();
    const read = (provider: LiveProvider) => {
      let scope = cache.get(provider);
      if (!scope) {
        scope = provider.read(db, check);
        cache.set(provider, scope);
      }
      return scope;
    };
    const visible = (ref: ItemRef) => {
      const provider = this.#kinds.get(ref.kind);
      return (
        provider !== undefined && read(provider).visibility.isVisible(ref.id)
      );
    };
    const kinds = this.#kinds;
    return {
      visible,
      directory: (view: string) => {
        const provider = this.#views.get(view);
        return (
          provider &&
          (read(provider).directory?.() ?? provider.directory?.(db, check))
        );
      },
      snapshot: (view: string) =>
        read(this.#views.get(view)!).view(view).snapshot(),
      groups: (view: string) =>
        read(this.#views.get(view)!).view(view).groups?.(),
      *denied() {
        for (const [kind, provider] of kinds) {
          for (const ref of read(provider).visibility.denied()) {
            check();
            if (ref.kind !== kind || visible(ref)) throw new UnsafeProjection();
            yield ref;
          }
        }
      },
      withdrawal: (row: ChangeRow) => {
        const provider = this.#kinds.get(row.subjectKind);
        const ref = provider && read(provider).visibility.withdrawal(row);
        if (!ref || ref.kind !== row.subjectKind || ref.id !== row.subjectId)
          throw new UnsafeProjection();
        return ref;
      },
      structure: (row: ChangeRow) => {
        const provider = kinds.get(row.subjectKind);
        return provider && read(provider).visibility.structure?.(row);
      },
      project: (row: ChangeRow, views: ReadonlySet<string>) => {
        const provider = this.#kinds.get(row.subjectKind);
        if (!provider) {
          if (
            row.viewHints === null ||
            row.viewHints.some((view) => views.has(view))
          )
            throw new UnsafeProjection();
          return [];
        }
        return read(provider).visibility.project(row, views);
      },
    };
  }
}
