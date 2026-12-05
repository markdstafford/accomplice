import { request as directRequest } from 'node:http';
import { Readable } from 'node:stream';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import type { FailureDiagnostics } from '../outcomes.js';
import { normalizeEndpoint, type Destination, type Reason } from '../config.js';

export type AiFetch = typeof globalThis.fetch;
export class ProviderFailure extends Error {
  constructor(
    readonly reason: Reason,
    readonly retryAfterMs?: number,
    readonly configuration = false,
    readonly diagnostics?: FailureDiagnostics,
  ) {
    super(reason);
  }
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

type NoSend = NonNullable<FailureDiagnostics['noSend']>;
class UnsentRequest extends Error {
  constructor(readonly proof: NoSend) {
    super('Inference request not sent');
  }
}

function connectionProof(error: unknown): NoSend | undefined {
  const failure = record(error);
  if (failure instanceof AggregateError) {
    // Autoselection can try several socket addresses. Every failed attempt
    // must independently establish that it did not send an HTTP request.
    const proofs = failure.errors.map(connectionProof);
    if (proofs.length && proofs.every((proof) => proof !== undefined))
      return proofs[0];
    return;
  }
  const { code, syscall } = failure;
  if (
    syscall === 'getaddrinfo' &&
    (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
  )
    return 'dns';
  if (syscall === 'connect' && code === 'ECONNREFUSED')
    return 'connect-refused';
  // Certificate verification happens during the handshake. Do not treat
  // connection resets, TLS alerts, timeouts or generic EPROTO as unsent.
  if (
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
  )
    return 'tls-handshake';
}

function explicitRejection(
  code: string | null,
  parameter: unknown,
  message: unknown,
  model?: string,
): Reason | undefined {
  if (
    code === 'model_not_found' ||
    code === 'model_not_available' ||
    code === 'unknown_model' ||
    code === 'invalid_model' ||
    (code === 'not_found_error' && model && message === 'model: ' + model)
  )
    return 'model-unavailable';
  if (
    code === 'invalid_api_key' ||
    code === 'authentication_error' ||
    code === 'permission_error'
  )
    return 'unauthorized';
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
type Evidence = {
  protocol: Destination['protocol'];
  model?: string;
  credential?: string | null;
  requestValues?: readonly string[];
};

const quotaCodes = new Set([
  'insufficient_quota',
  'billing_hard_limit_reached',
  'billing_not_active',
  'quota_exceeded',
  'spend_limit_exceeded',
  'credit_balance_too_low',
]);
const rateCodes = new Set(['rate_limit_exceeded', 'rate_limit_error']);
const inputCodes = new Set([
  'context_length_exceeded',
  'input_too_large',
  'request_too_large',
  'prompt_too_long',
  'input_length_exceeded',
  'content_policy_violation',
]);

function safeCode(raw: unknown, evidence: Evidence): string | null {
  if (
    typeof raw !== 'string' ||
    raw.trim() !== raw ||
    !/^[a-z0-9_.-]{1,64}$/.test(raw)
  )
    return null;
  if (
    (evidence.credential && raw.includes(evidence.credential)) ||
    evidence.model === raw ||
    evidence.requestValues?.some((value) => value.includes(raw)) ||
    /^(?:sk[-_]|xox[a-z]-|gh[pousr]_|github_pat_|bearer[_.-]|eyj|https?[_.-])/i.test(
      raw,
    ) ||
    /^[0-9a-f]{16,}$|^[a-z0-9]{24,}$|^[a-z0-9]{8}(?:-[a-z0-9]{4}){3}-[a-z0-9]{12}$/.test(
      raw,
    ) ||
    /^[a-z0-9.-]+\.(?:com|org|net|io|edu|gov|test|local)$/.test(raw)
  )
    return null;
  return raw;
}

export function retryAfter(
  value: string | null,
  now = Date.now(),
): number | null {
  if (value === null) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) * 1000 : NaN;
  if (Number.isSafeInteger(seconds) && seconds <= Number.MAX_SAFE_INTEGER - now)
    return seconds;
  // Date.parse accepts non-HTTP values such as "0.5" and "January".
  if (
    !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    )
  )
    return null;
  const date = Date.parse(value);
  return Number.isSafeInteger(date) ? Math.max(0, date - now) : null;
}

export function safeFailure(
  error: unknown,
  evidence: Evidence,
  check = false,
): ProviderFailure {
  if (error instanceof ProviderFailure) return error;
  const outer = record(error);
  const cause = outer.cause;
  const noSend =
    error instanceof UnsentRequest
      ? error.proof
      : cause instanceof UnsentRequest
        ? cause.proof
        : undefined;
  const payload = record(outer.error);
  const inner = record(payload.error ?? payload);
  const raw =
    evidence.protocol === 'anthropic-messages'
      ? (inner.code ?? inner.type)
      : (outer.code ?? inner.code);
  const code = safeCode(raw, evidence);
  const status =
    typeof outer.status === 'number' &&
    Number.isInteger(outer.status) &&
    outer.status >= 100 &&
    outer.status <= 599
      ? outer.status
      : null;
  const explicit = explicitRejection(
    code,
    inner.param ?? outer.param,
    inner.message,
    evidence.model,
  );
  const failureClass =
    status === 402 || (code !== null && quotaCodes.has(code))
      ? 'quota'
      : status === 401 || status === 403 || explicit === 'unauthorized'
        ? 'unauthorized'
        : status === 429 || (code !== null && rateCodes.has(code))
          ? 'rate-limited'
          : status !== null && status >= 500
            ? 'server-error'
            : status === null &&
                (noSend ||
                  error instanceof OpenAI.APIConnectionError ||
                  error instanceof Anthropic.APIConnectionError)
              ? 'network'
              : explicit
                ? 'configuration'
                : status === 400 ||
                    status === 422 ||
                    (code !== null && inputCodes.has(code))
                  ? 'request-rejected'
                  : 'provider-rejected';
  const floor =
    outer.headers instanceof Headers
      ? retryAfter(outer.headers.get('retry-after'))
      : null;
  const reason =
    failureClass === 'unauthorized'
      ? 'unauthorized'
      : failureClass === 'configuration'
        ? explicit!
        : failureClass === 'request-rejected'
          ? 'invalid-settings'
          : 'unreachable';
  return new ProviderFailure(
    reason,
    floor ?? undefined,
    failureClass === 'configuration' ||
      (check && failureClass === 'unauthorized'),
    {
      failureClass,
      httpStatus: status,
      providerErrorCode: code,
      retryAfterMs: floor,
      ...(noSend && { noSend }),
    },
  );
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
    }).catch((error: unknown) => {
      const proof = connectionProof(record(error).cause ?? error);
      if (proof) throw new UnsentRequest(proof);
      throw error;
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new ProviderFailure('unreachable', undefined, false, {
        failureClass: 'provider-rejected',
        httpStatus: response.status,
        providerErrorCode: null,
        retryAfterMs: null,
      });
    }
    return response;
  };
}
