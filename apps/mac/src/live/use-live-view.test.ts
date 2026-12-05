import { createClient, type OpenViewStreamOptions } from '@accomplice/sdk';
import { expect, test, vi } from 'vitest';
import {
  caught,
  Fixture,
  origin,
  ref,
  row,
  secret,
  snapshot,
} from '../app.test-support.js';
import { createClientCache } from './cache.js';
import type { ViewState } from './reducer.js';
import { LiveView, type Session } from './use-live-view.js';

test('closed SDK callbacks and old credentials cannot change the acknowledged cache', async () => {
  const store = createClientCache();
  const view = new LiveView('scratch', store);
  const callbacks: OpenViewStreamOptions[] = [];
  const close = vi.fn();
  const fixture = new Fixture();
  const client = (id: number): Session => ({
    id,
    client: {
      ...createClient({ baseUrl: origin, secret, fetch: fixture.fetch }),
      getViewSnapshot: async () =>
        snapshot([row(String(id), 1, 'Session ' + id)]),
      openViewStream: (options) => {
        callbacks.push(options);
        return {
          marker: options.marker,
          completion: new Promise(() => {}),
          close,
        };
      },
    },
  });
  const lifecycle = {
    lost: vi.fn(),
    resnapshot: vi.fn(),
    failed: vi.fn(),
  };
  const signal = new AbortController().signal;
  view.follow(client(1), signal, lifecycle);
  await vi.waitFor(() => expect(callbacks).toHaveLength(1));
  await callbacks[0]!.onEvent(caught(1));
  expect(store.getQueryData<ViewState>(['view', 1, 'scratch'])?.marker).toBe(
    'marker-1',
  );
  expect(view.presentation.get().status).toBe('held');
  await callbacks[0]!.onState({ heldBack: false, status: 'live' });
  expect(view.presentation.get().status).toBe('live');
  view.follow(client(2), signal, lifecycle);
  await vi.waitFor(() => expect(callbacks).toHaveLength(2));
  expect(close).toHaveBeenCalledTimes(1);
  expect(store.getQueryData(['view', 1, 'scratch'])).toBeUndefined();
  await callbacks[0]!.onState({
    heldBack: true,
    status: 'snapshot-required',
    reason: 'too-old',
  });
  await callbacks[0]!.onEvent({
    type: 'withdrawn',
    early: true,
    position: 2,
    itemRefs: [ref('2')],
  });
  await callbacks[0]!.onState({ heldBack: false, status: 'live' });
  expect(
    store.getQueryData<ViewState>(['view', 2, 'scratch'])?.working.items,
  ).toEqual([row('2', 1, 'Session 2')]);
  expect(view.presentation.get().status).toBe('held');
  store.removeQueries({ queryKey: ['view', 2, 'scratch'], exact: true });
  expect(() => callbacks[1]!.onEvent(caught(3))).toThrow(
    'Cannot apply an event without a view checkpoint',
  );
  view.clear();
  expect(close).toHaveBeenCalledTimes(2);
});

test('replacement catch-up clears the old view without reporting lost transport', async () => {
  const store = createClientCache();
  const view = new LiveView('scratch', store);
  const fixture = new Fixture();
  const lifecycle = { lost: vi.fn(), resnapshot: vi.fn(), failed: vi.fn() };
  let open!: (options: OpenViewStreamOptions) => void;
  const started = new Promise<OpenViewStreamOptions>((resolve) => {
    open = resolve;
  });
  view.follow(
    {
      id: 1,
      client: {
        ...createClient({ baseUrl: origin, secret, fetch: fixture.fetch }),
        getViewSnapshot: async () => snapshot([row('1', 1, 'Before rebuild')]),
        openViewStream(options) {
          open(options);
          return {
            marker: options.marker,
            completion: new Promise(() => {}),
            close: vi.fn(),
          };
        },
      },
    },
    new AbortController().signal,
    lifecycle,
  );
  try {
    const stream = await started;
    await stream.onEvent(caught(1));
    await stream.onState({ status: 'live', heldBack: false });
    expect(view.presentation.get().status).toBe('live');
    await stream.onState({
      status: 'snapshot-required',
      heldBack: true,
      reason: 'not-replayable',
    });
    await stream.onState({ status: 'connecting', heldBack: true });
    await stream.onState({ status: 'catching-up', heldBack: true });
    expect(view.presentation.get().status).toBe('catching-up');
    expect(view.getCommitted()).toBeUndefined();
    expect(lifecycle.lost).not.toHaveBeenCalled();
    expect(lifecycle.failed).not.toHaveBeenCalled();
    await stream.onState({
      status: 'reconciling',
      heldBack: true,
      replacementSnapshot: snapshot([row('2', 1, 'After rebuild')]),
    });
    await stream.onEvent(caught(2));
    await stream.onState({ status: 'live', heldBack: false });
    expect(view.getCommitted()?.items).toEqual([row('2', 1, 'After rebuild')]);
  } finally {
    view.clear();
  }
});
