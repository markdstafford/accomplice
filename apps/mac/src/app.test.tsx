// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { App } from './app.js';
import {
  caught,
  failure,
  Fixture,
  health,
  json,
  ref,
  row,
  snapshot,
} from './app.test-support.js';
import { createClientCache } from './live/cache.js';
import type { ViewState } from './live/reducer.js';

let root: Root | undefined;
let host: HTMLDivElement;
let media: EventTarget & { matches: boolean };
let animate: ReturnType<typeof vi.fn>;
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const options = () => [...document.querySelectorAll('[role="option"]')];
const count = () => document.querySelector('[aria-label="Item count"]');
const list = () => document.querySelector<HTMLElement>('[role="listbox"]')!;
const selection = () =>
  document.querySelector('[aria-selected="true"]')?.textContent;
const radio = (choice: string) =>
  document.querySelector<HTMLInputElement>(`[type=radio][value="${choice}"]`)!;
const record = (value: string) => ({
  namespace: 'ui',
  key: 'motion',
  value,
  revision: 1,
  updatedAtMs: 0,
});
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (button) => button.textContent === name,
  )!;
const press = (key: string, target: HTMLElement = list()) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise(() => {}) }));
  Object.defineProperty(Element.prototype, 'animate', {
    value: animate,
    configurable: true,
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  host.remove();
  Reflect.deleteProperty(Element.prototype, 'animate');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(service: Fixture, transport = true, cache?: QueryClient) {
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <App
        native={service.native}
        {...(transport ? { fetch: service.fetch } : {})}
        {...(cache ? { cache } : {})}
      />,
    );
  });
  await tick();
}
async function send(
  service: Fixture,
  ...events: Parameters<Fixture['streams'][number]['send']>
) {
  await act(async () => {
    service.streams.at(-1)!.send(...events);
  });
}

test('renders the committed TanStack Query entry while sharing that client with Appearance', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const viewKey = ['view', 1, 'scratch'];
  const motionKey = ['motion', 1];
  await mount(service, true, cache);
  expect(cache.getQueryData<ViewState>(viewKey)).toMatchObject({
    marker: 'initial',
    committed: { count: 3 },
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  expect(cache.getQueryData(motionKey)).toEqual({
    choice: 'slide',
    revision: 0,
  });

  await send(service, caught(1));
  await send(service, {
    type: 'property',
    itemRef: ref('a'),
    fields: { title: 'Staged edit' },
    position: 2,
  });
  expect(
    cache.getQueryData<ViewState>(viewKey)?.working.items[0]?.fields.title,
  ).toBe('Staged edit');
  expect(options()[0]?.textContent).toBe('First');
  await send(service, caught(2));
  expect(options()[0]?.textContent).toBe('Staged edit');
  expect(cache.getQueryData<ViewState>(viewKey)?.marker).toBe('marker-2');

  // A write to the committed query updates the DOM without a second SDK event.
  await act(async () => {
    cache.setQueryData<ViewState>(
      viewKey,
      (state) =>
        state && {
          ...state,
          committed: {
            items: [row('cached', 1, 'From QueryClient')],
            count: 1,
          },
        },
    );
  });
  expect(options().map((node) => node.textContent)).toEqual([
    'From QueryClient',
  ]);
  expect(count()?.textContent).toBe('1');

  await act(async () => {
    service.menu?.();
  });
  service.saveMotion = () => json(record('spring'));
  await act(async () => {
    radio('spring').click();
  });
  expect(cache.getQueryData(motionKey)).toEqual({
    choice: 'spring',
    revision: 1,
  });
  expect(radio('spring').checked).toBe(true);
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  expect(cache.getQueryData(viewKey)).toBeUndefined();
  expect(cache.getQueryData(motionKey)).toBeUndefined();
});

test('packaged composition without transport fails closed but still receives the native Settings event', async () => {
  const service = new Fixture();
  await mount(service, false);
  expect(host.textContent).toContain('no native service transport');
  expect(service.info).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  await act(async () => {
    service.menu?.();
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Appearance',
  );
  expect(radio('slide').matches(':disabled')).toBe(true);
});

test('holds back markup and effects on initial load, sleep and resume, using the acknowledged marker', async () => {
  const service = new Fixture();
  await mount(service);
  expect(host.textContent).toContain('Reconnecting');
  expect(host.textContent).not.toContain('First');
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await send(service, caught(1));
  expect(count()?.textContent).toBe('3');
  expect(animate).not.toHaveBeenCalled();
  act(() => list().focus());
  await press('ArrowDown');
  expect(selection()).toBe('First');

  await act(async () => {
    service.power?.('will-sleep');
  });
  expect(service.streams[0]?.signal.aborted).toBe(true);
  expect(host.textContent).not.toContain('First');
  expect(count()).toBeNull();
  expect(document.querySelector('.row-effects')).toBeNull();
  await act(async () => {
    service.power?.('did-wake');
  });
  expect(
    service.calls
      .filter(({ url }) => url.pathname === '/v1/stream')
      .at(-1)
      ?.url.searchParams.get('after'),
  ).toBe('marker-1');
  await send(service, {
    type: 'withdrawn',
    itemRefs: [ref('a')],
    position: 3,
    early: true,
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await send(
    service,
    { type: 'count', count: 2, viewId: 'scratch', position: 4 },
    caught(4),
  );
  expect(options().map((node) => node.textContent)).toEqual([
    'Second',
    'Third',
  ]);
  expect(selection()).toBe('Second');
  expect(document.activeElement).toBe(list());
  expect(count()?.textContent).toBe('2');
  expect(host.textContent).not.toContain('First');
  expect(animate).not.toHaveBeenCalled();
});

test('uses only the SDK replacement snapshot after replay rejection and never animates recovery', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  service.readView = () =>
    json(snapshot([row('d', 1, 'Replacement')], 'replacement'));
  await send(service, {
    type: 'snapshot-required',
    position: 5,
    reason: 'too-old',
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  expect(host.textContent).not.toContain('First');
  await tick(100);
  expect(
    service.calls.filter(({ url }) => url.pathname.includes('/snapshot')),
  ).toHaveLength(2);
  expect(
    service.calls
      .filter(({ url }) => url.pathname === '/v1/stream')
      .at(-1)
      ?.url.searchParams.get('after'),
  ).toBe('replacement');
  expect(options()).toHaveLength(0);
  await send(service, caught(6));
  expect(options()[0]?.textContent).toBe('Replacement');
  expect(animate).not.toHaveBeenCalled();
});

test('arrows retain item identity on move, stop at list bounds, then choose next or previous survivor', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await press('ArrowUp');
  expect(selection()).toBe('Third');
  await press('ArrowDown');
  expect(selection()).toBe('Third');
  await press('ArrowUp');
  expect(selection()).toBe('Second');
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('b'),
      fields: { rank: 0 },
      index: 0,
      position: 2,
    },
    caught(2),
  );
  expect(options().map((node) => node.textContent)).toEqual([
    'Second',
    'First',
    'Third',
  ]);
  expect(selection()).toBe('Second');
  await press('ArrowUp');
  expect(selection()).toBe('Second');
  await send(
    service,
    { type: 'left', viewId: 'scratch', itemRef: ref('b'), position: 3 },
    caught(3),
  );
  expect(selection()).toBe('First');
  const outline = document.querySelector('.row-effect');
  expect(outline?.textContent).toBe('');
  expect(outline?.closest('[aria-hidden="true"]')).not.toBeNull();
  await send(service, {
    type: 'withdrawn',
    position: 4,
    itemRefs: [ref('b')],
    early: false,
  });
  expect(outline?.isConnected).toBe(false);
  await press('ArrowDown');
  expect(selection()).toBe('Third');
  await send(service, {
    type: 'withdrawn',
    position: 5,
    itemRefs: [ref('c')],
    early: false,
  });
  expect(selection()).toBe('First');
  expect(count()).toBeNull();
  expect(document.activeElement).toBe(list());
  expect(host.textContent).not.toContain('Third');
  await send(
    service,
    { type: 'withdrawn', position: 6, itemRefs: [ref('a')], early: false },
    { type: 'count', viewId: 'scratch', count: 0, position: 7 },
    caught(7),
  );
  expect(selection()).toBeUndefined();
  expect(host.textContent).toContain('No items yet');
  expect(count()?.textContent).toBe('0');
});

test('fixture-off has neither item count nor a scratch heading and no stream', async () => {
  const service = new Fixture();
  service.readView = () => failure(404, 'not_found');
  await mount(service);
  expect(host.textContent).toContain('No views available');
  expect(host.textContent).not.toContain('Scratch view');
  expect(count()).toBeNull();
  expect(service.streams).toHaveLength(0);
});

test('native Appearance event supports optimistic save, rollback, Retry identity, and focus restoration', async () => {
  const service = new Fixture();
  let finish: (value: Response) => void = () => {};
  service.saveMotion = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(() => json(record('spring')));
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await act(async () => {
    service.menu?.();
  });
  expect(radio('slide').checked).toBe(true);
  await press('ArrowDown', radio('slide'));
  expect(selection()).toBeUndefined();
  await act(async () => {
    radio('spring').click();
  });
  expect(radio('spring').checked).toBe(true);
  expect(radio('spring').matches(':disabled')).toBe(true);
  expect(document.body.textContent).toContain('Saving motion setting');
  await act(async () => {
    finish(failure(400, 'invalid_config'));
  });
  expect(radio('slide').checked).toBe(true);
  expect(document.body.textContent).toContain('Could not save');
  await act(async () => {
    button('Retry save').click();
  });
  const writes = service.calls.filter(({ url }) =>
    url.pathname.endsWith('/ui/motion'),
  );
  expect(writes).toHaveLength(2);
  expect(new Headers(writes[0]?.init.headers).get('idempotency-key')).toBe(
    new Headers(writes[1]?.init.headers).get('idempotency-key'),
  );
  expect(radio('spring').checked).toBe(true);
  await act(async () => {
    button('Done').click();
  });
  await tick(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(list());
});

test.each(['close and reopen', 'reselect the saved choice'])(
  'a definite failure can be abandoned: %s',
  async (action) => {
    const service = new Fixture();
    service.saveMotion = () => failure(400, 'invalid_config');
    await mount(service);
    await send(service, caught(1));
    await act(async () => {
      service.menu?.();
    });
    await act(async () => {
      radio('spring').click();
    });
    expect(radio('slide').checked).toBe(true);
    expect(document.body.textContent).toContain('Could not save');
    expect(button('Retry save')).toBeDefined();

    if (action === 'close and reopen') {
      await act(async () => {
        button('Done').click();
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => {
        service.menu?.();
      });
    } else {
      await act(async () => {
        radio('slide').click();
      });
    }
    expect(radio('slide').checked).toBe(true);
    expect(document.body.textContent).not.toContain('Could not save');
    expect(button('Retry save')).toBeUndefined();
    expect(
      service.calls.filter(({ init }) => init.method === 'PUT'),
    ).toHaveLength(1);
  },
);

test('Reduce Motion cancels active translation and does not overwrite a service-backed choice', async () => {
  const service = new Fixture();
  service.readMotion = () =>
    json({ namespace: 'ui', records: [record('spring')] });
  await mount(service);
  await send(service, caught(1));
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('b'),
      index: 0,
      fields: { rank: 0 },
      position: 2,
    },
    caught(2),
  );
  expect(animate.mock.calls.length).toBeGreaterThan(0);
  const animation = animate.mock.results[0]!.value as { cancel: () => void };
  await act(async () => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(animation.cancel).toHaveBeenCalled();
  animate.mockClear();
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('c'),
      index: 0,
      fields: { rank: -1 },
      position: 3,
    },
    caught(3),
  );
  expect(
    animate.mock.calls
      .flatMap(([frames]) => frames as Keyframe[])
      .every((frame) => frame.transform === undefined),
  ).toBe(true);
  await act(async () => {
    service.menu?.();
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Accomplice uses Calm',
  );
  expect(radio('spring').checked).toBe(true);
  expect(
    service.calls.filter(({ init }) => init.method === 'PUT'),
  ).toHaveLength(0);
});

test('focus moved elsewhere during holdback is not stolen on wake', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await act(async () => {
    service.power?.('will-sleep');
  });
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    act(() => {
      outside.focus();
    });
    service.readHealth = () => health();
    await act(async () => {
      service.power?.('did-wake');
    });
    await send(service, caught(2));
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});
