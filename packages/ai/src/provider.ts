import { z } from 'zod';
import { anthropic, messages } from './clients/anthropic.js';
import { openAi, chat } from './clients/openai-compatible.js';
import {
  directFetch,
  safeFailure,
  ProviderFailure,
  REMOTE_INFERENCE_TIMEOUT_MS,
  REMOTE_PROBE_TIMEOUT_MS,
  type AiFetch,
} from './clients/transport.js';
import type {
  CheckRequest,
  CheckResult,
  ConnectionCheck,
  Endpoint,
} from './configuration.js';
import type { ListedModel } from './connections.js';
import type { SelectedModel } from './routing.js';
import { supportsNativeSchema } from './models.js';
import { languageSettings } from './config.js';

const modelFacts = z.object({
  id: z.string(),
  capabilities: z.unknown().optional(),
});
/** The SDK timeout does not necessarily include reading the response body. */
async function inferenceDeadline<T>(
  signal: AbortSignal,
  probe: boolean,
  run: (signal: AbortSignal, timeout: number) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const timeout = probe ? REMOTE_PROBE_TIMEOUT_MS : REMOTE_INFERENCE_TIMEOUT_MS;
  const deadline = new AbortController();
  const active = AbortSignal.any([signal, deadline.signal]);
  const missed = new ProviderFailure('unreachable', undefined, false, {
    failureClass: 'network',
    inferenceFailure: 'timeout',
    httpStatus: null,
    providerErrorCode: null,
    retryAfterMs: null,
  });
  const timer = setTimeout(() => deadline.abort(missed), timeout);
  timer.unref();
  let rejectCancellation!: (reason: unknown) => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  const onAbort = () => rejectCancellation(active.reason);
  active.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([cancelled, run(active, timeout)]);
  } finally {
    active.removeEventListener('abort', onAbort);
    clearTimeout(timer);
  }
}
const supported = z.object({ supported: z.boolean() });
const level = supported.nullish();
const providerCapabilities = z.object({
  embeddings: z.boolean().optional(),
  chat: z.boolean().optional(),
  json_schema: z.boolean().optional(),
  effort: z
    .union([
      z.boolean(),
      z.object({
        low: level,
        medium: level,
        high: level,
        xhigh: level,
        max: level,
      }),
    ])
    .nullish(),
  adaptive_thinking: z.boolean().optional(),
  thinking: z
    .object({
      supported: z.boolean().optional(),
      types: z.object({ adaptive: level }).nullish(),
    })
    .nullish(),
});
function languageFacts(
  facts: z.infer<typeof providerCapabilities> | undefined,
) {
  const effort = facts?.effort;
  return {
    effort: typeof effort === 'boolean' ? effort : undefined,
    effortLevels:
      typeof effort === 'object' && effort !== null
        ? {
            low: effort.low?.supported,
            medium: effort.medium?.supported,
            high: effort.high?.supported,
            xhigh: effort.xhigh?.supported,
            max: effort.max?.supported,
          }
        : undefined,
    thinking:
      facts?.adaptive_thinking ??
      facts?.thinking?.types?.adaptive?.supported ??
      (facts?.thinking?.supported === false ? false : undefined),
  };
}
const listing = z.object({
  data: z.array(modelFacts),
  has_more: z.boolean().nullish(),
  last_id: z.string().nullish(),
});
export const catalogBounds = {
  pages: 100,
  models: 10_000,
  bytes: 4 * 1024 * 1024,
  ms: 30_000,
} as const;
const unlistedStatus = [404, 405, 501];

/** Read the whole model list, or fail. A partial list is never returned. */
async function listModels(
  endpoint: Endpoint,
  key: string | null,
  fetchPort: AiFetch = directFetch(endpoint.allowInsecureLoopback),
): Promise<ListedModel[]> {
  const signal = AbortSignal.timeout(catalogBounds.ms);
  let bytes = 0;
  const bounded: AiFetch = async (input, init) => {
    const response = await fetchPort(input, init);
    if (!response.body) return response;
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength;
          if (bytes > catalogBounds.bytes)
            controller.error(new ProviderFailure('unreachable'));
          else controller.enqueue(chunk);
        },
      }),
    );
    return new Response(counted, response);
  };
  const page = (after: string | undefined): Promise<unknown> =>
    endpoint.protocol === 'anthropic-messages'
      ? anthropic(endpoint, key!, bounded).models.list(
          { limit: 100, ...(after && { after_id: after }) },
          { signal },
        )
      : // The SDK's own list drops `has_more`, which would hide a partial list.
        openAi(endpoint, key, bounded).get('/models', {
          signal,
          ...(after && { query: { after } }),
        });
  const found = new Map<string, ListedModel>();
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let pages = 0; pages < catalogBounds.pages; pages++) {
    const parsed = listing.safeParse(await page(after));
    if (!parsed.success) throw new ProviderFailure('unreachable');
    for (const { id, capabilities } of parsed.data.data) {
      const facts = providerCapabilities.safeParse(capabilities).data;
      found.set(id, {
        id,
        type: facts?.chat === false ? 'embedding' : 'language',
        capabilities: {
          ...languageFacts(facts),
          nativeSchema: facts?.json_schema,
        },
      });
    }
    if (found.size > catalogBounds.models)
      throw new ProviderFailure('unreachable');
    if (!parsed.data.has_more) return [...found.values()];
    after = parsed.data.last_id ?? parsed.data.data.at(-1)?.id;
    if (!after || cursors.has(after)) throw new ProviderFailure('unreachable');
    cursors.add(after);
  }
  throw new ProviderFailure('unreachable');
}

/** Check a provider's address and key by reading its models. Sends no prompt. */
export async function checkProvider(
  { endpoint }: CheckRequest,
  key: string | null,
  fetchPort?: AiFetch,
  now = Date.now,
): Promise<CheckResult> {
  let connection: Omit<ConnectionCheck, 'checkedAt'>;
  let models: CheckResult['models'] = null;
  if (!key && !endpoint.allowInsecureLoopback) {
    connection = {
      status: 'missing',
      reason: 'missing-credential',
      auth: 'unverified',
    };
  } else {
    const auth = (value: ConnectionCheck['auth']) =>
      endpoint.allowInsecureLoopback ? 'not-applicable' : value;
    const official = [
      'https://api.anthropic.com',
      'https://api.openai.com',
    ].includes(new URL(endpoint.baseAddress).origin);
    try {
      models = await listModels(endpoint, key, fetchPort);
      connection = {
        status: 'valid',
        reason: null,
        auth: auth(official ? 'verified' : 'unverified'),
      };
    } catch (error) {
      const failure = safeFailure(
        error,
        { protocol: endpoint.protocol, credential: key },
        true,
      );
      // Some gateways have no model list. The owner types names for those.
      if (
        !official &&
        unlistedStatus.includes(failure.diagnostics?.httpStatus ?? 0)
      ) {
        models = 'unlisted';
        connection = {
          status: 'valid',
          reason: null,
          auth: auth('unverified'),
        };
      } else
        connection = {
          status: 'invalid',
          reason: failure.reason,
          auth: auth(
            failure.reason === 'unauthorized' ? 'rejected' : 'unverified',
          ),
        };
    }
  }
  const checkedAt = now();
  return {
    endpointId: endpoint.id,
    checkedAt,
    connection: { ...connection, checkedAt },
    models,
  };
}

export async function languageCall(
  {
    revision,
    endpoint,
    nativeSchema,
  }: Pick<SelectedModel, 'revision' | 'endpoint' | 'nativeSchema'>,
  key: string | null,
  prompt: string,
  schema: Record<string, unknown>,
  signal: AbortSignal,
  fetchPort?: AiFetch,
  probe = false,
) {
  if (!endpoint || (!endpoint.allowInsecureLoopback && !key))
    throw new ProviderFailure('missing-credential');
  const settings = languageSettings.parse(revision.settings);
  try {
    return await inferenceDeadline(signal, probe, (active, timeout) =>
      endpoint.protocol === 'anthropic-messages'
        ? messages(
            anthropic(endpoint, key!, fetchPort),
            revision.model,
            settings,
            prompt,
            schema,
            active,
            timeout,
          )
        : chat(
            openAi(endpoint, key, fetchPort),
            revision.model,
            settings,
            prompt,
            schema,
            nativeSchema ?? supportsNativeSchema(endpoint, revision.model),
            active,
            timeout,
          ),
    );
  } catch (error) {
    throw safeFailure(error, {
      protocol: endpoint.protocol,
      model: revision.model,
      credential: key,
      requestValues: [
        prompt,
        JSON.stringify(schema),
        revision.id,
        revision.profileId,
        endpoint.id,
        endpoint.baseAddress,
        endpoint.credentialId ?? '',
      ],
    });
  }
}

export { directFetch, ProviderFailure, type AiFetch };
