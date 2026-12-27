import type { RouteOutput } from '@accomplice/contract';

type Step = Pick<
  RouteOutput<'listAiReadiness'>['items'][number],
  'check' | 'status' | 'reason' | 'runtime'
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

/** Its account or key waits for the owner. Every other pause ends by itself. */
const needsOwner = ({ runtime }: Step) =>
  runtime?.failureClass === 'unauthorized';

/** Embeddings are optional, so they never hold language features back. */
export function aiReadiness(steps: readonly Step[]): AiReadiness {
  const waiting = steps.filter(
    (step) =>
      step.check !== 'search' && (step.status !== 'ready' || needsOwner(step)),
  );
  if (!waiting.length) return 'ready';
  return waiting.every(
    (step) =>
      step.status === 'off' ||
      brokenReasons.has(step.reason) ||
      needsOwner(step),
  )
    ? 'unavailable'
    : 'setup';
}
