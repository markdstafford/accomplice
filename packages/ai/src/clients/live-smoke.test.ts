import { expect, test } from 'vitest';
import { z } from 'zod';
import { languageCall } from '../provider.js';

const key = process.env.ACCOMPLICE_LIVE_AI_KEY;
test.skipIf(process.env.ACCOMPLICE_LIVE_AI_SMOKE !== '1' || !key)(
  'opt-in Anthropic smoke: one synthetic structured call',
  async () => {
    const schema = z.strictObject({ sum: z.number() });
    const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' });
    delete jsonSchema.$schema;
    const model = {
      revision: {
        id: 'smoke:1',
        profileId: 'smoke',
        name: 'Synthetic smoke test',
        revisionNumber: 1,
        createdAtMs: 0,
        model:
          process.env.ACCOMPLICE_LIVE_AI_MODEL ?? 'claude-haiku-4-5-20251001',
        endpointId: null,
        settings: { maxOutputTokens: 128 },
        target: { kind: 'remote', connectionId: 'smoke' },
      },
      endpoint: {
        id: 'smoke',
        name: 'Anthropic',
        baseAddress: 'https://api.anthropic.com',
        protocol: 'anthropic-messages',
        credentialId: 'smoke',
        allowInsecureLoopback: false,
        version: 1,
        status: 'valid',
        reason: null,
        lastValidatedAtMs: null,
      },
      nativeSchema: null,
    } as const;
    const response = await languageCall(
      model,
      key!,
      'What is 2 + 2?',
      jsonSchema,
      AbortSignal.timeout(15_000),
    );
    // Do not report raw provider text or payloads on a failed smoke assertion.
    let valid = false;
    try {
      const parsed = schema.safeParse(JSON.parse(response.text ?? ''));
      valid = parsed.success && parsed.data.sum === 4;
    } catch {
      /* not JSON */
    }
    expect(valid).toBe(true);
  },
  20_000,
);
