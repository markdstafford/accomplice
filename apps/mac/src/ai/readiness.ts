import type { RouteOutput } from '@accomplice/contract';

type Step = Pick<
  RouteOutput<'listAiReadiness'>['items'][number],
  'check' | 'status' | 'reason'
>;

/** `setup` waits for the user; `unavailable` was set up and is not working. */
export type AiReadiness = 'ready' | 'setup' | 'unavailable';

const brokenReasons: ReadonlySet<Step['reason']> = new Set([
  'unauthorized',
  'unreachable',
  'model-unavailable',
  'operation-unsupported',
  'runtime-unavailable',
]);

/** Embeddings are optional, so they never hold language features back. */
export function aiReadiness(steps: readonly Step[]): AiReadiness {
  const waiting = steps.filter(
    ({ check, status }) => check !== 'search' && status !== 'ready',
  );
  if (!waiting.length) return 'ready';
  return waiting.every(
    ({ status, reason }) => status === 'off' || brokenReasons.has(reason),
  )
    ? 'unavailable'
    : 'setup';
}
