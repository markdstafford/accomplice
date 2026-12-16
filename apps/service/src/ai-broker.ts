import {
  embeddingCall,
  languageCall,
  languageOutputNeeds,
  ProviderFailure,
  type AiFetch,
} from '@accomplice/ai';
import type {
  BeginCall,
  CallObservation,
  CallPort,
  DispatchIdentity,
} from './ai-jobs.js';
import { StorageUnavailable } from './database-client.js';
import type { ClaudeRuntime, ClaudeHandoff } from './claude-runtime.js';
import type { ManagedSecrets } from './managed-secrets.js';

export interface DispatchDatabase {
  aiInspect(request: DispatchIdentity): Promise<CallObservation>;
  aiBegin(request: BeginCall): Promise<CallObservation>;
}

function containsKey(value: unknown, key: string): boolean {
  if (typeof value === 'string') return value.includes(key);
  if (Array.isArray(value)) return value.some((item) => containsKey(item, key));
  if (value !== null && typeof value === 'object')
    return Object.entries(value).some(
      ([name, item]) => name.includes(key) || containsKey(item, key),
    );
  return false;
}
export function safeBody(
  raw: string | null,
  key: string | null,
): string | null {
  if (raw === null || !key) return raw;
  if (raw.includes(key)) return null;
  try {
    return containsKey(JSON.parse(raw), key) ? null : raw;
  } catch {
    return null;
  }
}

export function broker(
  database: DispatchDatabase,
  secrets: Pick<ManagedSecrets, 'readAi'>,
  fetchPort?: AiFetch,
  credentialUnavailable?: (credential: {
    id: string;
    version: number;
  }) => Promise<void>,
  claude?: { runtime: ClaudeRuntime; handoff: ClaudeHandoff },
): CallPort {
  return async (request, signal) => {
    // Read and reserve using a credential generation, never a stored Keychain slot.
    const { inference, ...identity } = request;
    const inspected = await database.aiInspect(identity);
    if (inspected.status === 'dispatch')
      throw new Error('Unexpected inspection');
    if (inspected.status !== 'inspect') return inspected;
    const { revision, endpointVersion, credential, nativeSchema } =
      inspected.value;
    if (revision.target.kind === 'subscription') {
      const check = inspected.value.subscription;
      return claude && check
        ? claude.handoff.call(
            database,
            claude.runtime,
            identity,
            inference,
            check,
            revision,
            signal,
          )
        : { status: 'blocked', reason: 'needs-setup:route:' + request.task };
    }
    let key: string | null;
    try {
      key = credential ? await secrets.readAi(credential.secretRef) : null;
    } catch (error) {
      if (!(error instanceof StorageUnavailable)) throw error;
      // Unknown presence is not a missing secret. Record readiness before
      // parking, and use one revalidation loop for every affected job.
      const generation = credential && {
        id: credential.id,
        version: credential.version,
      };
      if (generation) await credentialUnavailable?.(generation);
      return {
        status: 'credential-unavailable',
        ...(generation && { credential: generation }),
      };
    }
    if (signal.aborted) return { status: 'stopped' };
    const observed = {
      endpointVersion,
      credentialVersion: credential?.version ?? null,
      keyPresent: !!key,
    };
    const begun = await database.aiBegin({ request: identity, observed });
    if (begun.status === 'inspect')
      throw new Error('Unexpected dispatch reply');
    if (begun.status !== 'dispatch') return begun;
    try {
      signal.throwIfAborted();
      if (inference.kind === 'language') {
        const { outputLimit } = inference;
        const settings = revision.settings;
        const defaultGrouping =
          request.task === 'grouping-judge' &&
          revision.target.kind === 'remote' &&
          revision.target.protocol === 'openai-compatible' &&
          !('dimension' in settings) &&
          settings.maxOutputTokens === undefined;
        const cap =
          outputLimit ??
          (defaultGrouping ? languageOutputNeeds['grouping-judge'] : undefined);
        const effective =
          cap !== undefined && !('dimension' in settings)
            ? {
                ...revision,
                settings: {
                  ...settings,
                  maxOutputTokens: Math.min(
                    settings.maxOutputTokens ?? cap,
                    cap,
                  ),
                },
              }
            : revision;
        const value = await languageCall(
          effective,
          key,
          inference.prompt,
          inference.jsonSchema,
          request.probe
            ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
            : signal,
          fetchPort,
          nativeSchema,
        );
        return {
          status: 'response',
          finishedAtMs: Date.now(),
          body: safeBody(value.text, key),
          tokens: value.tokens,
          diagnostics: value.diagnostics,
          ...(value.reported &&
            !(key && value.reported.currency.includes(key)) && {
              charge: value.reported,
            }),
        };
      }
      const value = await embeddingCall(
        revision,
        key,
        inference.inputs,
        request.probe
          ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
          : signal,
        fetchPort,
      );
      return {
        status: 'response',
        finishedAtMs: Date.now(),
        body: value.value,
        tokens: value.tokens,
        diagnostics: value.diagnostics,
        ...(value.reported &&
          !(key && value.reported.currency.includes(key)) && {
            charge: value.reported,
          }),
      };
    } catch (error) {
      if (signal.aborted) return { status: 'stopped' };
      const failure = error instanceof ProviderFailure ? error : undefined;
      return {
        status: 'failure',
        finishedAtMs: Date.now(),
        ...(failure?.diagnostics && { diagnostics: failure.diagnostics }),
        ...(failure?.retryAfterMs !== undefined && {
          retryAfterMs: failure.retryAfterMs,
        }),
        ...(failure?.configuration && {
          rejected: {
            reason: failure.reason,
            endpointVersion,
            credentialVersion: observed.credentialVersion,
          },
        }),
      };
    }
  };
}
