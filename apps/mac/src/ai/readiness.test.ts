import type { AiConfiguration } from '@accomplice/contract';
import { expect, test } from 'vitest';
import { createAiFixture } from '../settings/ai.test-support.js';
import { aiReadiness } from './readiness.js';

const ready = createAiFixture('connected').configure({});
const stopped = (
  change: Partial<AiConfiguration['checks'][number]>,
): AiConfiguration => ({
  ...ready,
  checks: ready.checks.map((step, i) => (i ? step : { ...step, ...change })),
});
const paused = (failureClass: 'unauthorized' | 'quota') =>
  stopped({
    runtime: { state: 'paused', failureClass, sinceMs: 1, nextCheckAtMs: null },
  });

test.each([
  ['on', ready, 'ready'],
  [
    'no model, and off',
    { ...ready, enabled: false, mainProfileId: null },
    'setup',
  ],
  ['a model, but off', { ...ready, enabled: false }, 'off'],
  [
    'off, with a model that stopped',
    { ...stopped({ status: 'invalid' }), enabled: false },
    'off',
  ],
  ['a model that stopped', stopped({ status: 'invalid' }), 'unavailable'],
  [
    'a provider without a key',
    stopped({ status: 'needs-setup', reason: 'missing-credential' }),
    'unavailable',
  ],
  ['a rejected key', paused('unauthorized'), 'unavailable'],
  ['a pause that ends by itself', paused('quota'), 'ready'],
] as const)('AI with %s', (_, configuration, expected) => {
  expect(aiReadiness(configuration)).toBe(expected);
});
