import { useMemo, useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type {
  SnapshotRequiredReason,
  StreamEvent,
  ViewMarker,
  ViewSnapshot,
} from '@accomplice/contract';
import {
  ApiError,
  type createClient,
  type ViewStreamHandle,
  type ViewStreamState,
} from '@accomplice/sdk';
import { delay, retryContentRead } from '../connection/async.js';
import { State } from '../connection/state.js';
import {
  applyViewEvent,
  commitViewBatch,
  installViewSnapshot,
  resetViewBatch,
  itemKey,
  type ViewState,
} from './reducer.js';

export interface Session {
  id: number;
  client: ReturnType<typeof createClient>;
}

type LiveStatus = {
  status: 'live';
  viewId: string;
  generation: number;
  update: boolean;
};
type ViewStatus = { status: 'held' | 'absent' | 'catching-up' } | LiveStatus;
export type ViewPresentation =
  | Exclude<ViewStatus, LiveStatus>
  | (LiveStatus & {
      projection: ViewState['committed'];
      withdrawnAt: ViewState['withdrawnAt'];
      marker?: ViewMarker;
      previewContentAt?: number;
      previewEmojiAt?: number;
      previewResetAt?: number;
      previewHeld?: boolean;
      previewPurges?: ViewState['previewPurges'];
    });

export type ReadPreviewAccess = (key: string) =>
  | {
      session: number;
      viewId: string;
      generation: number;
      marker: ViewMarker;
      contentAt: number | undefined;
      emojiAt?: number;
      invalidatedAt: number | undefined;
      withdrawnAt: number | undefined;
    }
  | undefined;

interface Lifecycle {
  lost(): void;
  resnapshot(reason: SnapshotRequiredReason): void;
  failed(error: unknown): void;
}

export function useLiveView(
  engine: LiveView,
  healthy: boolean,
): ViewPresentation {
  const view = useSyncExternalStore(
    engine.presentation.subscribe,
    engine.presentation.get,
  );
  const projection = useSyncExternalStore(
    engine.subscribeCache,
    engine.getCommitted,
  );
  const withdrawnAt = useSyncExternalStore(
    engine.access.subscribe,
    engine.access.get,
  );
  const marker = useSyncExternalStore(engine.subscribeCache, engine.getMarker);
  const previewContentAt = useSyncExternalStore(
    engine.subscribeCache,
    engine.getPreviewContentAt,
  );
  const previewEmojiAt = useSyncExternalStore(
    engine.subscribeCache,
    engine.getPreviewEmojiAt,
  );
  const previewResetAt = useSyncExternalStore(
    engine.subscribeCache,
    engine.getPreviewResetAt,
  );
  const previewHeld = useSyncExternalStore(
    engine.subscribeCache,
    engine.getPreviewHeld,
  );
  const previewPurges = useSyncExternalStore(
    engine.subscribeCache,
    engine.getPreviewPurges,
  );
  return useMemo(() => {
    if (!healthy) return { status: 'held' };
    if (view.status !== 'live') return view;
    return projection && withdrawnAt
      ? {
          ...view,
          projection,
          withdrawnAt,
          ...(marker ? { marker } : {}),
          ...(previewEmojiAt !== undefined && { previewEmojiAt }),
          ...(previewContentAt !== undefined && { previewContentAt }),
          ...(previewResetAt !== undefined && { previewResetAt }),
          ...(previewHeld && { previewHeld }),
          ...(previewPurges && { previewPurges }),
        }
      : { status: 'held' };
  }, [
    healthy,
    view,
    projection,
    withdrawnAt,
    marker,
    previewContentAt,
    previewEmojiAt,
    previewResetAt,
    previewHeld,
    previewPurges,
  ]);
}

/** One session/view per engine. SDK callbacks are fenced by an individual follow token. */
export class LiveView {
  readonly access = new State<ReadonlyMap<string, number>>(new Map());
  readonly databaseEpoch = new State(0);
  readonly presentation = new State<ViewStatus>({ status: 'held' });
  #key: readonly unknown[] | undefined;
  #session: number | undefined;
  #subscription:
    | { lifetime: AbortController; handle: ViewStreamHandle | undefined }
    | undefined;
  #generation = 0;

  constructor(
    private activeView: string,
    private readonly cache: QueryClient,
  ) {}

  get viewId() {
    return this.activeView;
  }

  select(viewId: string) {
    if (viewId === this.activeView) return false;
    this.resetProjection();
    this.activeView = viewId;
    return true;
  }

  // Read the committed projection directly. Subscribing to cache
  // notifications synchronously avoids a second, lagging copy of rows that
  // could still contain a just-withdrawn item.
  subscribeCache = (notify: () => void) =>
    this.cache.getQueryCache().subscribe(({ query }) => {
      const key = this.#key;
      if (
        key &&
        key.length === query.queryKey.length &&
        key.every((part, index) => part === query.queryKey[index])
      )
        notify();
    });

  getCommitted = () => this.#get()?.committed;
  getMarker = () => this.#get()?.marker;

  // Ordinary item invalidations can already be in the working batch, even
  // though the rendered projection is still waiting for caught-up.
  readPreviewAccess: ReadPreviewAccess = (key) => {
    const view = this.presentation.get();
    const state = this.#get();
    if (
      view.status !== 'live' ||
      !state ||
      state.previewHeld ||
      (state.previewPurges?.get(key) ?? -1) >
        (state.committed.invalidations?.get(key) ?? -1) ||
      this.#session === undefined
    )
      return;
    return {
      session: this.#session,
      viewId: view.viewId,
      generation: view.generation,
      marker: state.marker,
      contentAt: state.previewContentAt,
      ...(state.previewEmojiAt !== undefined && {
        emojiAt: state.previewEmojiAt,
      }),
      invalidatedAt: state.working.invalidations?.get(key),
      withdrawnAt: this.access.get().get(key),
    };
  };

  follow(session: Session, budget: AbortSignal, lifecycle: Lifecycle) {
    if (this.#session !== session.id) {
      this.clear();
      this.#session = session.id;
    }
    this.#key ??= ['view', session.id, this.viewId];
    if (this.#subscription || this.presentation.get().status === 'absent')
      return;
    const token = {
      lifetime: new AbortController(),
      handle: undefined as ViewStreamHandle | undefined,
    };
    this.#subscription = token;
    const signal = AbortSignal.any([token.lifetime.signal, budget]);
    void this.#follow(session, signal, lifecycle, token);
  }

  async #follow(
    session: Session,
    signal: AbortSignal,
    lifecycle: Lifecycle,
    token: { lifetime: AbortController; handle: ViewStreamHandle | undefined },
  ) {
    const current = () => this.#subscription === token;
    let connecting = false;
    let live = false;
    let reconciled = false;
    try {
      const snapshot = () =>
        retryContentRead(signal, async (attempt) => {
          for (;;) {
            try {
              return await session.client.getViewSnapshot({
                params: { viewId: this.viewId },
                signal: attempt,
              });
            } catch (error) {
              if (
                !current() ||
                attempt.aborted ||
                !(error instanceof ApiError) ||
                error.code !== 'view_catching_up'
              )
                throw error;
              this.presentation.set({ status: 'catching-up' });
              await delay(250, attempt);
            }
          }
        });
      let starting = this.#get();
      if (!starting) {
        try {
          starting = installViewSnapshot(await snapshot());
        } catch (error) {
          if (!current() || signal.aborted) return;
          if (
            !(error instanceof ApiError) ||
            error.code !== 'not_found' ||
            this.viewId !== 'local-todo'
          )
            throw error;
          // The development fixture predates the production projection.
          this.activeView = 'scratch';
          this.#key = ['view', session.id, this.viewId];
          starting = installViewSnapshot(await snapshot());
        }
      }
      if (!current() || signal.aborted) return;
      this.#install(starting);
      token.handle = session.client.openViewStream({
        views: [this.viewId],
        marker: starting.marker,
        onState: (state: ViewStreamState) => {
          if (!current()) return;
          if (state.heldBack) {
            const lost = state.status === 'connecting' && connecting;
            if (state.status === 'connecting') connecting = true;
            const wasLive = live;
            live = false;
            reconciled = false;
            this.#hold();
            if (state.status === 'snapshot-required') {
              this.#remove();
              if (state.reason === 'unknown-database') {
                this.access.set(new Map());
                this.databaseEpoch.set(this.databaseEpoch.get() + 1);
              }
            }
            if (state.status === 'reconciling' && state.replacementSnapshot)
              this.#snapshot(state.replacementSnapshot);
            if (lost || wasLive) lifecycle.lost();
            if (state.status === 'snapshot-required')
              lifecycle.resnapshot(state.reason);
          } else {
            if (!reconciled) throw new Error('Live stream not caught up');
            live = true;
            this.#publish(false);
          }
        },
        onEvent: (event: StreamEvent) => {
          if (!current()) return;
          const cached = this.#get();
          if (!cached) {
            if (
              event.type === 'snapshot-required' ||
              event.type === 'heartbeat'
            )
              return;
            throw new Error('Cannot apply an event without a view checkpoint');
          }
          if (
            this.viewId !== 'scratch' &&
            (event.type === 'withdrawn' ||
              (event.type === 'preview-invalidated' && event.retired))
          ) {
            const next = new Map(this.access.get());
            for (const ref of event.type === 'withdrawn'
              ? event.itemRefs
              : [event.itemRef]) {
              const key = itemKey(ref);
              next.set(key, Math.max(event.position, next.get(key) ?? -1));
            }
            this.access.set(next);
          }
          const result =
            event.type === 'caught-up'
              ? commitViewBatch(cached, event)
              : applyViewEvent(cached, event);
          if (result === cached) return;
          this.#install(result);
          if (event.type === 'caught-up') reconciled = true;
          if (
            live &&
            (event.type === 'withdrawn' || event.type === 'caught-up')
          )
            this.#publish(event.type === 'caught-up');
        },
      });
      await token.handle.completion;
      if (current()) throw new Error('Stream ended');
    } catch (error) {
      if (!current()) return;
      const cancelled = signal.aborted;
      const snapshotMissing =
        !token.handle &&
        this.viewId === 'scratch' &&
        error instanceof ApiError &&
        error.code === 'not_found';
      this.pause();
      if (snapshotMissing) {
        this.presentation.set({ status: 'absent' });
      } else if (!cancelled) {
        // A terminal denial cannot leave the old checkpoint eligible for reuse.
        this.#remove();
        lifecycle.failed(error);
      }
    }
  }

  getPreviewEmojiAt = () => this.#get()?.previewEmojiAt;
  getPreviewContentAt = () => this.#get()?.previewContentAt;
  getPreviewResetAt = () => this.#get()?.previewResetAt;
  getPreviewHeld = () => this.#get()?.previewHeld;
  getPreviewPurges = () => this.#get()?.previewPurges;

  pause() {
    const token = this.#subscription;
    this.#subscription = undefined;
    token?.lifetime.abort();
    token?.handle?.close();
    this.#hold();
  }

  resetProjection() {
    this.pause();
    this.#remove();
    this.#key = undefined;
  }

  clear() {
    this.resetProjection();
    this.#session = undefined;
    this.access.set(new Map());
  }

  #get() {
    return this.#key && this.cache.getQueryData<ViewState>(this.#key);
  }

  #install(state: ViewState) {
    if (state.viewId !== this.viewId) throw new Error('Snapshot view mismatch');
    if (!this.#key) throw new Error('Missing view session');
    this.cache.setQueryData(this.#key, state);
  }

  #snapshot(snapshot: ViewSnapshot) {
    this.#install(installViewSnapshot(snapshot));
  }

  #remove() {
    if (this.#key)
      this.cache.removeQueries({ queryKey: this.#key, exact: true });
  }

  #hold() {
    if (this.presentation.get().status !== 'held') {
      this.#generation++;
      this.presentation.set({ status: 'held' });
    }
    const state = this.#get();
    if (state) this.#install(resetViewBatch(state));
  }

  #publish(update: boolean) {
    if (!this.#get()) throw new Error('No reconciled view');
    this.presentation.set({
      status: 'live',
      viewId: this.viewId,
      update,
      generation: this.#generation,
    });
  }
}
