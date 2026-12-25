import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  checkProvider,
  embeddingCall,
  languageCall,
  ProviderFailure,
} from '../provider.js';
import { cost } from '../rates.js';
import { validateEmbeddings } from './openai-compatible.js';
import type { Endpoint, Revision } from '../configuration.js';

const jsonSchema = z.toJSONSchema(z.strictObject({ same: z.boolean() }));
const signal = new AbortController().signal;
const key = 'test-provider-secret';
function revision(protocol: Endpoint['protocol']): Revision {
  return {
    id: 'r1',
    profileId: 'profile',
    name: 'Synthetic',
    createdAtMs: 0,
    revisionNumber: 1,
    model: protocol === 'anthropic-messages' ? 'claude-sonnet-4-6' : 'gpt-4.1',
    endpointId: 'test-endpoint',
    settings: { maxOutputTokens: 120 },
    target: {
      kind: 'remote',
      endpointId: 'test-endpoint',
      protocol,
      credentialId: 'cred',
      allowInsecureLoopback: false,
      baseAddress:
        protocol === 'anthropic-messages'
          ? 'https://api.anthropic.com'
          : 'https://api.openai.com/v1',
    },
  };
}
const anthropic = () =>
  Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: '{"same":true}' }],
    usage: {
      input_tokens: 20,
      output_tokens: 12,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 4,
    },
  });
const openai = () =>
  Response.json({
    choices: [
      {
        finish_reason: 'stop',
        message: { content: '{"same":true}', refusal: null },
      },
    ],
    usage: {
      prompt_tokens: 20,
      completion_tokens: 12,
      prompt_tokens_details: { cached_tokens: 2 },
    },
    reported_cost: { amount_millionths: 21, currency: 'USD' },
  });

test.each([
  ['openai-compatible', 413, {}, 'input-too-long'],
  [
    'openai-compatible',
    400,
    { error: { code: 'prompt_too_long' } },
    'input-too-long',
  ],
  ['openai-compatible', 408, {}, undefined],
  [
    'anthropic-messages',
    400,
    {
      type: 'invalid_request_error',
      message: 'prompt is too long: 70000 tokens > 64000 maximum',
    },
    'input-too-long',
  ],
  [
    'anthropic-messages',
    400,
    {
      type: 'invalid_request_error',
      message: 'prompt is too long: 70000 tokens > 64000 maximum\n',
    },
    undefined,
  ],
] as const)(
  'uses bounded length evidence for %s HTTP %s (%s)',
  async (protocol, status, body, evidence) => {
    const result = await languageCall(
      revision(protocol),
      key,
      'Synthetic',
      jsonSchema,
      signal,
      async () => Response.json({ error: body }, { status }),
    ).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(ProviderFailure);
    expect((result as ProviderFailure).diagnostics?.inferenceFailure).toBe(
      evidence,
    );
    expect(JSON.stringify(result)).not.toContain('70000 tokens');
  },
);

test.each(['anthropic-messages', 'openai-compatible'] as const)(
  'allows %s inference past 15 seconds and keeps probes at 10 seconds',
  async (protocol) => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        async (
          _input: Parameters<typeof globalThis.fetch>[0],
          init?: RequestInit,
        ) =>
          new Promise<Response>((resolve, reject) => {
            const alarm = setTimeout(
              () =>
                resolve(
                  protocol === 'anthropic-messages' ? anthropic() : openai(),
                ),
              20_000,
            );
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(alarm);
                reject(init.signal?.reason);
              },
              { once: true },
            );
          }),
      );
      const normal = languageCall(
        revision(protocol),
        key,
        'Synthetic',
        jsonSchema,
        signal,
        fetch,
      );
      const probe = languageCall(
        revision(protocol),
        key,
        'Test',
        jsonSchema,
        signal,
        fetch,
        undefined,
        true,
      );
      const probeSettles = expect(probe).rejects.toMatchObject({
        diagnostics: { inferenceFailure: 'timeout' },
      });
      await vi.advanceTimersByTimeAsync(20_001);
      await probeSettles;
      await expect(normal).resolves.toMatchObject({ text: '{"same":true}' });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

test('Anthropic messages use the requested output schema and explicit settings', async () => {
  const r = {
    ...revision('anthropic-messages'),
    settings: {
      maxOutputTokens: 120,
      thinking: 'adaptive',
      effort: 'high',
    } as const,
  };
  const transport = vi.fn<typeof fetch>(async (_input, init) => {
    expect(new Headers(init!.headers).get('x-api-key')).toBe(key);
    expect(JSON.parse(String(init!.body))).toMatchObject({
      max_tokens: 120,
      thinking: { type: 'adaptive' },
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: jsonSchema },
      },
    });
    expect(init!.redirect).toBe('manual');
    return anthropic();
  });
  expect(
    await languageCall(r, key, 'synthetic', jsonSchema, signal, transport),
  ).toMatchObject({
    text: '{"same":true}',
    tokens: { input: 20, output: 12, cacheRead: 2, cacheWrite: 4 },
  });
  expect(transport).toHaveBeenCalledTimes(1);
});

test('OpenAI-compatible schema mode and instruction mode do not double-count cached input', async () => {
  const r = revision('openai-compatible');
  const transport = vi.fn<typeof fetch>(async (_input, init) => {
    const request = JSON.parse(String(init!.body));
    expect(new Headers(init!.headers).get('authorization')).toBe(
      'Bearer ' + key,
    );
    expect(request.max_completion_tokens).toBe(120);
    if (transport.mock.calls.length === 1)
      expect(request.response_format.json_schema).toMatchObject({
        strict: true,
        schema: jsonSchema,
      });
    else {
      expect(request.response_format).toBeUndefined();
      expect(request.messages[0]).toMatchObject({ role: 'system' });
    }
    return openai();
  });
  for (const native of [true, false])
    expect(
      await languageCall(
        r,
        key,
        'synthetic',
        jsonSchema,
        signal,
        transport,
        native,
      ),
    ).toMatchObject({
      tokens: { input: 18, output: 12, cacheRead: 2, cacheWrite: null },
      reported: { amount: 21, currency: 'USD' },
    });
});

test.each(['anthropic-messages', 'openai-compatible'] as const)(
  '%s rejects redirects, honors Retry-After, and sanitizes server failures with no implicit retry',
  async (protocol) => {
    const r = revision(protocol);
    for (const [status, configuration, reason] of [
      [302, false, 'unreachable'],
      [429, false, 'unreachable'],
      [502, false, 'unreachable'],
      [403, false, 'unauthorized'],
    ] as const) {
      const transport = vi.fn<typeof fetch>(async () =>
        Response.json(
          { error: { message: key } },
          {
            status,
            headers: { 'retry-after': '3', location: 'https://other.test' },
          },
        ),
      );
      await expect(
        languageCall(r, key, 'synthetic', jsonSchema, signal, transport),
      ).rejects.toMatchObject({
        reason,
        configuration,
        message: reason,
        ...(status === 429 && { retryAfterMs: 3000 }),
      });
      expect(transport).toHaveBeenCalledTimes(1);
    }
    const timed = vi.fn<typeof fetch>(
      async (_request, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener(
            'abort',
            () => reject(init!.signal!.reason),
            { once: true },
          );
        }),
    );
    await expect(
      languageCall(
        r,
        key,
        'synthetic',
        jsonSchema,
        AbortSignal.timeout(40),
        timed,
      ),
    ).rejects.toBeInstanceOf(ProviderFailure);
    expect(timed).toHaveBeenCalledTimes(1);
  },
);
test('credential-free literal loopback sends neither constructor placeholders nor ambient auth', async () => {
  const r = revision('openai-compatible');
  if (r.target.kind !== 'remote') throw new Error();
  r.target = {
    ...r.target,
    baseAddress: 'http://[::1]:8484/v1',
    credentialId: null,
    allowInsecureLoopback: true,
  };
  const endpoint: Endpoint = {
    ...r.target,
    id: r.target.endpointId,
    name: 'Local gateway',
    version: 1,
    status: 'unchecked',
    reason: null,
    lastValidatedAtMs: null,
  };
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const headers = new Headers(init!.headers);
    for (const name of [
      'authorization',
      'cookie',
      'x-api-key',
      'proxy-authorization',
    ])
      expect(headers.get(name)).toBeNull();
    if (String(input).endsWith('/models'))
      return Response.json({
        data: [{ id: r.model, capabilities: { json_schema: true } }],
      });
    return openai();
  });
  const check = await checkProvider(
    { endpoint, profiles: [r] },
    null,
    transport,
  );
  expect(check.connection).toMatchObject({
    auth: 'not-applicable',
    status: 'valid',
  });
  expect(check.profiles[0]).toMatchObject({
    status: 'valid',
    nativeSchema: true,
    modelVerified: true,
  });
  expect(
    (
      await languageCall(
        r,
        null,
        'synthetic',
        jsonSchema,
        signal,
        transport,
        true,
      )
    ).text,
  ).toBe('{"same":true}');
});

test('validates exactly one embedding per input at the expected index and finite dimension', async () => {
  const pair = [
    { index: 1, embedding: [1, 2] },
    { index: 0, embedding: [0, 3] },
  ];
  expect(validateEmbeddings(pair, 2, 2)).toEqual([
    [0, 3],
    [1, 2],
  ]);
  expect(validateEmbeddings(pair, 1, 2)).toBeNull();
  expect(validateEmbeddings(pair, 2, 3)).toBeNull();
  expect(
    validateEmbeddings([{ index: 0, embedding: [Infinity, 2] }, pair[1]], 2, 2),
  ).toBeNull();
  expect(validateEmbeddings([pair[1], pair[1]], 2, 2)).toBeNull();
  expect(
    validateEmbeddings([{ index: 1, embedding: [0, 0] }, pair[1]], 2, 2),
  ).toBeNull();
  const r = {
    ...revision('openai-compatible'),
    settings: { dimension: 2, unitRecipeId: 'u:1', topicRecipeId: 't:1' },
  };
  const call = await embeddingCall(
    r,
    key,
    ['one', 'two'],
    signal,
    async (_input, init) => {
      expect(JSON.parse(String(init!.body))).toMatchObject({
        input: ['one', 'two'],
        dimensions: 2,
        encoding_format: 'float',
      });
      return Response.json({ data: pair, usage: { prompt_tokens: 4 } });
    },
  );
  expect(call.value).toEqual([
    [0, 3],
    [1, 2],
  ]);
});

test('rates do not infer gateway prices, charge missing counters or mix cost kinds', () => {
  const r = revision('anthropic-messages');
  const tokens = { input: 20, output: 12, cacheRead: 2, cacheWrite: 4 };
  expect(cost(r.target, r.model, tokens)).toEqual({
    costKind: 'estimate',
    amount: 256,
    currency: 'USD',
  });
  expect(cost(r.target, r.model, { ...tokens, cacheRead: null })).toMatchObject(
    { costKind: 'unknown', amount: null },
  );
  if (r.target.kind !== 'remote') throw new Error();
  const gateway = { ...r.target, baseAddress: 'https://gateway.test' };
  expect(cost(gateway, r.model, tokens)).toMatchObject({ costKind: 'unknown' });
  expect(
    cost(gateway, r.model, tokens, { amount: 127, currency: 'EUR' }),
  ).toMatchObject({ costKind: 'reported', amount: 127, currency: 'EUR' });
});

test('OpenAI uses the instruction path for a nested optional field without changing caller semantics', async () => {
  const schema = z.strictObject({
    items: z.array(z.strictObject({ label: z.string().optional() })),
  });
  const transport = vi.fn<typeof fetch>(async (_input, init) => {
    const request = JSON.parse(String(init!.body));
    expect(request.response_format).toBeUndefined();
    expect(request.messages[0]).toMatchObject({ role: 'system' });
    return Response.json({
      choices: [
        { finish_reason: 'stop', message: { content: '{"items":[{}]}' } },
      ],
    });
  });
  const result = await languageCall(
    revision('openai-compatible'),
    key,
    'synthetic',
    z.toJSONSchema(schema, { target: 'draft-7' }),
    signal,
    transport,
    true,
  );
  expect(schema.parse(JSON.parse(result.text!))).toEqual({ items: [{}] });
  expect(transport).toHaveBeenCalledTimes(1);
});

test.each(['anthropic-messages', 'openai-compatible'] as const)(
  '%s maps only explicit config errors to readiness evidence',
  async (protocol) => {
    for (const [code, param, expected] of [
      ['context_length_exceeded', 'max_tokens', false],
      ['invalid_value', 'max_tokens', false],
      ['content_policy_violation', 'messages', false],
      ['invalid_json_schema', 'response_format', false],
      ['unsupported_parameter', 'response_format', false],
      ['model_not_found', 'model', true],
      ['unsupported_value', 'reasoning_effort', true],
    ] as const) {
      for (const status of [400, 422]) {
        const result = languageCall(
          revision(protocol),
          key,
          'synthetic',
          jsonSchema,
          signal,
          async () =>
            Response.json({ error: { code, param, message: key } }, { status }),
        );
        await expect(result).rejects.toMatchObject({
          configuration: expected,
          reason:
            code === 'model_not_found'
              ? 'model-unavailable'
              : 'invalid-settings',
          message:
            code === 'model_not_found'
              ? 'model-unavailable'
              : 'invalid-settings',
        });
      }
    }
  },
);

const claude = (model: string) => ({
  ...revision('anthropic-messages'),
  model,
  settings: { effort: 'high', thinking: 'adaptive' } as const,
});
async function discoverClaude(model: string, capabilities?: unknown) {
  const r = claude(model);
  if (r.target.kind !== 'remote') throw new Error('Expected remote target');
  const endpoint: Endpoint = {
    ...r.target,
    id: r.target.endpointId,
    name: 'Anthropic',
    version: 1,
    status: 'unchecked',
    reason: null,
    lastValidatedAtMs: null,
  };
  const checked = await checkProvider(
    { endpoint, profiles: [r] },
    key,
    async () =>
      Response.json({
        data: [
          { id: model, ...(capabilities !== undefined && { capabilities }) },
        ],
        has_more: false,
      }),
  );
  return checked.profiles[0];
}
test.each([
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-sonnet-9-9',
])(
  '%s can use effort and adaptive thinking without published capability metadata',
  async (model) => {
    expect(await discoverClaude(model)).toMatchObject({
      status: 'valid',
      reason: null,
    });
    await languageCall(
      claude(model),
      key,
      'synthetic',
      jsonSchema,
      signal,
      async (_input, init) => {
        expect(JSON.parse(String(init!.body))).toMatchObject({
          model,
          output_config: { effort: 'high' },
          thinking: { type: 'adaptive' },
        });
        return anthropic();
      },
    );
  },
);
test('provider thinking and per-level effort facts override the fallback in both directions', async () => {
  expect(await discoverClaude('claude-haiku-4-5-20251001')).toMatchObject({
    status: 'invalid',
    reason: 'invalid-settings',
  });
  expect(
    await discoverClaude('claude-haiku-4-5-20251001', {
      effort: { high: { supported: true } },
      thinking: { supported: true, types: { adaptive: { supported: true } } },
    }),
  ).toMatchObject({ status: 'valid', reason: null });
  expect(
    await discoverClaude('claude-opus-5-5', {
      effort: { high: { supported: false } },
      thinking: { supported: true, types: { adaptive: { supported: true } } },
    }),
  ).toMatchObject({ status: 'invalid', reason: 'invalid-settings' });
  expect(
    await discoverClaude('claude-sonnet-5-5', {
      effort: { high: { supported: true } },
      thinking: { supported: true, types: { adaptive: { supported: false } } },
    }),
  ).toMatchObject({ status: 'invalid', reason: 'invalid-settings' });
});

test.each([
  [402, null, 'quota'],
  [400, 'insufficient_quota', 'quota'],
  [422, 'billing_hard_limit_reached', 'quota'],
  [401, null, 'unauthorized'],
  [429, null, 'rate-limited'],
  [503, null, 'server-error'],
  [400, null, 'request-rejected'],
  [422, 'gateway_unknown-code', 'request-rejected'],
  [408, null, 'provider-rejected'],
  [409, null, 'provider-rejected'],
  [413, null, 'request-rejected'],
  [413, 'context_length_exceeded', 'request-rejected'],
] as const)(
  'classifies HTTP %s with %s using ordered evidence',
  async (status, code, failureClass) => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          error: {
            code,
            message: 'Cannot accept ' + key,
            type: 'insufficient_quota',
          },
        },
        { status, headers: { 'retry-after': '180' } },
      ),
    );
    const response = languageCall(
      revision('openai-compatible'),
      key,
      'synthetic',
      jsonSchema,
      signal,
      fetch,
    );
    await expect(response).rejects.toMatchObject({
      diagnostics: {
        httpStatus: status,
        failureClass,
        providerErrorCode: code,
        retryAfterMs: 180_000,
      },
    });
    await expect(response).rejects.not.toThrow(key);
    expect(fetch).toHaveBeenCalledOnce();
  },
);

test.each([
  'input-fragment',
  key,
  'https://private.test/path',
  'aaaaaaaaaaaaaaaaaaaa123456789012345678',
  'sk-gateway-secret',
  'gpt-4.1',
  'test-endpoint',
])(
  'drops a rejected diagnostic candidate without retaining message text',
  async (code) => {
    await expect(
      languageCall(
        revision('openai-compatible'),
        key,
        'Synthetic input-fragment',
        jsonSchema,
        signal,
        async () =>
          Response.json(
            { error: { code, message: 'insufficient_quota' } },
            { status: 422 },
          ),
      ),
    ).rejects.toMatchObject({
      diagnostics: {
        failureClass: 'request-rejected',
        providerErrorCode: null,
        retryAfterMs: null,
      },
    });
  },
);

test('classifies Anthropic types and transport errors without a response', async () => {
  const r = revision('anthropic-messages');
  await expect(
    languageCall(r, key, 'Synthetic', jsonSchema, signal, async () =>
      Response.json(
        { type: 'error', error: { type: 'rate_limit_error', message: key } },
        {
          status: 400,
          headers: {
            'retry-after': new Date(Date.now() + 300_000).toUTCString(),
          },
        },
      ),
    ),
  ).rejects.toMatchObject({
    diagnostics: {
      failureClass: 'rate-limited',
      providerErrorCode: 'rate_limit_error',
    },
  });
  await expect(
    languageCall(r, key, 'Synthetic', jsonSchema, signal, async () => {
      throw new Error('Synthetic network failure ' + key);
    }),
  ).rejects.toMatchObject({
    diagnostics: { failureClass: 'network', httpStatus: null },
  });
});

test.each([
  ['length', null, '', 'truncated'],
  ['length', 'policy refusal', '', 'refusal'],
  ['content_filter', null, 'text', 'refusal'],
  ['stop', null, '  ', 'empty'],
  ['stop', null, '{"wrong": true}', null],
] as const)(
  'keeps %s stop evidence distinct from output length',
  async (finish_reason, refusal, content, reason) => {
    const response = await languageCall(
      revision('openai-compatible'),
      key,
      'Synthetic',
      jsonSchema,
      signal,
      async () =>
        Response.json({
          choices: [{ finish_reason, message: { content, refusal } }],
          usage: {
            prompt_tokens: 8,
            completion_tokens: 120,
            completion_tokens_details: { reasoning_tokens: 100 },
          },
          reported_cost: { amount_millionths: 23, currency: 'USD' },
        }),
    );
    expect(response).toMatchObject({
      text: reason === null ? content : null,
      diagnostics: {
        invalidOutputReason: reason,
        effectiveOutputLimit: 120,
        reasoningOutputTokens: 100,
      },
      tokens: { output: 120 },
      reported: { amount: 23, currency: 'USD' },
    });
  },
);
