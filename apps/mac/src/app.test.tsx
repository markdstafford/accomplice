// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { slackCreateAppUrl, type Source } from '@accomplice/contract';
import { App } from './app.js';
import {
  caught,
  deferred,
  failure,
  Fixture,
  health,
  json,
  ref,
  row,
  snapshot,
} from './app.test-support.js';
import { createClientCache } from './live/cache.js';
import { attemptMs } from './connection/controller.js';
import type { ConnectionInfo } from './connection/native.js';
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
  await act(async () => {
    button('Appearance').click();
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

test('deliberately unconfigured composition without transport fails closed but still receives the native Settings event', async () => {
  const service = new Fixture();
  const browserFetch = vi.fn();
  vi.stubGlobal('fetch', browserFetch);
  await mount(service, false);
  expect(host.textContent).toContain('no native service transport');
  await act(async () => {
    service.menu?.();
  });
  await act(async () => {
    button('Appearance').click();
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Appearance',
  );
  expect(radio('slide').matches(':disabled')).toBe(true);
  expect(service.info).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  expect(browserFetch).not.toHaveBeenCalled();
});

test.each(['invalid-port', 'conflicting-port'])(
  'typed settings failure %s shows Retry without touching HTTP or the supervisor',
  async (reason) => {
    const service = new Fixture();
    service.info.mockRejectedValue(reason);
    await mount(service);
    expect(host.textContent).toContain('Accomplice service is unavailable.');
    expect(host.textContent).not.toContain('no native service transport');
    await act(async () => button('Retry').click());
    await tick();
    expect(service.info).toHaveBeenCalledTimes(2);
    expect(service.start).not.toHaveBeenCalled();
    expect(service.calls).toHaveLength(0);
  },
);

test('announces Keychain waiting without Retry and offers a fresh attempt after denial', async () => {
  const service = new Fixture();
  const access = deferred<ConnectionInfo>();
  service.info.mockReturnValueOnce(access.promise);
  await mount(service);
  await tick(attemptMs + 1);
  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toBe('Waiting for Keychain access…');
  expect(status?.getAttribute('aria-live')).toBe('polite');
  expect(status?.classList.contains('sr-only')).toBe(false);
  expect(button('Retry')).toBeUndefined();

  await act(async () => access.reject('keychain-unavailable'));
  expect(host.textContent).toContain(
    'Allow Accomplice to read its local access item in Keychain, then retry.',
  );
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  await act(async () => button('Retry').click());
  await send(service, caught(1));
  expect(service.info).toHaveBeenCalledTimes(2);
  expect(status?.textContent).toBe('Accomplice is ready.');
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
  await act(async () => {
    button('Appearance').click();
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
      button('Appearance').click();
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
      await act(async () => {
        button('Appearance').click();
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
  await act(async () => {
    button('Appearance').click();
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

test('AI settings uses the typed client, reports failed connections, keeps the key transient after a lost reply, and separates usage costs', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const baseFetch = service.fetch;
  const credentials: unknown[] = [];
  const endpoint = {
    id: 'anthropic-default',
    name: 'Anthropic',
    protocol: 'anthropic-messages',
    baseAddress: 'https://api.anthropic.com',
    credentialId: null,
    allowInsecureLoopback: false,
    version: 1,
    check: { status: 'missing', reason: 'missing-credential', checkedAt: null },
  };
  const language = {
    id: 'fast',
    kind: 'language',
    current: {
      id: 'fast:1',
      profileId: 'fast',
      revisionNumber: 1,
      name: 'Fast',
      createdAtMs: 0,
      model: 'claude-haiku-4-5-20251001',
      settings: {},
      target: {
        kind: 'remote',
        endpointId: endpoint.id,
        protocol: endpoint.protocol,
        baseAddress: endpoint.baseAddress,
        credentialId: null,
        allowInsecureLoopback: false,
      },
    },
    check: {
      status: 'needs-setup',
      reason: 'missing-credential',
      checkedAt: null,
      modelVerified: false,
    },
  };
  const embedding = {
    id: 'local',
    kind: 'embedding',
    current: {
      id: 'local:1',
      profileId: 'local',
      revisionNumber: 1,
      name: 'Local',
      createdAtMs: 0,
      model: 'Qwen',
      target: {
        kind: 'local',
        runtime: 'node-llama-cpp',
        fileName: 'model.gguf',
        checksum: 'owner-pending-checksum',
      },
      settings: {
        dimension: 1024,
        unitRecipeId: 'unit:v1',
        topicRecipeId: 'topic:v1',
      },
    },
    check: {
      status: 'invalid',
      reason: 'runtime-unavailable',
      checkedAt: null,
      modelVerified: false,
    },
  };
  const anotherSpace = {
    ...embedding,
    id: 'alternate',
    current: {
      ...embedding.current,
      id: 'alternate:1',
      profileId: 'alternate',
      name: 'Alternate',
      settings: { ...embedding.current.settings, dimension: 512 },
    },
  };
  let ready = false;
  let embeddingWrites = 0;
  let statusRequests = 0;
  let statusUnavailable = false;
  const identities: string[] = [];
  const key = 'ui-test-provider-key-2e9714ed';
  service.fetch = async (input, init = {}) => {
    const path = new URL(String(input)).pathname;
    if (!path.startsWith('/v1/ai/')) return baseFetch(input, init);
    if (path === '/v1/ai/routes')
      return json({
        items: [
          ...[
            'grouping-judge',
            'conversation-properties',
            'conversation-summary',
            'outcome-evidence',
            'topic-assignment',
            'attention',
          ].map((task) => ({
            task,
            profileId: 'fast',
            revisionId: 'fast:1',
            version: 1,
            status: ready ? 'ready' : 'needs-setup',
            reason: ready ? null : 'missing-credential',
          })),
          {
            task: 'embedding',
            profileId: 'local',
            revisionId: 'local:1',
            version: 1,
            status: 'invalid',
            reason: 'runtime-unavailable',
          },
        ],
      });
    if (path === '/v1/ai/profiles')
      return json({ items: [language, embedding, anotherSpace] });
    if (path === '/v1/ai/endpoints') return json({ items: [endpoint] });
    if (
      path === '/v1/ai/endpoints/anthropic-default/test' &&
      init.method === 'POST'
    ) {
      return json({
        endpointId: endpoint.id,
        checkedAt: 1000,
        connection: {
          status: 'invalid',
          reason: 'unauthorized',
          auth: 'rejected',
          checkedAt: 1000,
        },
        profiles: [
          {
            revisionId: 'fast:1',
            status: 'invalid',
            reason: 'model-unavailable',
            checkedAt: 1000,
            modelVerified: false,
          },
        ],
      });
    }

    if (path === '/v1/ai/embeddings/status') {
      statusRequests++;
      if (statusUnavailable) return failure(503, 'storage_unavailable');
      return json({
        download: {
          state: 'downloading',
          bytesReceived: 420_000_000,
          totalBytes: null,
          reason: null,
        },
        serving: null,
        pendingReason: 'no-serving-space',
        rebuild: {
          spaceId: 'space:default',
          profileId: 'local',
          model: 'Qwen',
          phase: 'enumerating',
          covered: 0,
          remaining: null,
          throughPosition: null,
        },
      });
    }
    if (path === '/v1/ai/credentials' && init.method === 'GET')
      return json({ items: credentials });
    if (path === '/v1/ai/credentials' && init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.secret !== key) return failure(400, 'invalid_config');
      identities.push(new Headers(init.headers).get('idempotency-key')!);
      const record = {
        id: 'credential',
        name: body.name,
        version: 1,
        keyPresent: true,
        check: { status: 'unchecked', checkedAt: null },
      };
      credentials.splice(0, credentials.length, record);
      if (identities.length === 1) throw new Error('reply lost');
      ready = true;
      return json(record, 201);
    }
    if (path === '/v1/ai/routes/embedding' && init.method === 'PUT') {
      embeddingWrites++;
      const body = JSON.parse(String(init.body));
      if (body.embeddingConfirmation) return failure(409, 'ai_edit_conflict');
      return json(
        {
          error: {
            code: 'ai_embedding_confirmation_required',
            message: 'Review the embedding space change',
            impact: {
              kind: 'start-build',
              servingSpaceId: null,
              buildingSpaceId: 'space:default',
              profileId: 'alternate',
              model: 'Qwen',
            },
            embeddingConfirmation: 'a'.repeat(64),
          },
        },
        409,
      );
    }
    if (path === '/v1/ai/usage')
      return json({
        items: [
          {
            id: 'grouping-judge',
            calls: 4,
            tokens: { input: 18, output: 12, cacheRead: 3, cacheWrite: 0 },
            missing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 4 },
            reported: [{ amount: 100, currency: 'EUR' }],
            estimated: [{ amount: 50, currency: 'USD' }],
            unknownCost: 1,
            localZero: 1,
          },
        ],
      });
    return failure(404, 'not_found');
  };
  await mount(service, true, cache);
  await send(service, caught(1));
  await act(() => service.menu!());
  await act(() => button('AI').click());
  await tick(25);
  expect(
    document.querySelector('[aria-label="Task routes"]')?.children,
  ).toHaveLength(7);
  expect(document.body.textContent).toContain('6 AI routes need setup.');
  expect(document.body.textContent).toContain(
    'local embedding runtime is not available',
  );
  expect(document.body.textContent).not.toContain('Serving:');
  expect(document.body.textContent).toContain('Counting inputs…');
  expect(document.body.textContent).toContain('Similarity pending');
  expect(
    document
      .querySelector('[aria-label="Local model download"]')
      ?.hasAttribute('value'),
  ).toBe(false);
  statusUnavailable = true;
  await tick(5050);
  expect(statusRequests).toBeGreaterThan(1);
  expect(document.body.textContent).toContain('Embedding status unavailable.');
  expect(
    document.querySelector('[aria-label="Task routes"]')?.children,
  ).toHaveLength(7);
  await press('ArrowRight', button('Routing'));
  expect(document.activeElement).toBe(button('Profiles'));
  await press('ArrowRight', button('Profiles'));
  await act(() => button('Anthropic').click());
  await act(async () => {
    button('Test saved endpoint').click();
    await vi.advanceTimersByTimeAsync(25);
  });
  expect(document.body.textContent).toContain(
    'The provider rejected the credential.',
  );
  expect(document.body.textContent).toContain(
    'The provider did not list this model.',
  );

  const form = document.querySelector<HTMLFormElement>(
    'form[aria-label="New credential"]',
  )!;
  const password = form.querySelector<HTMLInputElement>(
    'input[type="password"]',
  )!;
  const name = form.querySelector<HTMLInputElement>('input[name="name"]')!;
  const submit = () =>
    act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
      await vi.advanceTimersByTimeAsync(25);
    });
  name.value = 'Provider';
  password.value = key;
  await submit();
  expect(password.value).toBe('');
  expect(document.body.textContent).toContain('re-enter the same key');
  expect(
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((query) => query.state),
    ).includes(key),
  ).toBe(false);
  expect(cache.getMutationCache().getAll()).toEqual([]);
  password.value = key;
  await submit();
  expect(password.value).toBe('');
  expect(identities).toHaveLength(2);
  expect(identities[0]).toBe(identities[1]);
  await act(() => button('Routing').click());
  expect(document.body.textContent).not.toContain('AI routes need setup');
  expect(document.body.textContent).toContain(
    'local embedding runtime is not available',
  );
  const embeddingSelect = () =>
    document.querySelector<HTMLSelectElement>(
      '[aria-label="Embedding profile"]',
    )!;
  const requestChange = () =>
    act(async () => {
      embeddingSelect().focus();
      embeddingSelect().value = 'alternate';
      embeddingSelect().dispatchEvent(new Event('change', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(25);
    });
  await requestChange();
  expect(document.body.textContent).toContain('Start a new embedding space?');
  await act(async () => {
    button('Confirm').click();
    await vi.advanceTimersByTimeAsync(25);
  });
  expect(document.body.textContent).toContain('Review the current values');
  expect(embeddingSelect().value).toBe('local');
  expect(embeddingWrites).toBe(2);
  await requestChange();
  expect(embeddingWrites).toBe(3);
  expect(document.body.textContent).toContain('Start a new embedding space?');
  await act(() => button('Cancel').click());
  await act(() => button('Usage').click());
  await tick(25);
  const table = document.querySelector('table[aria-label="AI usage"]');
  expect(table?.textContent).toContain('Reported charge');
  expect(table?.textContent).toContain('Estimate');
  expect(table?.textContent).toContain('Unknown cost');
  expect(table?.textContent).toContain('No per-call charge');
  expect(table?.textContent).toContain('Not reported');
  await act(() => button('Appearance').click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Row motion',
  );
});

const slackGuide = {
  manifest: 'display_information:\n  name: Accomplice\n',
  createAppUrl: slackCreateAppUrl,
  scopeExplanations: [
    { scope: 'search:read', description: 'Find older threads.' },
  ],
};
const slackSource = (): Source => ({
  id: 'source-fixture',
  kind: 'slack',
  status: 'connected',
  displayName: 'Acme',
  createdAt: 1,
  workspaceId: 'TACME',
  workspaceName: 'Acme',
  workspaceDomain: 'acme',
  slackUserId: 'UPRIYA',
  slackUserDisplayName: 'Priya',
  appId: 'AACME',
  grantedScopes: ['search:read'],
  lastValidatedAt: 1,
  canReplaceCredentials: false,
  canForgetSetup: false,
  health: {
    live: { status: 'not-started' },
    history: { status: 'not-started' },
    updatedAt: 1,
    accessIssue: null,
    validationNotice: null,
    rateLimitDelay: null,
  },
});
const passwordFields = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[type=password]'),
];
const click = (label: string) =>
  act(async () => {
    button(label).click();
  });
const copyPair = () => {
  const [user, app] = passwordFields();
  user!.value = 'xoxp-invented-ui-user';
  app!.value = 'xapp-invented-ui-app';
};
async function showSources(service: Fixture) {
  await act(async () => {
    service.menu?.();
  });
  await click('Sources');
}

test('Slack setup gives three steps, explains permissions, clears the form and shows committed not-started rows', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: copy },
  });
  let current: Source | undefined;
  let finish!: (response: Response) => void;
  let submissions = 0;
  service.sources = (url, init) => {
    if (url.pathname.endsWith('/setup')) return json(slackGuide);
    if (url.pathname.endsWith('/tokens')) {
      expect(JSON.parse(String(init.body))).toEqual({
        userToken: 'xoxp-invented-ui-user',
        appToken: 'xapp-invented-ui-app',
      });
      if (++submissions === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      current = slackSource();
      return json({ outcome: 'connected', source: current });
    }
    return json({ sources: current ? [current] : [] });
  };
  try {
    await mount(service, true, cache);
    await showSources(service);
    expect(document.body.textContent).toContain('Add source');
    await click('Slack');
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('Create your Slack app');
    expect(dialog.textContent).toContain('Install it and copy your user token');
    expect(dialog.textContent).toContain('connections:write');
    expect(dialog.textContent).toContain('search:read');
    await click('Open Slack to create app');
    expect(service.openSlack).toHaveBeenCalledOnce();
    await click('Copy manifest');
    expect(copy).toHaveBeenCalledWith(slackGuide.manifest);
    expect(dialog.textContent).toContain('Manifest copied.');
    copyPair();
    await click('Check and save');
    expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
    expect(button('Check and save').matches(':disabled')).toBe(true);
    expect(dialog.textContent).toContain('Checking Slack access');
    await act(async () => {
      finish(
        json({
          outcome: 'needs-attention',
          issue: {
            code: 'missing-scopes',
            credentialRole: 'user',
            missingScopes: ['search:read'],
          },
        }),
      );
    });
    expect(dialog.textContent).toContain(
      'reinstall the app with the current manifest (missing: search:read)',
    );
    expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
    copyPair();
    await click('Check and save');
    expect(dialog.textContent).toContain('Connected as Priya in Acme');
    expect(
      [...dialog.querySelectorAll('dd')].map((el) => el.textContent),
    ).toEqual(['Not started', 'Not started']);
    expect(passwordFields()).toEqual([]);
    expect(
      JSON.stringify(
        cache
          .getQueryCache()
          .getAll()
          .map((key) => key.state.data),
      ),
    ).not.toMatch(/xapp-|xoxp-/);
    expect(cache.getMutationCache().getAll()).toEqual([]);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('Settings clears an abandoned or offline setup and retries an uncertain submit only after refreshing', async () => {
  const service = new Fixture();
  const sequence: string[] = [];
  let attempts = 0;
  service.sources = (url, init) => {
    if (url.pathname.endsWith('/setup')) return json(slackGuide);
    if (url.pathname.endsWith('/tokens')) {
      sequence.push(new Headers(init.headers).get('idempotency-key')!);
      if (++attempts === 1) throw new Error('lost result');
      return json({
        outcome: 'check-deferred',
        notice: { code: 'slack-unreachable' },
      });
    }
    sequence.push('list');
    return json({ sources: [] });
  };
  await mount(service);
  await showSources(service);
  await click('Slack');
  copyPair();
  await click('Back to Sources');
  await click('Slack');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
  copyPair();
  await click('Check and save');
  expect(sequence.at(-1)).toBe('list');
  expect(document.body.textContent).toContain('Re-enter the same pair');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
  copyPair();
  await click('Retry check');
  expect(document.body.textContent).toContain(
    "Couldn't check Slack access. Please try again.",
  );
  expect(sequence.filter((item) => item !== 'list')).toEqual([
    sequence[1],
    sequence[1],
  ]);
  copyPair();
  await act(async () => {
    service.power?.('will-sleep');
  });
  expect(passwordFields()).toEqual([]);
  expect(document.body.textContent).toContain(
    'Local Accomplice service is unavailable',
  );
  await act(async () => {
    service.power?.('did-wake');
  });
  await tick();
  await click('Slack');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
});

test('refreshes independent coverage, rate delay and revocation, confirms disconnect and forget', async () => {
  const service = new Fixture();
  let source: Source | undefined = slackSource();
  let postCount = 0;
  service.sources = (url, init) => {
    if (init.method === 'POST') postCount++;
    if (url.pathname.endsWith('/recheck')) {
      source!.health.validationNotice = {
        code: 'slack-unreachable',
        retryAt: Date.now() + 10_000,
      };
      source!.health.rateLimitDelay = {
        retryAt: Date.now() + 10_000,
        reason: 'Slack limited access checks.',
      };
      return json({ source });
    }
    if (url.pathname.endsWith('/disconnect')) {
      source = {
        ...slackSource(),
        status: 'disconnected',
        canForgetSetup: false,
      };
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/forget-setup')) {
      source = undefined;
      return new Response(null, { status: 204 });
    }
    return json({ sources: source ? [source] : [] });
  };
  await mount(service);
  await showSources(service);
  const dialog = document.querySelector('[role=dialog]')!;
  source.health.live = { status: 'current', since: 1 };
  source.health.history = {
    status: 'loading',
    completed: 4,
    total: 5,
    unit: 'channels',
    oldestCoveredAt: 1,
  };
  await tick(5000);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain('Loading: 4 of 5 channels');
  expect(dialog.textContent).toContain('Oldest covered point');
  await click('Recheck');
  expect(dialog.textContent).toContain('Next check:');
  expect(dialog.textContent).toContain('Loading: 4 of 5 channels');
  expect(button('Replace credentials')).toBeUndefined();
  expect(button('Recheck').disabled).toBe(true);
  source.health.rateLimitDelay = null;
  source.health.validationNotice = { code: 'slack-unreachable' };
  source.health.history = {
    status: 'limited',
    limits: [
      {
        changeKind: 'edits',
        description: 'Overnight edits could not be recovered.',
      },
    ],
  };
  await tick(10_000);
  expect(dialog.textContent).toContain('Couldn’t check Slack access');
  expect(dialog.textContent).toContain(
    'Overnight edits could not be recovered.',
  );
  expect(button('Replace credentials')).toBeUndefined();
  source.health.live = {
    status: 'needs-attention',
    reason: 'access expired',
    action: 'Reinstall the Slack app.',
  };
  source.health.accessIssue = { code: 'token-revoked' };
  source.canReplaceCredentials = true;
  await tick(5000);
  expect(dialog.textContent).toContain('Needs your attention: access expired');
  expect(button('Replace credentials')).toBeDefined();
  await click('Disconnect');
  expect(dialog.textContent).toContain('Your Slack app stays installed');
  await click('Cancel');
  expect(postCount).toBe(1);
  await click('Disconnect');
  await click('Confirm disconnect');
  expect(dialog.textContent).toContain('Disconnected: Priya in Acme');
  expect(button('Forget setup')).toBeUndefined();
  source!.canForgetSetup = true;
  await tick(5000);
  await click('Forget setup');
  expect(dialog.textContent).toContain('set up another Slack account');
  await click('Cancel');
  expect(postCount).toBe(2);
  await click('Forget setup');
  await click('Confirm forget setup');
  expect(dialog.textContent).toContain('Add source');
  await click('Done');
  const reads = () =>
    service.calls.filter(({ url }) => url.pathname.startsWith('/v1/sources'))
      .length;
  const before = reads();
  await tick(5000);
  expect(reads()).toBe(before);
});

test('shows scoped Slack history, separates rate waits, and does not claim live coverage', async () => {
  const service = new Fixture();
  const row = slackSource();
  row.health.live = { status: 'not-started' };
  row.health.history = {
    status: 'loading',
    completed: 0,
    unit: 'places',
    oldestCoveredAt: null,
  };
  row.health.rateLimitDelay = {
    retryAt: Date.now() + 7000,
    reason: 'Slack limited how often history can be read.',
  };
  service.sources = () => json({ sources: [row] });
  await mount(service);
  await showSources(service);
  const dialog = document.querySelector('[role=dialog]')!;
  expect(dialog.textContent).toContain('Loading: 0 places');
  expect(dialog.textContent).toContain(
    'Slack limited how often history can be read.',
  );
  expect(dialog.textContent).not.toContain('Live since');
  row.health.history = {
    status: 'complete',
    period: { from: 1000, to: 20_000 },
  };
  await tick(7000);
  expect(dialog.textContent).toContain('Complete from');
  expect(dialog.textContent).toContain(
    'Places found during initial Slack setup',
  );
  expect(dialog.textContent).toContain(
    'Places added later and replies Slack does not surface in history are not included.',
  );
  expect(dialog.textContent).not.toContain(
    'Slack limited how often history can be read.',
  );
  row.health.history = {
    status: 'limited',
    limits: [
      {
        period: { from: 1000, to: 2000 },
        description: 'Slack does not provide this history.',
      },
      {
        period: { from: 2000, to: 3000 },
        description:
          'Accomplice could not finish reading this history after retrying.',
      },
    ],
  };
  await tick(5000);
  expect(dialog.textContent).toContain('Limited');
  expect(dialog.textContent).toContain('Slack does not provide this history.');
  expect(dialog.textContent).toContain(
    'Accomplice could not finish reading this history after retrying.',
  );
  expect(dialog.textContent).toContain(
    'Places found during initial Slack setup',
  );
  expect(dialog.textContent).not.toContain('Live since');
});

test('Sources separates a new Slack place check, the global hold, and settled limits', async () => {
  const service = new Fixture();
  const source = slackSource();
  source.health.live = { status: 'current', since: 1 };
  service.sources = () => json({ sources: [source] });
  await mount(service);
  await showSources(service);
  const dialog = document.querySelector('[role=dialog]')!;
  source.health.conversationCheckPending = true;
  await tick(5000);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain(
    'Checking access to new Slack conversations.',
  );
  source.health.accessCheckPending = true;
  source.health.live = { status: 'behind', reason: 'catching up' };
  await tick(5000);
  expect(dialog.textContent).toContain(
    'Slack results are temporarily hidden while we check access.',
  );
  expect(dialog.textContent).not.toContain(
    'Checking access to new Slack conversations.',
  );
  delete source.health.accessCheckPending;
  delete source.health.conversationCheckPending;
  source.health.live = { status: 'current', since: 20_000 };
  source.health.coverageLimits = [
    {
      kind: 'older-thread-replies',
      period: { from: 1, to: 20_000 },
      description: 'Replies to older threads may be missing from this period.',
    },
  ];
  await tick(5000);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain(
    'Replies to older threads may be missing from this period.',
  );
  expect(dialog.textContent).not.toContain(
    'Slack results are temporarily hidden',
  );
});
