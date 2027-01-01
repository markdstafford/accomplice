/// <reference lib="es2024.promise" />
import {
  conversationPreferenceDefaults,
  conversationPreferenceKeys,
  servicePreferenceDefaults,
  servicePreferenceKeys,
  marker,
  type StreamEvent,
} from '@accomplice/contract';
import { expect, test, vi } from 'vitest';
import {
  ApiError,
  createClient,
  InvalidReplyError,
  viewCheckpointIncludes,
} from './index.js';
import type { ViewStreamState } from './stream.js';

const base = 'http://127.0.0.1:1234';
const start = marker.parse('position-40');
const end = marker.parse('position-42');
const snapshot = { viewId: 'fixture', items: [], count: 0, marker: end };
const encode = (event: StreamEvent) =>
  new TextEncoder().encode(`data: ${JSON.stringify(event)}\r\n\r\n`);
const json = (value: unknown, status = 200) => Response.json(value, { status });
const error = (code: string, status: number) =>
  json({ error: { code, message: 'ignored message' } }, status);
const caught = { type: 'caught-up', position: 42, marker: end } as const;
const flush = () => vi.advanceTimersByTimeAsync(0);
function sse(source: {
  start?: (controller: ReadableStreamDefaultController<Uint8Array>) => void;
}) {
  return new Response(new ReadableStream(source), {
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

test('view settings accept a legacy reply and save an explicit zero fold', async () => {
  const legacy = {
    id: 'local-all',
    ownerId: 'local',
    itemKind: 'conversation',
    name: 'All',
    sort: [],
    rowProperties: ['title'],
    pinnedPreviewProperties: ['state'],
    pinned: false,
    shipped: true,
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      json({
        views: [
          {
            key: 'all',
            definition: legacy,
            catalog: [],
            counts: { unread: 0, total: 0 },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(json({ ...legacy, previewFold: 0 }));
  const client = createClient({ baseUrl: base, secret: 'synthetic', fetch });
  expect((await client.listViews()).views[0]?.definition).toEqual(legacy);
  const body = { pinnedPreviewProperties: ['state'], previewFold: 0 };
  expect(
    await client.patchView({ params: { viewId: legacy.id }, body }),
  ).toEqual({ ...legacy, previewFold: 0 });
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual(body);
});

test('REST retries ambiguous failures with one identity and content, validates replies and reports known errors', async () => {
  vi.useFakeTimers();
  try {
    const response = {
      namespace: 'dev.test',
      key: 'k',
      value: { enabled: true },
      revision: 1,
      updatedAtMs: 2,
    };
    const fetched = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(error('idempotency_in_progress', 409))
      .mockResolvedValueOnce(error('storage_unavailable', 503))
      .mockResolvedValueOnce(json({ ...response, extra: 2 }))
      .mockResolvedValueOnce(error('idempotency_key_reused', 409))
      .mockResolvedValueOnce(json({ ...response, revision: 0 }));
    const client = createClient({
      baseUrl: base,
      secret: 'synthetic',
      fetch: fetched,
    });
    const params = { namespace: 'dev.test', key: 'k' };
    const body = { value: { enabled: true } };
    const operation = client.putConfig({ params, body });
    await vi.runAllTimersAsync();
    expect(await operation).toEqual(response);
    expect(fetched.mock.calls).toHaveLength(4);
    for (const [url, init] of fetched.mock.calls) {
      expect(url).toBe(`${base}/v1/config/dev.test/k`);
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer synthetic');
      expect(headers.get('idempotency-key')).toBe(
        new Headers(fetched.mock.calls[0]![1]?.headers).get('idempotency-key'),
      );
      expect(headers.get('idempotency-key')).toMatch(/^[\w-]+$/);
      expect(init?.body).toBe(JSON.stringify(body));
    }
    await expect(
      client.putConfig({ params, body, identity: 'known' }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'idempotency_key_reused',
    } satisfies Partial<ApiError>);
    await expect(client.putConfig({ params, body })).rejects.toBeInstanceOf(
      InvalidReplyError,
    );
    expect(fetched.mock.calls).toHaveLength(6);
  } finally {
    vi.useRealTimers();
  }
});

const settingsWrites = {
  ...conversationPreferenceDefaults,
  ...servicePreferenceDefaults,
};
test.each([...conversationPreferenceKeys, ...servicePreferenceKeys])(
  'returns an ambiguous %s write to Settings without an automatic replay',
  async (key) => {
    vi.useFakeTimers();
    try {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValue(new Error('lost reply'));
      const client = createClient({
        baseUrl: base,
        secret: 'synthetic',
        fetch,
      });
      const rejected = expect(
        client.putConfig({
          params: { namespace: 'ui', key },
          body: { value: settingsWrites[key] },
          identity: 'settings-edit',
        }),
      ).rejects.toMatchObject({ name: 'TransportError' });
      await vi.runAllTimersAsync();
      await rejected;
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

test('serially applies split UTF-8 frames, reconnecting from the old marker after a partial batch', async () => {
  vi.useFakeTimers();
  try {
    const withdrawal = {
      type: 'withdrawn',
      position: 42,
      early: true,
      itemRefs: [{ kind: 'item', id: 'two' }],
    } as const;
    const property = {
      type: 'property',
      position: 41,
      itemRef: { kind: 'item', id: 'one' },
      fields: { preview: '👋' },
    } as const;
    const withdrawn = encode({
      ...withdrawal,
      itemRefs: [...withdrawal.itemRefs],
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        sse({
          start(c) {
            c.enqueue(withdrawn);
            c.close();
          },
        }),
      )
      .mockResolvedValueOnce(
        sse({
          start(c) {
            c.enqueue(withdrawn);
            for (const byte of encode(property))
              c.enqueue(new Uint8Array([byte]));
            c.enqueue(encode(caught));
          },
        }),
      );
    const applied: [string, string | undefined][] = [];
    const states: string[] = [];
    const client = createClient({ baseUrl: base, secret: 'synthetic', fetch });
    const handle = client.openViewStream({
      views: ['fixture'],
      marker: start,
      onEvent(event) {
        applied.push([event.type, handle.marker]);
        if (event.type === 'property') expect(event.fields.preview).toBe('👋');
      },
      onState(state) {
        states.push(state.status);
      },
    });
    await flush();
    expect(handle.marker).toBe(start);
    await vi.advanceTimersByTimeAsync(100);
    expect(applied).toEqual(
      ['withdrawn', 'withdrawn', 'property', 'caught-up'].map((name) => [
        name,
        start,
      ]),
    );
    expect(handle.marker).toBe(end);
    expect(states).toEqual([
      'connecting',
      'reconciling',
      'connecting',
      'reconciling',
      'live',
    ]);
    expect(
      fetch.mock.calls.map(([url]) =>
        new URL(String(url)).searchParams.get('after'),
      ),
    ).toEqual([start, start]);
    handle.close();
    await handle.completion;
  } finally {
    vi.useRealTimers();
  }
});

const removal = (id: string, position: number) => ({
  type: 'withdrawn' as const,
  position,
  early: true,
  itemRefs: [{ kind: 'item', id }],
});

test('applies removals that arrive together before anything can redraw', async () => {
  const turns: number[] = [];
  const applied: [string, number][] = [];
  let turn = 0;
  const reply = [removal('one', 7), removal('two', 5), removal('three', 9)]
    .map((event) => new TextDecoder().decode(encode(event)))
    .join('');
  const client = createClient({
    baseUrl: base,
    secret: 'synthetic',
    fetch: () =>
      Promise.resolve(
        sse({
          start(c) {
            c.enqueue(new TextEncoder().encode(reply));
            c.enqueue(encode(caught));
          },
        }),
      ),
  });
  const done = Promise.withResolvers<void>();
  const handle = client.openViewStream({
    views: ['fixture'],
    marker: start,
    onEvent(event) {
      turns.push(turn);
      // Runs as soon as this callback's turn ends, as a redraw would.
      queueMicrotask(() => turn++);
      if (event.type === 'withdrawn')
        applied.push([event.itemRefs[0]!.id, event.position]);
      if (event.type === 'caught-up') done.resolve();
    },
    onState() {},
  });
  await done.promise;
  expect(applied).toEqual([
    ['one', 7],
    ['two', 5],
    ['three', 9],
  ]);
  expect(turns.slice(0, 3)).toEqual([0, 0, 0]);
  expect(turns[3]).toBeGreaterThan(0);
  handle.close();
  await handle.completion;
});

test('waits for each removal when the consumer is asynchronous', async () => {
  const log: string[] = [];
  const reply = [removal('one', 5), removal('two', 7)]
    .map((event) => new TextDecoder().decode(encode(event)))
    .join('');
  const client = createClient({
    baseUrl: base,
    secret: 'synthetic',
    fetch: () =>
      Promise.resolve(
        sse({
          start(c) {
            c.enqueue(new TextEncoder().encode(reply));
            c.enqueue(encode(caught));
          },
        }),
      ),
  });
  const done = Promise.withResolvers<void>();
  const handle = client.openViewStream({
    views: ['fixture'],
    marker: start,
    async onEvent(event) {
      if (event.type === 'caught-up') return done.resolve();
      if (event.type !== 'withdrawn') return;
      const { id } = event.itemRefs[0]!;
      log.push('start ' + id);
      await Promise.resolve();
      log.push('end ' + id);
    },
    onState() {},
  });
  await done.promise;
  expect(log).toEqual(['start one', 'end one', 'start two', 'end two']);
  handle.close();
  await handle.completion;
});

test('applies the removals that arrived before an invalid frame', async () => {
  const applied: string[] = [];
  const client = createClient({
    baseUrl: base,
    secret: 'synthetic',
    fetch: () =>
      Promise.resolve(
        sse({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(
                new TextDecoder().decode(encode(removal('one', 5))) +
                  'data: {"type":"unknown"}\n\n',
              ),
            );
          },
        }),
      ),
  });
  const handle = client.openViewStream({
    views: ['fixture'],
    marker: start,
    onEvent(event) {
      if (event.type === 'withdrawn') applied.push(event.itemRefs[0]!.id);
    },
    onState() {},
  });
  await expect(handle.completion).rejects.toBeInstanceOf(InvalidReplyError);
  expect(applied).toEqual(['one']);
});

test.each([false, true])(
  'waits before accepting replacement snapshot (reject = %s)',
  async (reject) => {
    vi.useFakeTimers();
    try {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          sse({
            start(c) {
              c.enqueue(
                encode({
                  type: 'snapshot-required',
                  position: 42,
                  reason: 'too-old',
                }),
              );
              c.close();
            },
          }),
        )
        .mockResolvedValueOnce(json(snapshot))
        .mockResolvedValueOnce(
          sse({
            start(c) {
              c.enqueue(encode(caught));
            },
          }),
        );
      const states: ViewStreamState[] = [];
      const ack = Promise.withResolvers<void>();
      const failed = new Error('installer failed');
      const client = createClient({
        baseUrl: base,
        secret: 'synthetic',
        fetch,
      });
      const handle = client.openViewStream({
        views: ['fixture'],
        marker: start,
        onEvent() {},
        onState(state) {
          states.push(state);
          if ('replacementSnapshot' in state) return ack.promise;
        },
      });
      const terminal = handle.completion.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(100);
      expect(states.at(-1)).toEqual({
        status: 'reconciling',
        heldBack: true,
        replacementSnapshot: snapshot,
      });
      expect(states).toContainEqual({
        status: 'snapshot-required',
        heldBack: true,
        reason: 'too-old',
      });
      expect(handle.marker).toBeUndefined();
      expect(fetch.mock.calls).toHaveLength(2);
      if (reject) {
        ack.reject(failed);
        expect(await terminal).toBe(failed);
        expect(fetch.mock.calls).toHaveLength(2);
        expect(states.at(-1)?.heldBack).toBe(true);
        return;
      }
      ack.resolve();
      await flush();
      expect(handle.marker).toBe(end);
      expect(fetch.mock.calls[2]![0]).toBe(
        `${base}/v1/stream?views=fixture&after=${end}`,
      );
      expect(states.at(-1)).toEqual({ status: 'live', heldBack: false });
      handle.close();
      await terminal;
    } finally {
      vi.useRealTimers();
    }
  },
);

test('decodes grouped snapshots and group edits without advancing the marker early', async () => {
  const checkpoint = (position: number, epoch = 'fixture') =>
    marker.parse(btoa(JSON.stringify([1, epoch, position])).replace(/=+$/, ''));
  expect(viewCheckpointIncludes(checkpoint(40), checkpoint(42))).toBe(false);
  expect(viewCheckpointIncludes(checkpoint(42), checkpoint(42))).toBe(true);
  expect(viewCheckpointIncludes(checkpoint(43), checkpoint(42))).toBe(true);
  expect(viewCheckpointIncludes(checkpoint(43), checkpoint(42, 'old'))).toBe(
    false,
  );
  expect(viewCheckpointIncludes(start, checkpoint(42))).toBe(false);
  const ref = { kind: 'conversation', id: 'synthetic' };
  const group = { id: 'g-launch', label: 'Launch', count: 1, items: [ref] };
  const viewId = 'local-all';
  const record = {
    ...snapshot,
    viewId,
    items: [{ itemRef: ref, fields: {} }],
    count: 1,
    groups: [group],
    marker: start,
  };
  const frame = {
    type: 'view-groups',
    viewId,
    position: 41,
    order: [group.id],
    replacements: [group],
  } satisfies StreamEvent;
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json(record))
    .mockResolvedValueOnce(
      sse({
        start(wire) {
          wire.enqueue(encode(frame));
          wire.enqueue(encode(caught));
        },
      }),
    );
  const client = createClient({ baseUrl: base, secret: 'synthetic', fetch });
  expect(await client.getViewSnapshot({ params: { viewId } })).toEqual(record);
  const events: StreamEvent[] = [];
  const ready = Promise.withResolvers<void>();
  const handle = client.openViewStream({
    views: [viewId],
    marker: start,
    onState: (state) => {
      if (state.status === 'live') ready.resolve();
    },
    onEvent: (event) => {
      expect(handle.marker).toBe(start);
      events.push(event);
    },
  });
  try {
    await Promise.race([ready.promise, handle.completion]);
    expect(events).toEqual([frame, caught]);
    expect(handle.marker).toBe(end);
  } finally {
    handle.close();
    await handle.completion;
  }
});

test('watchdog counts only active wait; valid frames reset it and partial data does not', async () => {
  vi.useFakeTimers();
  try {
    let push!: (data: Uint8Array) => void;
    const server = sse({
      start(c) {
        push = (data) => c.enqueue(data);
      },
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(server)
      .mockResolvedValueOnce(sse({}));
    const applied = Promise.withResolvers<void>();
    const states: string[] = [];
    const handle = createClient({
      baseUrl: base,
      secret: 'synthetic',
      fetch,
    }).openViewStream({
      views: ['fixture'],
      marker: start,
      onState(state) {
        states.push(state.status);
      },
      onEvent() {
        return applied.promise;
      },
    });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(states).toEqual(['connecting', 'reconciling']);
    push(encode({ type: 'heartbeat', position: 41 }));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(fetch.mock.calls).toHaveLength(1);
    applied.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(44_999);
    push(new TextEncoder().encode('data: {'));
    await flush();
    expect(states.at(-1)).toBe('reconciling');
    await vi.advanceTimersByTimeAsync(1);
    expect(states.at(-1)).toBe('connecting');
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch.mock.calls[1]![0]).toBe(
      `${base}/v1/stream?views=fixture&after=${start}`,
    );
    handle.close();
    await handle.completion;
    const closed = [...states];
    await vi.advanceTimersByTimeAsync(90_000);
    expect(states).toEqual(closed);
  } finally {
    vi.useRealTimers();
  }
});

test.each(['PUT', 'DELETE'])(
  'retries secret %s with the original action identity and reply shape',
  async (method) => {
    vi.useFakeTimers();
    try {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValueOnce(new Error('lost reply'))
        .mockResolvedValueOnce(
          method === 'PUT'
            ? json({ name: 'fixture', present: true })
            : new Response(null, { status: 204 }),
        );
      const client = createClient({
        baseUrl: base,
        secret: 'synthetic',
        fetch,
      });
      const params = { name: 'fixture' };
      const identity = 'secret-identity';
      const action =
        method === 'PUT'
          ? client.putSecret({
              params,
              body: { value: 'synthetic-value' },
              identity,
            })
          : client.deleteSecret({ params, identity });
      await vi.runAllTimersAsync();
      expect(await action).toEqual(
        method === 'PUT' ? { name: 'fixture', present: true } : undefined,
      );
      expect(fetch.mock.calls).toHaveLength(2);
      for (const [url, init] of fetch.mock.calls) {
        expect(url).toBe(`${base}/v1/secrets/fixture`);
        expect(init?.method).toBe(method);
        expect(new Headers(init?.headers).get('idempotency-key')).toBe(
          identity,
        );
        expect(init?.body).toBe(
          method === 'PUT'
            ? JSON.stringify({ value: 'synthetic-value' })
            : undefined,
        );
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

test('Slack token submission never retries with retained request bytes', async () => {
  let submissions = 0;
  const client = createClient({
    baseUrl: 'http://127.0.0.1:43127',
    secret: 'fixture',
    fetch: async (_url, init) => {
      submissions++;
      expect(new Headers(init?.headers).get('idempotency-key')).toBe(
        'submit-fixture',
      );
      throw new Error('synthetic uncertain write');
    },
  });
  await expect(
    client.submitSlackTokens({
      identity: 'submit-fixture',
      body: { userToken: 'xoxp-fake', appToken: 'xapp-fake' },
    }),
  ).rejects.toThrow('API transport failed');
  expect(submissions).toBe(1);
});

test('source catalog reads need no request body or action key', async () => {
  const client = createClient({
    baseUrl: base,
    secret: 'fixture',
    fetch: async (input, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).has('idempotency-key')).toBe(false);
      return new URL(String(input)).pathname === '/v1/sources'
        ? json({ sources: [] })
        : json({
            manifest: 'fixture',
            scopeExplanations: [],
            createAppUrl: 'https://api.slack.com/apps',
          });
    },
  });
  expect(await client.listSources()).toEqual({ sources: [] });
  expect(await client.startSlackSetup()).toMatchObject({ manifest: 'fixture' });
});

test('selected embedding progress accepts exact legacy status or a 400 fallback, but not malformed progress', async () => {
  const legacy = {
    download: {
      state: 'retrying',
      bytesReceived: 0,
      totalBytes: 10,
      reason: 'storage',
    },
    serving: null,
    rebuild: null,
    pendingReason: 'no-serving-space',
  };
  const progress = {
    ...legacy,
    download: {
      ...legacy.download,
      bytesPerSecond: null,
      reason: 'insufficient-space',
    },
  };
  const fetched = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(progress))
    .mockResolvedValueOnce(json(legacy))
    .mockResolvedValueOnce(error('invalid_request', 400))
    .mockResolvedValueOnce(json(legacy))
    .mockResolvedValueOnce(error('unauthorized', 401))
    .mockResolvedValueOnce(
      json({
        ...progress,
        download: { ...progress.download, bytesPerSecond: -1 },
      }),
    )
    .mockResolvedValueOnce(json(progress));
  const client = createClient({
    baseUrl: base,
    secret: 'synthetic',
    fetch: fetched,
  });
  const read = () =>
    client.getAiEmbeddingsStatus({ query: { detail: 'progress' } });
  expect(await read()).toEqual(progress);
  expect(await read()).toEqual(legacy);
  expect(await read()).toEqual(legacy);
  expect(new URL(String(fetched.mock.calls[2]?.[0])).search).toBe(
    '?detail=progress',
  );
  expect(new URL(String(fetched.mock.calls[3]?.[0])).search).toBe('');
  await expect(read()).rejects.toMatchObject({ status: 401 });
  await expect(read()).rejects.toBeInstanceOf(InvalidReplyError);
  await expect(client.getAiEmbeddingsStatus()).rejects.toBeInstanceOf(
    InvalidReplyError,
  );
  expect(fetched).toHaveBeenCalledTimes(7);
});

test('Slack background triggers send only the local path and action identity', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(json({ outcome: 'joined' }, 202))
    .mockResolvedValueOnce(json({ outcome: 'checked' }, 202));
  const client = createClient({ baseUrl: base, secret: 'synthetic', fetch });
  await expect(
    client.notifySlackClientOpen({ identity: 'app-open' }),
  ).resolves.toBeUndefined();
  const input = { params: { id: 'local-source' }, identity: 'manual-sync' };
  await expect(client.syncSource(input)).resolves.toEqual({
    outcome: 'joined',
  });
  await expect(client.syncSource(input)).rejects.toBeInstanceOf(
    InvalidReplyError,
  );
  expect(
    fetch.mock.calls.map(([url, options]) => [
      url,
      options?.method,
      options?.body,
      new Headers(options?.headers).get('idempotency-key'),
    ]),
  ).toEqual([
    [base + '/v1/sources/slack/client-open', 'POST', undefined, 'app-open'],
    [base + '/v1/sources/local-source/sync', 'POST', undefined, 'manual-sync'],
    [base + '/v1/sources/local-source/sync', 'POST', undefined, 'manual-sync'],
  ]);
});
