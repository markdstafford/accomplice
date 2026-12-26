import { afterEach, expect, test, vi } from 'vitest';
import { nativeHttpFetch } from './native-http.js';

const url = 'http://127.0.0.1:43129/v1/stream';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

function bridge() {
  const headers = {
    status: 200,
    statusText: 'OK',
    url,
    headers: [['content-type', 'text/event-stream']],
    rid: 2,
  };
  const send = vi.fn(async () => headers);
  const read = vi.fn<() => Promise<Uint8Array>>();
  const invoke = vi.fn<
    (command: string, args: unknown, options?: unknown) => Promise<unknown>
  >(async (command) => {
    switch (command) {
      case 'plugin:http|fetch':
        return 1;
      case 'plugin:http|fetch_send':
        return send();
      case 'plugin:http|fetch_read_body':
        return read();
      case 'plugin:http|fetch_cancel':
      case 'plugin:http|fetch_cancel_body':
        return;
      default:
        throw new Error('Unexpected IPC command');
    }
  });
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  return { invoke, read, send, headers };
}

afterEach(() => vi.unstubAllGlobals());

test('sends the method, body and SDK headers through native HTTP and preserves the response status', async () => {
  const { invoke, send } = bridge();
  send.mockResolvedValueOnce({
    status: 204,
    statusText: 'No Content',
    headers: [],
    rid: 2,
    url,
  });
  const body = '{"synthetic":true}';
  const response = await nativeHttpFetch(url, {
    method: 'PUT',
    body,
    headers: {
      Authorization: 'Bearer synthetic',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'synthetic-action',
    },
  });
  const [, args, options] = invoke.mock.calls[0]!;
  const { headers } = options as { headers: { 'client-config': string } };
  expect(JSON.parse(decodeURIComponent(headers['client-config']))).toEqual({
    method: 'PUT',
    url,
    headers: [
      ['authorization', 'Bearer synthetic'],
      ['content-type', 'application/json'],
      ['idempotency-key', 'synthetic-action'],
    ],
  });
  expect(new TextDecoder().decode(args as Uint8Array)).toBe(body);
  expect(response.status).toBe(204);
  expect(response.url).toBe(url);
  expect(response.body).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    'plugin:http|fetch_cancel_body',
    { rid: 2 },
    undefined,
  );
});

test('an already aborted request does not invoke the plugin', async () => {
  const { invoke } = bridge();
  await expect(
    nativeHttpFetch(url, { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).not.toHaveBeenCalled();
});

test('abort before headers cancels the native request even if headers win the race', async () => {
  const { invoke, send, read, headers } = bridge();
  const pending = deferred<typeof headers>();
  send.mockReturnValueOnce(pending.promise);
  read.mockReturnValue(new Promise(() => {}));
  const abort = new AbortController();
  const result = nativeHttpFetch(url, { signal: abort.signal });
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  abort.abort();
  expect(invoke).toHaveBeenCalledWith(
    'plugin:http|fetch_cancel',
    { rid: 1 },
    undefined,
  );
  pending.resolve(headers);
  await rejected;
  expect(invoke).toHaveBeenCalledWith(
    'plugin:http|fetch_cancel_body',
    { rid: 2 },
    undefined,
  );
});

test('reads a frame before EOF and abort terminates a pending body read', async () => {
  const { invoke, read } = bridge();
  const frame = new TextEncoder().encode('data: synthetic\n\n');
  read.mockResolvedValueOnce(new Uint8Array([...frame, 0]));
  const pending = deferred<Uint8Array>();
  read.mockReturnValueOnce(pending.promise);
  const abort = new AbortController();
  const response = await nativeHttpFetch(url, { signal: abort.signal });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const reader = response.body!.getReader();
  expect(await reader.read()).toEqual({ value: frame, done: false });
  const rejected = expect(reader.read()).rejects.toMatchObject({
    name: 'AbortError',
  });
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  abort.abort();
  await rejected;
  expect(invoke).toHaveBeenCalledWith(
    'plugin:http|fetch_cancel_body',
    { rid: 2 },
    undefined,
  );
  pending.reject('Request canceled');
});

test('a completed read detaches its caller abort signal without cancelling other responses', async () => {
  const { invoke, read } = bridge();
  read.mockResolvedValueOnce(new Uint8Array([1]));
  const abort = new AbortController();
  const response = await nativeHttpFetch(url, { signal: abort.signal });
  expect(await response.text()).toBe('');
  abort.abort();
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    'plugin:http|fetch',
    'plugin:http|fetch_send',
    'plugin:http|fetch_read_body',
  ]);
});

test('reads a full bounded emoji batch through the unchanged native HTTP bridge', async () => {
  const { invoke, send, read } = bridge();
  const { createClient } = await import('@accomplice/sdk');
  const endpoint =
    'http://127.0.0.1:43129/v1/items/r-test/preview/emoji?view=local-all';
  const entries = Array.from({ length: 4 }, (_, index) => ({
    messageId: 'message-' + index,
    emojiId: 'emoji-' + index,
    version: index + 1,
  }));
  const originalBase64 = Buffer.alloc(128 * 1024, 37).toString('base64');
  const reply = {
    pictures: entries.map((entry) => ({
      ...entry,
      mediaType: 'image/png',
      originalBase64,
    })),
  };
  const encoded = new TextEncoder().encode(JSON.stringify(reply));
  send.mockResolvedValueOnce({
    status: 200,
    statusText: 'OK',
    url: endpoint,
    rid: 2,
    headers: [
      ['content-type', 'application/json'],
      ['cache-control', 'no-store'],
    ],
  });
  let offset = 0;
  read.mockImplementation(async () => {
    if (offset === encoded.length) return new Uint8Array([1]);
    const next = Math.min(offset + 64 * 1024, encoded.length);
    const chunk = new Uint8Array(next - offset + 1);
    chunk.set(encoded.subarray(offset, next));
    offset = next;
    return chunk;
  });
  const client = createClient({
    baseUrl: 'http://127.0.0.1:43129',
    secret: 'fixture',
    fetch: nativeHttpFetch,
  });
  expect(
    await client.readPreviewEmoji({
      params: { id: 'r-test' },
      query: { view: 'local-all' },
      body: { entries },
      signal: new AbortController().signal,
    }),
  ).toEqual(reply);
  const [, body, options] = invoke.mock.calls[0]!;
  const { headers } = options as { headers: { 'client-config': string } };
  expect(
    JSON.parse(decodeURIComponent(headers['client-config'])),
  ).toMatchObject({
    method: 'POST',
    url: endpoint,
    headers: expect.arrayContaining([['authorization', 'Bearer fixture']]),
  });
  expect(JSON.parse(new TextDecoder().decode(body as Uint8Array))).toEqual({
    entries,
  });
  expect(read.mock.calls.length).toBeGreaterThan(1);
});
