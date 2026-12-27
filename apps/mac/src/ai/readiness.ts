import type { AiConfiguration } from '@accomplice/contract';

/** `setup` and `off` wait for the user; `unavailable` is on and not working. */
export type AiReadiness = 'ready' | 'setup' | 'off' | 'unavailable';

/** Whether the checks that find requests can run, and if not, what is missing. */
export function aiReadiness({
  enabled,
  mainProfileId,
  checks,
}: AiConfiguration): AiReadiness {
  // Without a model there is nothing to turn on yet.
  if (mainProfileId === null) return 'setup';
  if (!enabled) return 'off';
  return checks.every(
    ({ status, runtime }) =>
      // Every other pause ends by itself.
      status === 'ready' && runtime?.failureClass !== 'unauthorized',
  )
    ? 'ready'
    : 'unavailable';
}
