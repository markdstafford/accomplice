import { useMemo, useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type {
  SnapshotRequiredReason,
  StreamEvent,
  ViewSnapshot,
} from '@accomplice/contract';
import {
  ApiError,
  type createClient,
  type ViewStreamHandle,
  type ViewStreamState,
} from '@accomplice/sdk';
import { bounded } from '../connection/async.js';
import { State } from '../connection/state.js';
import {
  applyViewEvent,
  commitViewBatch,
  installViewSnapshot,
  resetViewBatch,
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
type ViewStatus = { status: 'held' | 'absent' } | LiveStatus;
export type ViewPresentation =
  | Exclude<ViewStatus, LiveStatus>
  | (LiveStatus & {
      projection: ViewState['committed'];
      withdrawnAt: ViewState['withdrawnAt'];
    });

interface Lifecycle {
  changed(): void;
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
    engine.subscribeCache,
    engine.getWithdrawals,
  );
  return useMemo(() => {
    if (!healthy) return { status: 'held' };
    if (view.status !== 'live') return view;
    return projection && withdrawnAt
      ? { ...view, projection, withdrawnAt }
      : { status: 'held' };
  }, [healthy, view, projection, withdrawnAt]);
}

/** One session/view per engine. SDK callbacks are fenced by an individual follow token. */
export class LiveView {
  readonly presentation = new State<ViewStatus>({ status: 'held' });
  #key: readonly unknown[] | undefined;
  #session: number | undefined;
  #subscription:
    | { lifetime: AbortController; handle: ViewStreamHandle | undefined }
    | undefined;
  #generation = 0;

  constructor(
    readonly viewId: string,
    private readonly cache: QueryClient,
  ) {}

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
  getWithdrawals = () => this.#get()?.withdrawnAt;

  follow(session: Session, budget: AbortSignal, lifecycle: Lifecycle) {
    if (this.#session !== session.id) {
      this.clear();
      this.#session = session.id;
      this.#key = ['view', session.id, this.viewId];
    }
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
      const starting =
        this.#get() ??
        installViewSnapshot(
          await bounded(signal, 5_000, (signal) =>
            session.client.getViewSnapshot({
              params: { viewId: this.viewId },
              signal,
            }),
          ),
        );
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
            if (state.status === 'snapshot-required') this.#remove();
            if (state.status === 'reconciling' && state.replacementSnapshot)
              this.#snapshot(state.replacementSnapshot);
            if (lost || wasLive) lifecycle.lost();
            if (state.status === 'snapshot-required')
              lifecycle.resnapshot(state.reason);
          } else {
            if (!reconciled) throw new Error('Live stream not caught up');
            live = true;
            this.#publish(false);
            lifecycle.changed();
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
        lifecycle.changed();
      } else if (!cancelled) {
        lifecycle.failed(error);
      }
    }
  }

  pause() {
    const token = this.#subscription;
    this.#subscription = undefined;
    token?.lifetime.abort();
    token?.handle?.close();
    this.#hold();
  }

  clear() {
    this.pause();
    this.#remove();
    this.#key = undefined;
    this.#session = undefined;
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
