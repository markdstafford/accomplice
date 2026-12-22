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
      getViewSnapshot: async ({ params }) => ({
        ...snapshot([row(String(id), 1, 'Session ' + id)]),
        viewId: params.viewId,
      }),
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

  // The view checkpoint is local, but observed access barriers belong to the
  // authorized session, including retirements for an item outside the view.
  view.select('local-todo');
  view.follow(client(3), signal, lifecycle);
  await vi.waitFor(() => expect(callbacks).toHaveLength(3));
  await callbacks[2]!.onEvent({
    type: 'withdrawn',
    early: true,
    position: 4,
    itemRefs: [ref('3')],
  });
  await callbacks[2]!.onEvent({
    type: 'preview-invalidated',
    retired: true,
    position: 5,
    itemRef: ref('2'),
  });
  const barriers = view.access.get();
  expect([...barriers.values()]).toEqual([4, 5]);
  view.select('local-all');
  expect(view.getCommitted()).toBeUndefined();
  expect(view.access.get()).toBe(barriers);
  view.follow(client(3), signal, lifecycle);
  await vi.waitFor(() => expect(callbacks).toHaveLength(4));
  expect(view.access.get()).toBe(barriers);
  expect(view.getCommitted()?.items).toEqual([row('3', 1, 'Session 3')]);
  await callbacks[3]!.onState({
    heldBack: true,
    status: 'snapshot-required',
    reason: 'too-old',
  });
  expect(view.access.get()).toBe(barriers);
  view.follow(client(4), signal, lifecycle);
  await vi.waitFor(() => expect(callbacks).toHaveLength(5));
  expect(view.access.get().size).toBe(0);
  view.clear();
});

test('a content barrier does not acknowledge a checkpoint or replace the list', async () => {
  const cache = createClientCache();
  const view = new LiveView('local-all', cache);
  const fixture = new Fixture();
  const callbacks: OpenViewStreamOptions[] = [];
  const session = {
    id: 7,
    client: {
      ...createClient({ baseUrl: origin, secret, fetch: fixture.fetch }),
      getViewSnapshot: async () => ({
        ...snapshot([row('a', 0, 'Unchanged')]),
        viewId: 'local-all',
      }),
      openViewStream: (options: OpenViewStreamOptions) => {
        callbacks.push(options);
        return {
          marker: options.marker,
          completion: new Promise<never>(() => {}),
          close: vi.fn(),
        };
      },
    },
  };
  view.follow(session, new AbortController().signal, {
    lost: vi.fn(),
    failed: vi.fn(),
    resnapshot: vi.fn(),
  });
  try {
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    const stream = callbacks[0]!;
    await stream.onEvent(caught(1));
    await stream.onState({ heldBack: false, status: 'live' });
    const list = view.getCommitted();
    const notice = {
      type: 'preview-content-invalidated',
      position: 2,
    } as const;
    await stream.onEvent(notice);
    expect(view.getMarker()).toBe('marker-1');
    expect(view.getPreviewHeld()).toBe(true);
    expect(view.getPreviewContentAt()).toBe(2);
    expect(view.getCommitted()).toBe(list);
    await stream.onEvent(caught(2));
    expect(view.getMarker()).toBe('marker-2');
    expect(view.getPreviewHeld()).toBe(false);
    await stream.onEvent(notice);
    expect(view.getPreviewHeld()).toBe(false);
    expect(view.getCommitted()).toBe(list);
  } finally {
    view.clear();
  }
});
