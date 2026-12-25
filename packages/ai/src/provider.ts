import { z } from 'zod';
import { anthropic, messages } from './clients/anthropic.js';
import { openAi, chat, embeddings } from './clients/openai-compatible.js';
import {
  safeFailure,
  ProviderFailure,
  REMOTE_INFERENCE_TIMEOUT_MS,
  REMOTE_PROBE_TIMEOUT_MS,
  type AiFetch,
} from './clients/transport.js';
import type {
  CheckRequest,
  CheckResult,
  Revision,
  Connection,
} from './configuration.js';
import { isPendingModel } from './defaults.js';
import { supportsNativeSchema, unsupportedLanguageSettings } from './models.js';
import { embeddingSettings } from './config.js';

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
export async function checkProvider(
  request: CheckRequest,
  key: string | null,
  fetchPort?: AiFetch,
  now = Date.now,
): Promise<CheckResult> {
  const { endpoint, profiles } = request;
  let connection: Omit<Connection, 'checkedAt'>;
  let discovered: z.infer<typeof modelFacts>[] = [];
  let exhausted = false;
  if (!key && !endpoint.allowInsecureLoopback) {
    connection = {
      status: 'missing',
      reason: 'missing-credential',
      auth: 'unverified',
    };
  } else {
    try {
      const models =
        endpoint.protocol === 'anthropic-messages'
          ? await anthropic(endpoint, key!, fetchPort).models.list(
              { limit: 100 },
              { signal: AbortSignal.timeout(15_000) },
            )
          : await openAi(endpoint, key, fetchPort).models.list({
              signal: AbortSignal.timeout(15_000),
            });
      const parsed = z.array(modelFacts).safeParse(models.data);
      if (!parsed.success) throw new ProviderFailure('unreachable');
      discovered = parsed.data;
      exhausted = !models.hasNextPage();
      connection = {
        status: 'valid',
        reason: null,
        auth: endpoint.allowInsecureLoopback
          ? 'not-applicable'
          : ['https://api.anthropic.com', 'https://api.openai.com'].includes(
                new URL(endpoint.baseAddress).origin,
              )
            ? 'verified'
            : 'unverified',
      };
    } catch (error) {
      const failure = safeFailure(
        error,
        { protocol: endpoint.protocol, credential: key },
        true,
      );
      connection = {
        status: 'invalid',
        reason: failure.reason,
        auth: endpoint.allowInsecureLoopback
          ? 'not-applicable'
          : failure.reason === 'unauthorized'
            ? 'rejected'
            : 'unverified',
      };
    }
  }
  const checkedAt = now();
  return {
    endpointId: endpoint.id,
    checkedAt,
    connection: { ...connection, checkedAt },
    profiles: profiles.map((revision) => {
      const fact = discovered.find((model) => model.id === revision.model);
      const facts = providerCapabilities.safeParse(fact?.capabilities).data;
      const modelVerified = !!fact;
      let { status, reason } = connection;
      if (isPendingModel(revision.model)) {
        status = 'unchecked';
        reason = 'choose-model';
      } else if (status === 'valid') {
        if (!fact && exhausted) {
          status = 'invalid';
          reason = 'model-unavailable';
        } else if (
          facts?.['dimension' in revision.settings ? 'embeddings' : 'chat'] ===
          false
        ) {
          status = 'invalid';
          reason = 'operation-unsupported';
        } else if (
          !('dimension' in revision.settings) &&
          revision.target.kind === 'remote' &&
          unsupportedLanguageSettings(
            revision.target,
            revision.model,
            revision.settings,
            languageFacts(facts),
          )
        ) {
          status = 'invalid';
          reason = 'invalid-settings';
        }
      }
      return {
        revisionId: revision.id,
        checkedAt,
        status,
        reason,
        modelVerified,
        nativeSchema: facts?.json_schema ?? null,
      };
    }),
  };
}

export async function languageCall(
  revision: Revision,
  key: string | null,
  prompt: string,
  schema: Record<string, unknown>,
  signal: AbortSignal,
  fetchPort?: AiFetch,
  nativeSchema?: boolean | null,
  probe = false,
) {
  const target = revision.target;
  if (
    target.kind !== 'remote' ||
    (!target.allowInsecureLoopback && !key) ||
    isPendingModel(revision.model)
  )
    throw new ProviderFailure('missing-credential');
  try {
    return await inferenceDeadline(signal, probe, (active, timeout) =>
      target.protocol === 'anthropic-messages'
        ? messages(
            anthropic(target, key!, fetchPort),
            revision.model,
            revision.settings,
            prompt,
            schema,
            active,
            timeout,
          )
        : chat(
            openAi(target, key, fetchPort),
            revision.model,
            revision.settings,
            prompt,
            schema,
            nativeSchema ?? supportsNativeSchema(target, revision.model),
            active,
            timeout,
          ),
    );
  } catch (error) {
    throw safeFailure(error, {
      protocol: target.protocol,
      model: revision.model,
      credential: key,
      requestValues: [
        prompt,
        JSON.stringify(schema),
        revision.id,
        revision.profileId,
        target.endpointId,
        target.baseAddress,
        target.credentialId ?? '',
      ],
    });
  }
}

export async function embeddingCall(
  revision: Revision,
  key: string | null,
  inputs: string[],
  signal: AbortSignal,
  fetchPort?: AiFetch,
  probe = false,
) {
  const target = revision.target;
  if (target.kind !== 'remote' || target.protocol !== 'openai-compatible')
    throw new ProviderFailure('operation-unsupported');
  if (!target.allowInsecureLoopback && !key)
    throw new ProviderFailure('missing-credential');
  try {
    return await inferenceDeadline(signal, probe, (active, timeout) =>
      embeddings(
        openAi(target, key, fetchPort),
        revision.model,
        inputs,
        embeddingSettings.parse(revision.settings).dimension,
        active,
        timeout,
      ),
    );
  } catch (error) {
    throw safeFailure(error, {
      protocol: target.protocol,
      model: revision.model,
      credential: key,
      requestValues: [
        ...inputs,
        revision.id,
        revision.profileId,
        target.endpointId,
        target.baseAddress,
        target.credentialId ?? '',
      ],
    });
  }
}

export { ProviderFailure, type AiFetch };
