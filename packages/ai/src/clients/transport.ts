import { request as directRequest } from 'node:http';
import { Readable } from 'node:stream';
import { normalizeEndpoint, type Destination, type Reason } from '../config.js';

export type AiFetch = typeof globalThis.fetch;
export class ProviderFailure extends Error {
  constructor(
    readonly reason: Reason,
    readonly retryAfterMs?: number,
    readonly configuration = false,
  ) {
    super(reason);
  }
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function explicitRejection(error: object, model?: string): Reason | undefined {
  // The OpenAI SDK exposes code/param; the Anthropic SDK keeps the response
  // envelope on error.error. Only exact codes and known static options count.
  const outer = record(error);
  const payload = record(outer.error);
  const inner = record(payload.error ?? payload);
  const code = inner.code ?? outer.code ?? inner.type ?? outer.type;
  if (
    code === 'model_not_found' ||
    code === 'model_not_available' ||
    code === 'unknown_model' ||
    code === 'invalid_model' ||
    (code === 'not_found_error' && model && inner.message === 'model: ' + model)
  )
    return 'model-unavailable';
  if (
    code === 'invalid_api_key' ||
    code === 'authentication_error' ||
    code === 'permission_error'
  )
    return 'unauthorized';
  const parameter = inner.param ?? outer.param;
  const unsupported =
    code === 'unsupported_parameter' || code === 'unsupported_value';
  const explicitParameterError =
    unsupported || code === 'invalid_parameter' || code === 'invalid_value';
  if (parameter === 'model' && explicitParameterError)
    return 'model-unavailable';
  if (
    typeof parameter === 'string' &&
    explicitParameterError &&
    [
      'reasoning_effort',
      'effort',
      'output_config.effort',
      'thinking',
      'thinking.type',
      'dimensions',
    ].includes(parameter)
  )
    return 'invalid-settings';
  // A token limit can be rejected because of this particular prompt's size.
  if (
    unsupported &&
    (parameter === 'max_tokens' || parameter === 'max_completion_tokens')
  )
    return 'invalid-settings';
}
export function safeFailure(
  error: unknown,
  check = false,
  model?: string,
): ProviderFailure {
  if (error instanceof ProviderFailure) return error;
  if (error && typeof error === 'object' && 'status' in error) {
    if (error.status === 401 || error.status === 403)
      return new ProviderFailure('unauthorized', undefined, true);
    if (
      !check &&
      (error.status === 400 || error.status === 404 || error.status === 422)
    ) {
      const reason = explicitRejection(error, model);
      if (reason) return new ProviderFailure(reason, undefined, true);
      // A rejected prompt, response schema, or other request does not say
      // whether the same revision can handle a different request.
      if (error.status !== 404) return new ProviderFailure('invalid-settings');
    }
    if (error.status === 429) {
      const value =
        'headers' in error && error.headers instanceof Headers
          ? error.headers.get('retry-after')
          : null;
      const seconds = Number(value);
      const delay =
        value === null
          ? 1000
          : Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(value) - Date.now();
      return new ProviderFailure(
        'unreachable',
        Math.min(60_000, Math.max(0, Number.isFinite(delay) ? delay : 1000)),
      );
    }
  }
  return new ProviderFailure('unreachable');
}
const noProxy: AiFetch = async (input, init) => {
  const request = new Request(input, init);
  const body = request.body && Buffer.from(await request.arrayBuffer());
  return new Promise<Response>((resolve, reject) => {
    const outgoing = directRequest(
      request.url,
      {
        agent: false,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        signal: request.signal,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        const headers = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          headers.append(incoming.rawHeaders[i]!, incoming.rawHeaders[i + 1]!);
        if ([204, 205, 304].includes(status)) incoming.resume();
        resolve(
          new Response(
            [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming),
            { status, headers },
          ),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end(body ?? undefined);
  });
};
export function secureFetch(
  destination: Destination,
  fetchPort?: AiFetch,
): AiFetch {
  const normalized = normalizeEndpoint({ name: 'transport', ...destination });
  const base = new URL(normalized.baseAddress);
  const send =
    fetchPort ?? (normalized.allowInsecureLoopback ? noProxy : fetch);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== base.origin || url.username || url.password)
      throw new ProviderFailure('unreachable');
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.delete('cookie');
    if (normalized.allowInsecureLoopback) {
      headers.delete('authorization');
      headers.delete('x-api-key');
      headers.delete('proxy-authorization');
    }
    const response = await send(input, {
      ...init,
      headers,
      credentials: 'omit',
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new ProviderFailure('unreachable');
    }
    return response;
  };
}
