import Anthropic from '@anthropic-ai/sdk';
import type { Destination, Settings } from '../config.js';
import { count, reportedCost } from '../rates.js';
import { secureFetch, type AiFetch } from './transport.js';

export function anthropic(
  destination: Destination,
  key: string,
  fetchPort?: AiFetch,
) {
  return new Anthropic({
    apiKey: key,
    authToken: null,
    baseURL: destination.baseAddress,
    logLevel: 'off',
    maxRetries: 0,
    timeout: 15_000,
    fetch: secureFetch(destination, fetchPort),
  });
}
export async function messages(
  client: ReturnType<typeof anthropic>,
  model: string,
  settings: Settings,
  prompt: string,
  schema: Record<string, unknown>,
  signal: AbortSignal,
) {
  if ('dimension' in settings) throw new Error('Language settings expected');
  const response = await client.messages.create(
    {
      model,
      max_tokens: settings.maxOutputTokens ?? 4096,
      messages: [{ role: 'user', content: prompt }],
      output_config: {
        format: { type: 'json_schema', schema },
        ...(settings.effort && { effort: settings.effort }),
      },
      ...(settings.thinking && { thinking: { type: 'adaptive' as const } }),
    },
    { signal },
  );
  const usage = response.usage;
  const split = usage?.cache_creation;
  // The published rates cover the standard 5-minute cache write only.
  const cacheWrite =
    split && split.ephemeral_1h_input_tokens > 0
      ? null
      : count(usage?.cache_creation_input_tokens);
  return {
    text:
      response.stop_reason === 'end_turn'
        ? response.content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join('')
        : null,
    tokens: {
      input: count(usage?.input_tokens),
      output: count(usage?.output_tokens),
      cacheRead: count(usage?.cache_read_input_tokens),
      cacheWrite,
    },
    reported: reportedCost(
      (response as unknown as { reported_cost?: unknown }).reported_cost,
    ),
  };
}
