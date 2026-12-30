// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { caught, origin, secret } from './app.test-support.js';

vi.mock('react-dom/client', async (original) => {
  const client = await original<typeof import('react-dom/client')>();
  return { ...client, createRoot: vi.fn(client.createRoot) };
});

test('the normal entry sends SDK health, snapshot and stream requests through the plugin IPC', async () => {
  const urls = new Map<number, string>();
  const sent = new Set<number>();
  const body = (text: string) =>
    new Uint8Array([...new TextEncoder().encode(text), 0]);
  const invoke = vi.fn(
    async (
      command: string,
      args?: { rid: number },
      options?: { headers: { 'client-config': string } },
    ) => {
      if (command === 'background_status') return 'development';
      if (command === 'connection_info') return { baseUrl: origin, secret };
      if (command === 'plugin:http|fetch') {
        const config = JSON.parse(
          decodeURIComponent(options!.headers['client-config']),
        );
        expect(config.method).toBe('GET');
        expect(config.headers).toContainEqual([
          'authorization',
          `Bearer ${secret}`,
        ]);
        const rid = urls.size + 1;
        urls.set(rid, config.url);
        return rid;
      }
      if (command === 'plugin:http|fetch_send') {
        const url = urls.get(args!.rid)!;
        return {
          status: 200,
          statusText: 'OK',
          url,
          rid: args!.rid,
          headers: [
            [
              'content-type',
              url.includes('/v1/stream')
                ? 'text/event-stream'
                : 'application/json',
            ],
          ],
        };
      }
      if (command === 'plugin:http|fetch_read_body') {
        const path = new URL(urls.get(args!.rid)!).pathname;
        if (sent.has(args!.rid)) {
          if (path === '/v1/stream') return new Promise(() => {});
          return new Uint8Array([1]);
        }
        sent.add(args!.rid);
        if (path === '/v1/stream')
          return body(`data: ${JSON.stringify(caught(1, 'initial'))}\n\n`);
        if (path === '/v1/views/local-todo/snapshot') {
          return body(
            JSON.stringify({
              viewId: 'local-todo',
              count: 1,
              marker: 'initial',
              items: [
                {
                  itemRef: { kind: 'conversation', id: 'synthetic' },
                  occurrenceId: 'synthetic',
                  fields: { title: 'Synthetic row' },
                },
              ],
            }),
          );
        }
        if (path === '/v1/settings')
          return body(JSON.stringify({ openDwellThresholdMs: 500 }));
        if (path === '/v1/config/ui')
          return body(JSON.stringify({ namespace: 'ui', records: [] }));
        if (path === '/health')
          return body(
            JSON.stringify({
              status: 'ready',
              database: 'ok',
              version: '0.0.0',
              contractVersion: 1,
            }),
          );
      }
      if (
        command === 'plugin:http|fetch_cancel_body' ||
        command === 'plugin:http|fetch_cancel'
      )
        return;
      throw new Error('Unexpected IPC command');
    },
  );
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  vi.stubGlobal('__TAURI__', {
    core: { invoke },
    event: { listen: async () => vi.fn() },
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  const browserFetch = vi.fn();
  vi.stubGlobal('fetch', browserFetch);
  document.body.innerHTML = '<div id="root"></div>';
  try {
    await act(async () => {
      await import('./main.js');
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(document.querySelector('[role="option"]')?.textContent).toBe(
        'Synthetic row',
      );
    });
    const requests = [...urls.values()].map((url) => new URL(url));
    expect(
      requests
        .map(({ pathname }) => pathname)
        .filter((path) =>
          [
            '/health',
            '/v1/views/local-todo/snapshot',
            '/v1/stream',
            '/v1/settings',
          ].includes(path),
        ),
    ).toEqual([
      '/health',
      '/v1/views/local-todo/snapshot',
      '/v1/stream',
      '/v1/settings',
    ]);
    const stream = requests.find(({ pathname }) => pathname === '/v1/stream')!;
    expect(Object.fromEntries(stream.searchParams)).toEqual({
      views: 'local-todo',
      after: 'initial',
    });
    expect(browserFetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      vi.mocked(createRoot).mock.results[0]?.value.unmount();
    });
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  }
  const stream = [...urls].find(([, url]) => url.includes('/v1/stream'));
  expect(invoke).toHaveBeenCalledWith(
    'plugin:http|fetch_cancel_body',
    { rid: stream![0] },
    undefined,
  );
});
