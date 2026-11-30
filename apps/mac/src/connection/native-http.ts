import { fetch as pluginFetch } from '@tauri-apps/plugin-http';

export const nativeHttpFetch: typeof globalThis.fetch = async (input, init) => {
  const signal =
    init?.signal ?? (input instanceof Request ? input.signal : null);
  signal?.throwIfAborted();

  // The pinned plugin edits its options and can attach listeners for both the
  // request and the response to one signal. Give it request-local ownership.
  const options = init && {
    ...init,
    ...(init.headers ? { headers: new Headers(init.headers) } : {}),
  };
  if (!signal) return pluginFetch(input, options);

  const lifetime = new AbortController();
  const abort = () => lifetime.abort(signal.reason);
  const detach = () => signal.removeEventListener('abort', abort);
  signal.addEventListener('abort', abort, { once: true });

  try {
    const response = await pluginFetch(input, {
      ...options,
      signal: lifetime.signal,
    });
    if (signal.aborted) {
      // Headers can win the native abort race before the plugin attaches its
      // body listener. Explicitly release that response.
      await response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
    }
    if (!response.body) {
      detach();
      return response;
    }

    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) {
              detach();
              controller.close();
            } else {
              controller.enqueue(chunk.value);
            }
          } catch (error) {
            detach();
            // A rejected pull alone would leave the plugin response open
            // if this adapter detected the abort before the plugin did.
            void reader.cancel().catch(() => undefined);
            signal.throwIfAborted();
            throw error;
          }
        },
        async cancel(reason) {
          detach();
          await reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    const result = new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    // Like the plugin, preserve the fetched URL on constructed responses.
    Object.defineProperty(result, 'url', { value: response.url });
    return result;
  } catch (error) {
    detach();
    signal.throwIfAborted();
    throw error;
  }
};
