import {
  checkSteps,
  directFetch,
  languageCall,
  languageSettings,
  ProviderFailure,
  type AiFetch,
  type FailureDiagnostics,
  type SessionObservation,
} from '@accomplice/ai';
import type { CallRequest, CallResult } from './ai-jobs.js';
import type { SendPermit } from './ai-send-permits.js';
import type { SendTarget } from './ai-send-target.js';
import { claudeAnswerCutoff } from './claude-deadline.js';
import {
  validateClaudeRejection,
  type AppendClaudeRejection,
} from './claude-diagnostics.js';
import { claudeContextBytes, framedBytes } from './claude-inspect.js';
import type { ClaudeCompletion, ClaudeRuntime } from './claude-runtime.js';
import { StorageUnavailable } from './database-client.js';
import type { ManagedSecrets } from './managed-secrets.js';

/** How large a request is. Sizes in different units are never compared. */
export type Size = { value: number; unit: 'bytes' | 'tokens'; exact: boolean };
export type SendResult = Extract<
  CallResult,
  { status: 'response' | 'failure' }
>;
/** A request that is ready to leave but has not. */
export type Ready = {
  size: Size;
  limit?: Pick<Size, 'value' | 'unit'>;
  /** False when the call needs a key and has none. */
  keyPresent: boolean;
  /**
   * Take the permit in the same turn as sending. A session that was gone
   * before anything left returns `unavailable`.
   */
  send(permit: SendPermit): Promise<SendResult | { status: 'unavailable' }>;
  close(): void;
};
/** Only sizes in the same unit can be compared. */
export const tooLarge = ({ size, limit }: Ready) =>
  !!limit && size.unit === limit.unit && size.value > limit.value;
export type NotReady =
  | Extract<CallResult, { status: 'credential-unavailable' }>
  /** The account does not match, or could not be reached. */
  | { status: 'seen'; seen: SessionObservation };
type AdapterRequest = Pick<
  CallRequest,
  'inference' | 'recipe' | 'task' | 'probe'
>;
/** The private sign-ins that one kind of account has on this Mac. */
export interface PrivateLogins {
  /**
   * Let the owner sign in with a browser. Returns whether that worked, once
   * nothing that it started still runs.
   */
  signIn(
    login: string,
    expiresAt: number,
    signal: AbortSignal,
  ): Promise<boolean>;
  list(): Promise<string[]>;
  /** Sign out and remove everything saved. If false or it fails, try again. */
  forget(login: string, signal: AbortSignal): Promise<boolean>;
}
/** How one kind of connection prepares and sends. */
export interface Adapter {
  prepare(
    target: SendTarget,
    request: AdapterRequest,
    signal: AbortSignal,
  ): Promise<Ready | NotReady>;
  /** Look at a signed-in account. This sends no prompt. */
  inspect?(login: string, signal: AbortSignal): Promise<SessionObservation>;
  logins?: PrivateLogins;
}
/** Adapters by connection kind. Nothing else depends on the kind. */
export type Adapters = Readonly<Record<string, Adapter>>;

function containsKey(value: unknown, key: string): boolean {
  if (typeof value === 'string') return value.includes(key);
  if (Array.isArray(value)) return value.some((item) => containsKey(item, key));
  if (value !== null && typeof value === 'object')
    return Object.entries(value).some(
      ([name, item]) => name.includes(key) || containsKey(item, key),
    );
  return false;
}
function safeBody(raw: string | null, key: string | null): string | null {
  if (raw === null || !key) return raw;
  if (raw.includes(key)) return null;
  try {
    return containsKey(JSON.parse(raw), key) ? null : raw;
  } catch {
    return null;
  }
}

type KeyReader = Pick<ManagedSecrets, 'readAi'>;
/** A provider reached over HTTPS with the owner's key. */
export function apiAdapter(
  secrets: KeyReader,
  fetchPort?: AiFetch,
  credentialUnavailable?: (credential: {
    id: string;
    version: number;
  }) => Promise<void>,
): Adapter {
  return {
    async prepare(target, request, signal) {
      const { revision, nativeSchema, endpoint, credential } = target;
      if (!endpoint) throw new Error('An API connection needs an address');
      const { inference, recipe, task, probe } = request;
      let key: string | null;
      try {
        key = credential ? await secrets.readAi(credential.secretRef) : null;
      } catch (error) {
        if (!(error instanceof StorageUnavailable)) throw error;
        // Unknown presence is not a missing secret. Record readiness before
        // parking, and use one revalidation loop for every affected job.
        const seen = credential && {
          id: credential.id,
          version: credential.version,
        };
        if (seen) await credentialUnavailable?.(seen);
        return {
          status: 'credential-unavailable',
          ...(seen && { credential: seen }),
        };
      }
      const settings = languageSettings.parse(revision.settings);
      // An OpenAI-compatible server may otherwise stop a long grouping answer early.
      const cap =
        inference.outputLimit ??
        (task === 'grouping-judge' &&
        recipe &&
        endpoint.protocol === 'openai-compatible' &&
        settings.maxOutputTokens === undefined
          ? checkSteps[recipe].output
          : undefined);
      const effective =
        cap === undefined
          ? revision
          : {
              ...revision,
              settings: {
                ...settings,
                maxOutputTokens: Math.min(settings.maxOutputTokens ?? cap, cap),
              },
            };
      const abort = new AbortController();
      const transport =
        fetchPort ?? directFetch(endpoint.allowInsecureLoopback);
      return {
        size: {
          value: Buffer.byteLength(
            inference.prompt + JSON.stringify(inference.jsonSchema),
          ),
          unit: 'bytes',
          exact: false,
        },
        keyPresent: !!key || endpoint.allowInsecureLoopback,
        async send(permit) {
          try {
            const value = await languageCall(
              { revision: effective, endpoint, nativeSchema },
              key,
              inference.prompt,
              inference.jsonSchema,
              AbortSignal.any([signal, abort.signal]),
              async (input, init) => {
                if (!permit.use()) throw new Error('The permit was withdrawn');
                return transport(input, init);
              },
              !!probe,
            );
            return {
              status: 'response',
              finishedAtMs: Date.now(),
              body: safeBody(value.text, key),
              tokens: value.tokens,
              diagnostics: value.diagnostics,
              delivery: { handoff: 'confirmed' },
              ...(value.reported &&
                !(key && value.reported.currency.includes(key)) && {
                  charge: value.reported,
                }),
            };
          } catch (error) {
            const failure =
              error instanceof ProviderFailure ? error : undefined;
            return {
              status: 'failure',
              finishedAtMs: Date.now(),
              ...(failure?.diagnostics && {
                diagnostics: failure.diagnostics,
              }),
              // An answer with a status proves that the provider had it.
              delivery: {
                handoff:
                  failure?.diagnostics?.httpStatus != null
                    ? 'confirmed'
                    : 'indeterminate',
              },
              ...(failure?.retryAfterMs !== undefined && {
                retryAfterMs: failure.retryAfterMs,
              }),
              ...(failure?.configuration && {
                rejected: { reason: failure.reason },
              }),
            };
          }
        },
        close: () => abort.abort(),
      };
    },
  };
}

const lost: FailureDiagnostics = {
  failureClass: 'network',
  httpStatus: null,
  providerErrorCode: null,
  retryAfterMs: null,
};
const counter = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;

/** The longest limit lasts a week. A time further ahead is a mistake. */
const longestLimit = 8 * 86_400_000;
function untilReset(resetsAtMs: number | undefined) {
  const wait = (resetsAtMs ?? 0) - Date.now();
  return wait > 0 && wait <= longestLimit ? Math.ceil(wait) : null;
}

/** A signed-in Claude subscription, reached through Claude Code. */
export function claudeAdapter(
  runtime: ClaudeRuntime,
  record?: AppendClaudeRejection,
): Adapter {
  function report(result: ClaudeCompletion) {
    if (result.kind !== 'identity-or-billing' || !record) return;
    try {
      const rejection = validateClaudeRejection(
        result.diagnostic,
        result.handedOff,
      );
      if (rejection)
        setImmediate(() => {
          void Promise.resolve()
            .then(() => record(rejection))
            .catch(() => {});
        });
    } catch {
      // A malformed diagnostic cannot affect the outcome.
    }
  }
  const failed = (
    diagnostics: FailureDiagnostics,
    handedOff: boolean | undefined,
    review = false,
  ): SendResult => ({
    status: 'failure',
    finishedAtMs: Date.now(),
    diagnostics,
    delivery: {
      handoff:
        handedOff === undefined
          ? 'indeterminate'
          : handedOff
            ? 'confirmed'
            : 'not-sent',
    },
    ...(review && { review }),
  });
  return {
    ...(runtime.logins && { logins: runtime.logins }),
    inspect: (login, signal) =>
      runtime.inspect(login, signal).catch(() => ({ kind: 'unavailable' })),
    async prepare({ connection, revision }, { inference, recipe }, signal) {
      const { login, identity } = connection;
      if (!login || !identity || !recipe)
        throw new Error('A subscription needs an account and a step');
      const cap = inference.outputLimit ?? checkSteps[recipe].output;
      const { maxOutputTokens } = languageSettings.parse(revision.settings);
      const limit = Math.min(maxOutputTokens ?? cap, cap);
      const prompt =
        inference.prompt +
        '\nReturn one complete JSON value without Markdown. Match this schema:\n' +
        JSON.stringify(inference.jsonSchema);
      const abort = new AbortController();
      const active = AbortSignal.any([signal, abort.signal]);
      const session = await runtime
        .prepare(login, { identity, model: revision.model, limit }, active)
        .catch(() => ({ kind: 'unavailable' as const }));
      // The new list says that the model is gone. That stops one choice only.
      if (session.kind === 'model-unavailable')
        return {
          status: 'seen',
          seen: { kind: 'matching', value: session.value },
        };
      if (session.kind !== 'matching') return { status: 'seen', seen: session };
      const seat = session.value;
      const close = () => {
        abort.abort();
        try {
          seat.close();
        } catch {
          // A close error cannot change what was observed.
        }
      };
      if (seat.account.identity !== identity) {
        close();
        return {
          status: 'seen',
          seen: { kind: 'incompatible', reason: 'account-changed' },
        };
      }
      return {
        size: {
          value: framedBytes(prompt, limit),
          unit: 'bytes',
          exact: false,
        },
        limit: { value: claudeContextBytes, unit: 'bytes' },
        keyPresent: true,
        close,
        async send(permit) {
          if (!permit.use()) return { status: 'unavailable' };
          const expiry = claudeAnswerCutoff(Infinity);
          const late = setTimeout(
            () => abort.abort(),
            Math.max(0, expiry - Date.now()),
          );
          let result: ClaudeCompletion;
          try {
            result = await seat.submit(
              { prompt, completionLimit: limit },
              active,
              expiry,
            );
          } catch {
            result = { kind: 'ambiguous' };
          } finally {
            clearTimeout(late);
          }
          switch (result?.kind) {
            case 'pre-send':
              return { status: 'unavailable' };
            case 'input-too-long':
              return failed(
                {
                  ...lost,
                  failureClass: 'request-rejected',
                  inferenceFailure: 'input-too-long',
                },
                true,
              );
            case 'quota':
              return failed(
                {
                  ...lost,
                  failureClass: 'quota',
                  retryAfterMs: untilReset(result.resetsAtMs),
                },
                true,
              );
            case 'identity-or-billing':
              if (!signal.aborted && Date.now() < expiry) report(result);
              return failed(lost, result.handedOff, true);
          }
          if (Date.now() >= expiry)
            return failed(
              { ...lost, inferenceFailure: 'timeout' },
              result.kind === 'ambiguous' && result.handedOff !== true
                ? undefined
                : true,
            );
          if (
            result?.kind !== 'refused' &&
            result?.kind !== 'truncated' &&
            (result?.kind !== 'complete' || typeof result.text !== 'string')
          )
            return failed(
              lost,
              result?.kind === 'ambiguous' ? result.handedOff : undefined,
            );
          const { tokens, continuation, listPriceEligible } = result;
          return {
            status: 'response',
            finishedAtMs: Date.now(),
            body: result.kind === 'complete' ? result.text : null,
            tokens: {
              input: counter(tokens?.input),
              output: counter(tokens?.output),
              cacheRead: counter(tokens?.cacheRead),
              cacheWrite: counter(tokens?.cacheWrite),
            },
            delivery: {
              handoff: 'confirmed',
              ...(continuation !== undefined && { continuation }),
            },
            ...(listPriceEligible === true && { listPriceEligible: true }),
            diagnostics: {
              effectiveOutputLimit: limit,
              reasoningOutputTokens: null,
              invalidOutputReason:
                result.kind === 'refused'
                  ? 'refusal'
                  : result.kind === 'truncated'
                    ? 'truncated'
                    : null,
            },
          };
        },
      };
    },
  };
}
