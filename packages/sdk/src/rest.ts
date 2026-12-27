import {
  appearanceKeys,
  conversationPreferenceKeys,
  itemAttention,
  extendedItemAttention,
  type ExtendedItemAttention,
  type ItemAttention,
  aiEmbeddingsStatus,
  aiEmbeddingsProgress,
  type AiEmbeddingsStatus,
  type AiEmbeddingsProgress,
  configKeyParams,
  conversationResponseFor,
  type ConversationSelector,
  type ConversationAsksResponses,
  type ConversationLifecycleResponse,
  type ConversationCombinedResponse,
  idempotencyKey,
  type ConversationGeneratedResponse,
  type ConversationNotFound,
  type ConversationResponse,
  routes,
  validateError,
  type ErrorCode,
  type OperationId,
  type RouteDefinition,
  type RouteInput,
  type RouteOutput,
} from '@accomplice/contract';

export interface ClientOptions {
  baseUrl: string;
  secret: string;
  fetch?: typeof globalThis.fetch;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
  ) {
    super(`API request failed (${status} ${code})`);
    this.name = 'ApiError';
  }
}
export class TransportError extends Error {
  constructor() {
    super('API transport failed');
    this.name = 'TransportError';
  }
}
export class InvalidReplyError extends Error {
  constructor() {
    super('Invalid API reply');
    this.name = 'InvalidReplyError';
  }
}

export function isTemporary(error: unknown): boolean {
  return (
    error instanceof TransportError ||
    (error instanceof ApiError &&
      (error.code === 'storage_unavailable' ||
        error.code === 'starting' ||
        error.code === 'idempotency_in_progress'))
  );
}

export function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

export async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sleep = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  try {
    await (signal ? abortable(sleep, signal) : sleep);
  } finally {
    clearTimeout(timer);
  }
}

type RequestOptions<K extends OperationId> = {
  [
    L in 'params' | 'query' | 'body' as RouteInput<K, L> extends undefined
      ? never
      : L
  ]: RouteInput<K, L>;
} & { signal?: AbortSignal } & ((typeof routes)[K] extends { action: 'receipt' }
    ? { identity?: string }
    : object);

type ReadWithoutInput =
  | 'health'
  | 'listSources'
  | 'startSlackSetup'
  | 'getSettings'
  | 'listViews'
  | 'getOnboarding'
  | 'getSlackSetupProgress'
  | 'getProfile'
  | 'getProfileSuggestions';
type ConversationRequest = Omit<RequestOptions<'getConversation'>, 'query'>;
export type RestClient = {
  getAiEmbeddingsStatus(input?: {
    signal?: AbortSignal;
    query?: { detail?: undefined };
  }): Promise<AiEmbeddingsStatus>;
  getAiEmbeddingsStatus(input: {
    signal?: AbortSignal;
    query: { detail: 'progress' };
  }): Promise<AiEmbeddingsProgress | AiEmbeddingsStatus>;
  getConversation<S extends keyof ConversationAsksResponses>(
    input: ConversationRequest & { query: { properties: S } },
  ): Promise<ConversationAsksResponses[S] | ConversationNotFound>;
  getConversation(
    input: ConversationRequest & { query: { properties: 'lifecycle' } },
  ): Promise<ConversationLifecycleResponse | ConversationNotFound>;
  getConversation(
    input: ConversationRequest & {
      query: { properties: 'generated,lifecycle' };
    },
  ): Promise<ConversationCombinedResponse | ConversationNotFound>;
  getConversation(
    input: ConversationRequest & {
      query: { properties: 'generated' };
    },
  ): Promise<ConversationGeneratedResponse | ConversationNotFound>;
  getConversation(
    input: ConversationRequest & {
      query?: { properties?: undefined };
    },
  ): Promise<ConversationResponse | ConversationNotFound>;
  getConversation(
    input: ConversationRequest & {
      query?: RouteInput<'getConversation', 'query'>;
    },
  ): Promise<
    | ConversationGeneratedResponse
    | ConversationResponse
    | ConversationLifecycleResponse
    | ConversationCombinedResponse
    | ConversationAsksResponses[keyof ConversationAsksResponses]
    | ConversationNotFound
  >;
  getItemAttention(
    input: Omit<RequestOptions<'getItemAttention'>, 'query'> & {
      query?: { includeChoiceState?: undefined };
    },
  ): Promise<ItemAttention>;
  getItemAttention(
    input: RequestOptions<'getItemAttention'> & {
      query: { includeChoiceState: 'true' };
    },
  ): Promise<ExtendedItemAttention>;
  getAttentionPolicy(input?: {
    signal?: AbortSignal;
  }): Promise<RouteOutput<'getAttentionPolicy'>>;
  getAttentionTodo(input?: {
    signal?: AbortSignal;
  }): Promise<RouteOutput<'getAttentionTodo'>>;
  getAiConfiguration(input?: {
    query?: RouteInput<'getAiConfiguration', 'query'>;
    signal?: AbortSignal;
  }): Promise<RouteOutput<'getAiConfiguration'>>;
  listAiConnections(input?: {
    query?: RouteInput<'listAiConnections', 'query'>;
    signal?: AbortSignal;
  }): Promise<RouteOutput<'listAiConnections'>>;
  listParticipants(input?: {
    query?: RouteInput<'listParticipants', 'query'>;
    signal?: AbortSignal;
  }): Promise<RouteOutput<'listParticipants'>>;
} & {
  [
    K in Exclude<
      OperationId,
      | 'stream'
      | ReadWithoutInput
      | 'listParticipants'
      | 'getConversation'
      | 'getAiEmbeddingsStatus'
      | 'getAiConfiguration'
      | 'listAiConnections'
      | 'getItemAttention'
      | 'getAttentionPolicy'
      | 'getAttentionTodo'
    >
  ]: (input: RequestOptions<K>) => Promise<RouteOutput<K>>;
} & {
  [K in ReadWithoutInput]: (
    input?: RequestOptions<K>,
  ) => Promise<RouteOutput<K>>;
};

interface Input {
  params?: unknown;
  query?: unknown;
  body?: unknown;
  identity?: string;
  signal?: AbortSignal;
}

// Settings reconciles appearance and shortcut edits before offering exact replay.
// Other config keys keep the existing receipt-backed automatic retries.
function isReconciledUiWrite(id: string, params: unknown) {
  if (id !== 'putConfig') return false;
  const parsed = configKeyParams.safeParse(params);
  return (
    parsed.success &&
    parsed.data.namespace === 'ui' &&
    (parsed.data.key === 'shortcuts' ||
      appearanceKeys.some((key) => key === parsed.data.key) ||
      conversationPreferenceKeys.some((key) => key === parsed.data.key))
  );
}

export function createTransport(options: ClientOptions) {
  const base = new URL(options.baseUrl);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password
  )
    throw new TypeError('Invalid API base URL');
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const authorization = `Bearer ${options.secret}`;

  function prepare(route: RouteDefinition, input: Input) {
    const params = route.params?.parse(input.params) as
      Record<string, string> | undefined;
    const query = route.query?.parse(input.query ?? {}) as
      Record<string, string | undefined> | undefined;
    const body = route.body?.parse(input.body);
    const path = route.path.replace(/:([a-zA-Z0-9_]+)/g, (_, key: string) =>
      encodeURIComponent(params![key]!),
    );
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(key, value);

    const headers: Record<string, string> = { authorization };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (route.action === 'receipt')
      headers['idempotency-key'] = idempotencyKey.parse(
        input.identity ?? globalThis.crypto.randomUUID(),
      );
    // Keep the serialized request and identity unchanged across all attempts.
    return {
      url,
      init: {
        method: route.method,
        headers,
        redirect: 'error',
        credentials: 'omit',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      } satisfies RequestInit,
    };
  }

  async function request(url: URL, init: RequestInit): Promise<Response> {
    try {
      init.signal?.throwIfAborted();
      const result = send(url.href, init);
      return await (init.signal ? abortable(result, init.signal) : result);
    } catch {
      init.signal?.throwIfAborted();
      throw new TransportError();
    }
  }

  async function responseBody(
    response: Response,
    signal?: AbortSignal,
  ): Promise<unknown> {
    let text: string;
    try {
      const reading = response.text();
      text = await (signal ? abortable(reading, signal) : reading);
    } catch {
      signal?.throwIfAborted();
      throw new TransportError();
    }
    if (!text && response.status === 204 && response.body === null)
      return undefined;
    if (
      response.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase() !== 'application/json'
    )
      throw new InvalidReplyError();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new InvalidReplyError();
    }
  }

  function apiError(
    route: RouteDefinition,
    status: number,
    body: unknown,
  ): ApiError {
    try {
      const { error } = validateError(route, status, body);
      return new ApiError(status, error.code);
    } catch {
      throw new InvalidReplyError();
    }
  }

  function rest() {
    let legacyEmbeddingSelector = false;
    const entries = Object.entries(routes)
      .filter(([id]) => id !== 'stream')
      .map(([id, route]) => [
        id,
        async (input: Input = {}) => {
          let prepared = prepare(route, input);
          let progress =
            id === 'getAiEmbeddingsStatus' &&
            prepared.url.searchParams.get('detail') === 'progress';
          const definition: RouteDefinition = route;
          if (progress && legacyEmbeddingSelector) {
            prepared = prepare(route, { ...input, query: undefined });
            progress = false;
          }
          let retriedLegacy = false;
          for (let attempt = 0; ; ++attempt) {
            try {
              const response = await request(prepared.url, prepared.init);
              if (progress && response.status === 400) {
                await response.body?.cancel().catch(() => undefined);
                prepared = prepare(route, { ...input, query: undefined });
                progress = false;
                retriedLegacy = true;
                continue;
              }
              const body = await responseBody(response, input.signal);
              if (id === 'getAiEmbeddingsStatus' && response.status === 200) {
                if (progress) {
                  const selected = aiEmbeddingsProgress.safeParse(body);
                  if (selected.success) return selected.data;
                }
                const legacy = aiEmbeddingsStatus.safeParse(body);
                if (legacy.success) {
                  if (retriedLegacy) legacyEmbeddingSelector = true;
                  return legacy.data;
                }
                throw new InvalidReplyError();
              }
              const schema =
                id === 'getConversation' && response.status === 200
                  ? conversationResponseFor(
                      (prepared.url.searchParams.get('properties') ??
                        undefined) as ConversationSelector,
                    )
                  : id === 'getItemAttention' && response.status === 200
                    ? prepared.url.searchParams.get('includeChoiceState') ===
                      'true'
                      ? extendedItemAttention
                      : itemAttention
                    : definition.responses[response.status]?.schema;
              const validated = schema?.safeParse(body);
              if (validated?.success) return validated.data;
              throw apiError(definition, response.status, body);
            } catch (error) {
              if (
                route.action !== 'receipt' ||
                id === 'createAiCredential' ||
                id === 'updateAiCredential' ||
                id === 'submitSlackTokens' ||
                id === 'notifySlackClientOpen' ||
                // The attention controller must recheck session and access
                // barriers before replaying an ambiguous choice write.
                id === 'markItemDone' ||
                id === 'muteItem' ||
                id === 'undoAttentionChoice' ||
                isReconciledUiWrite(id, input.params) ||
                attempt >= 3 ||
                !isTemporary(error)
              )
                throw error;
              await delay(50 * 2 ** attempt, input.signal);
            }
          }
        },
      ]);
    return Object.fromEntries(entries) as RestClient;
  }

  async function open(
    views: string,
    after: string | undefined,
    signal: AbortSignal,
  ) {
    const { url, init } = prepare(routes.stream, {
      query: { views, after },
      signal,
    });
    const response = await request(url, init);
    if (response.status !== 200)
      throw apiError(
        routes.stream,
        response.status,
        await responseBody(response, signal),
      );
    if (
      !response.body ||
      response.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase() !== routes.stream.responses[200].mediaType
    ) {
      void response.body?.cancel().catch(() => undefined);
      throw new InvalidReplyError();
    }
    return response.body;
  }

  return { rest, open };
}
