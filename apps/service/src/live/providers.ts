import type {
  ItemRef,
  PreviewEmojiInput,
  StreamEvent,
  ViewRow,
  ViewGroup,
  ViewDirectory,
} from '@accomplice/contract';
import type { ChangeRow, ReadDatabase } from '@accomplice/store';
import type { ViewHandoff, ViewLag } from '@accomplice/views';
import type { RestBody } from './rest-body.js';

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

export interface PreviewReadSample {
  membershipPages: number;
  slotReads: number;
  bodyReads: number;
  referenceBatches: number;
  referenceSql: number;
  containingPlaceSql: number;
  entries: number;
  placeholders: number;
}

export interface RestViewRead {
  steps: Generator<void>;
  expired(): boolean;
  status?(): 200 | 404;
  readonly preview?: PreviewReadSample;
  finalize?(db: ReadDatabase, data: Buffer): readonly Buffer[];
}

export type PrepareViewRead = (
  db: () => ReadDatabase,
  body: RestBody,
  viewId: string | undefined,
  marker: string,
  catchingUp: boolean,
  previewId?: string,
  optionalExpired?: () => boolean,
  report?: undefined,
  emoji?: PreviewEmojiInput,
  checkPreparation?: CheckBudget,
) => RestViewRead;

export interface ViewProjection {
  snapshot(): readonly ViewRow[];
  groups?(): readonly ViewGroup[] | undefined;
}

export interface VisibilityProjection {
  isVisible(id: string): boolean;
  provePlacements?(): void;
  denied(): Iterable<ItemRef>;
  /** Only return refs which could have been published. Undefined is unsafe. */
  withdrawal(row: ChangeRow): ItemRef | undefined;
  structure?(
    row: ChangeRow,
  ): { refs: readonly ItemRef[]; retired: readonly ItemRef[] } | undefined;
  prepareRows?(changes: readonly ChangeRow[], views: ReadonlySet<string>): void;
  groupMembership?(view: string): (id: string) => boolean;
  prepareGroups?(): void;
  projectGroups?(
    changes: readonly ChangeRow[],
    range: readonly ChangeRow[],
    views: ReadonlySet<string>,
  ): readonly Extract<StreamEvent, { type: 'view-groups' }>[];
  project(row: ChangeRow, views: ReadonlySet<string>): readonly OrdinaryEvent[];
}

export interface LiveProvider {
  kind: string;
  ready?(db: ReadDatabase): boolean;
  /** Not ready only because built views are still applying newer input. */
  reconciling?(db: ReadDatabase): boolean;
  directory?(
    db: ReadDatabase,
    check: CheckBudget,
    defer?: boolean,
  ): ViewDirectory;
  continueProof?(
    db: ReadDatabase,
    work: 'placement' | 'directory',
    check: CheckBudget,
  ): boolean;
  prepareRest?: PrepareViewRead;
  restHandoff?(db: ReadDatabase): ViewHandoff | undefined;
  /** What is behind when not ready. Logged, so ids and counts only. */
  lag?(db: ReadDatabase): ViewLag;
  views: readonly string[];
  read(
    db: ReadDatabase,
    check: CheckBudget,
    defer?: boolean,
  ): {
    visibility: VisibilityProjection;
    view(viewId: string): ViewProjection;
    directory?(): ViewDirectory;
  };
}

export class UnsafeProjection extends Error {}
export class ViewCatchingUp extends Error {}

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
  prepareRest(viewId?: string) {
    return (
      viewId === undefined
        ? this.#kinds.get('conversation')
        : this.#views.get(viewId)
    )?.prepareRest;
  }
  restReady(db: ReadDatabase, viewId?: string) {
    const provider =
      viewId === undefined
        ? this.#kinds.get('conversation')
        : this.#views.get(viewId);
    return provider?.ready?.(db) ?? true;
  }
  restHandoff(db: ReadDatabase, viewId?: string) {
    return (
      viewId === undefined
        ? this.#kinds.get('conversation')
        : this.#views.get(viewId)
    )?.restHandoff?.(db);
  }
  restLag(db: ReadDatabase, viewId?: string) {
    return (
      viewId === undefined
        ? this.#kinds.get('conversation')
        : this.#views.get(viewId)
    )?.lag?.(db);
  }
  directory(db: ReadDatabase, check: CheckBudget, defer?: boolean) {
    return this.#kinds.get('conversation')?.directory?.(db, check, defer);
  }
  continueProof(
    db: ReadDatabase,
    work: 'placement' | 'directory',
    check: CheckBudget,
  ) {
    return (
      this.#kinds.get('conversation')?.continueProof?.(db, work, check) ?? true
    );
  }
  isReady(db: ReadDatabase, views: ReadonlySet<string>) {
    return [...views].every(
      (view) => this.#views.get(view)?.ready?.(db) ?? true,
    );
  }
  /** Every unready view is only briefly behind, not rebuilding. */
  isReconciling(db: ReadDatabase, views: ReadonlySet<string>) {
    return [...views].every((view) => {
      const provider = this.#views.get(view);
      return (
        (provider?.ready?.(db) ?? true) ||
        (provider?.reconciling?.(db) ?? false)
      );
    });
  }
  read(db: ReadDatabase, check: CheckBudget, defer = false) {
    const cache = new Map<LiveProvider, ReturnType<LiveProvider['read']>>();
    const read = (provider: LiveProvider) => {
      let scope = cache.get(provider);
      if (!scope) {
        scope = provider.read(db, check, defer);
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
      groupMembership: (view: string) => {
        const provider = kinds.get('conversation');
        return (
          (provider && read(provider).visibility.groupMembership?.(view)) ??
          ((id: string) => visible({ kind: 'conversation', id }))
        );
      },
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
      provePlacements: () => {
        const provider = kinds.get('conversation');
        if (provider) read(provider).visibility.provePlacements?.();
      },
      structure: (row: ChangeRow) => {
        const provider = kinds.get(row.subjectKind);
        return provider && read(provider).visibility.structure?.(row);
      },
      prepareRows: (
        changes: readonly ChangeRow[],
        views: ReadonlySet<string>,
      ) => {
        const provider = kinds.get('conversation');
        if (provider) read(provider).visibility.prepareRows?.(changes, views);
      },
      prepareGroups: () => {
        const provider = kinds.get('conversation');
        if (provider) read(provider).visibility.prepareGroups?.();
      },
      projectGroups: (
        changes: readonly ChangeRow[],
        range: readonly ChangeRow[],
        views: ReadonlySet<string>,
      ) => {
        if (!changes.length) return [];
        const provider = kinds.get('conversation');
        const scope = provider && read(provider).visibility;
        if (!scope?.projectGroups) throw new UnsafeProjection();
        return scope.projectGroups(changes, range, views);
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
