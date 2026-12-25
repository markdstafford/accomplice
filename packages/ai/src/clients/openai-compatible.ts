import OpenAI from 'openai';
import { z } from 'zod';
import type { Destination, Settings } from '../config.js';
import { count, reportedCost } from '../rates.js';
import {
  REMOTE_INFERENCE_TIMEOUT_MS,
  secureFetch,
  type AiFetch,
} from './transport.js';
import type { OutputDiagnostics } from '../outcomes.js';

export function openAi(
  destination: Destination,
  key: string | null,
  fetchPort?: AiFetch,
) {
  return new OpenAI({
    apiKey: key ?? 'loopback-no-auth',
    baseURL: destination.baseAddress,
    organization: null,
    project: null,
    logLevel: 'off',
    maxRetries: 0,
    fetch: secureFetch(destination, fetchPort),
  });
}
// Restrict strict mode to the simple closed subset we can prove compatible.
// In particular, Zod .optional() omits the field from "required"; coercing it
// to nullable would change what the caller's Zod schema accepts.
function strictCompatible(value: unknown, root = true): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const node = value as Record<string, unknown>;
  const allowed = (keys: string[]) =>
    Object.keys(node).every(
      (key) =>
        keys.includes(key) ||
        key === '$schema' ||
        key === 'description' ||
        key === 'title',
    );
  if (node.type === 'object') {
    if (
      !allowed(['type', 'properties', 'required', 'additionalProperties']) ||
      node.additionalProperties !== false ||
      !node.properties ||
      typeof node.properties !== 'object' ||
      Array.isArray(node.properties)
    )
      return false;
    const entries = Object.entries(node.properties);
    const required = node.required ?? [];
    return (
      Array.isArray(required) &&
      entries.length === required.length &&
      entries.every(
        ([key, property]) =>
          required.includes(key) && strictCompatible(property, false),
      )
    );
  }
  if (root) return false;
  if (node.type === 'array')
    return allowed(['type', 'items']) && strictCompatible(node.items, false);
  if (Array.isArray(node.anyOf))
    return (
      allowed(['anyOf']) &&
      node.anyOf.every((item) => strictCompatible(item, false))
    );
  return (
    allowed(['type']) &&
    ['string', 'boolean', 'number', 'integer', 'null'].some(
      (type) => type === node.type,
    )
  );
}

export async function chat(
  client: ReturnType<typeof openAi>,
  model: string,
  settings: Settings,
  prompt: string,
  schema: Record<string, unknown>,
  schemaMode: boolean,
  signal: AbortSignal,
  timeout = REMOTE_INFERENCE_TIMEOUT_MS,
) {
  if ('dimension' in settings) throw new Error('Language settings expected');
  const strictMode = schemaMode && strictCompatible(schema);
  const response = await client.chat.completions.create(
    {
      model,
      messages: strictMode
        ? [{ role: 'user', content: prompt }]
        : [
            {
              role: 'system',
              content:
                'Return only JSON matching this schema: ' +
                JSON.stringify(schema),
            },
            { role: 'user', content: prompt },
          ],
      ...(settings.effort &&
        settings.effort !== 'max' && { reasoning_effort: settings.effort }),
      ...(settings.maxOutputTokens && {
        max_completion_tokens: settings.maxOutputTokens,
      }),
      ...(strictMode && {
        response_format: {
          type: 'json_schema' as const,
          json_schema: { name: 'task_result', strict: true, schema },
        },
      }),
    },
    { signal, timeout },
  );
  const usage = response?.usage;
  const total = count(usage?.prompt_tokens);
  const cacheRead = count(usage?.prompt_tokens_details?.cached_tokens);
  const choice = response?.choices?.[0];
  const content = choice?.message?.content;
  const text = typeof content === 'string' ? content : null;
  const diagnostics: OutputDiagnostics = {
    invalidOutputReason:
      choice?.message?.refusal || choice?.finish_reason === 'content_filter'
        ? 'refusal'
        : choice?.finish_reason === 'length'
          ? 'truncated'
          : content != null && typeof content !== 'string'
            ? 'schema-mismatch'
            : !text?.trim()
              ? 'empty'
              : choice?.finish_reason !== 'stop'
                ? 'schema-mismatch'
                : null,
    effectiveOutputLimit: settings.maxOutputTokens ?? null,
    reasoningOutputTokens: count(
      usage?.completion_tokens_details?.reasoning_tokens,
    ),
  };
  return {
    text: diagnostics.invalidOutputReason === null ? text : null,
    diagnostics,
    tokens: {
      input:
        total !== null && cacheRead !== null && total >= cacheRead
          ? total - cacheRead
          : cacheRead === null
            ? total
            : null,
      output: count(usage?.completion_tokens),
      cacheRead,
      cacheWrite: null,
    },
    reported: reportedCost(
      (response as unknown as { reported_cost?: unknown } | null)
        ?.reported_cost,
    ),
  };
}

const vectors = z.array(
  z.object({ index: z.int().nonnegative(), embedding: z.array(z.number()) }),
);
export function validateEmbeddings(
  data: unknown,
  expected: number,
  dimension: number,
): number[][] | null {
  const parsed = vectors.safeParse(data);
  if (!parsed.success || parsed.data.length !== expected) return null;
  const ordered = [...parsed.data].sort((a, b) => a.index - b.index);
  return ordered.every(
    (row, i) =>
      row.index === i &&
      row.embedding.length === dimension &&
      row.embedding.some((component) => component !== 0),
  )
    ? ordered.map((row) => row.embedding)
    : null;
}
export async function embeddings(
  client: ReturnType<typeof openAi>,
  model: string,
  inputs: string[],
  dimension: number,
  signal: AbortSignal,
  timeout = REMOTE_INFERENCE_TIMEOUT_MS,
) {
  const response = await client.embeddings.create(
    { model, input: inputs, dimensions: dimension, encoding_format: 'float' },
    { signal, timeout },
  );
  const value = validateEmbeddings(response?.data, inputs.length, dimension);
  const diagnostics: OutputDiagnostics = {
    invalidOutputReason: value === null ? 'schema-mismatch' : null,
    effectiveOutputLimit: null,
    reasoningOutputTokens: null,
  };
  return {
    value,
    diagnostics,
    tokens: {
      input: count(response?.usage?.prompt_tokens),
      output: null,
      cacheRead: null,
      cacheWrite: null,
    },
    reported: reportedCost(
      (response as unknown as { reported_cost?: unknown } | null)
        ?.reported_cost,
    ),
  };
}
