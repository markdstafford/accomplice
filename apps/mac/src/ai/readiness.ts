import { aiTasks, type RouteOutput } from '@accomplice/contract';

type Route = RouteOutput<'listAiRoutes'>['items'][number];

/** `setup` waits for the user; `unavailable` was set up and is not working. */
export type AiReadiness = 'ready' | 'setup' | 'unavailable';

const languageTasks = aiTasks.filter((task) => task !== 'embedding');
const brokenReasons: ReadonlySet<Route['reason']> = new Set([
  'unauthorized',
  'unreachable',
  'model-unavailable',
  'operation-unsupported',
  'runtime-unavailable',
]);

/** Embeddings are optional, so they never hold language features back. */
export function aiReadiness(routes: readonly Route[]): AiReadiness {
  const waiting = languageTasks
    .map((task) => routes.find((route) => route.task === task))
    .filter((route) => route?.status !== 'ready');
  if (!waiting.length) return 'ready';
  return waiting.every((route) => route && brokenReasons.has(route.reason))
    ? 'unavailable'
    : 'setup';
}
