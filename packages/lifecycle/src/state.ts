import type { OutcomeStatus } from './status.js';

export type LifecycleState = 'active' | 'inactive' | 'complete';
/** Undefined is pending; null is an evaluated absence of qualifying events. */
export function lifecycleState(
  status: OutcomeStatus | undefined,
  activity: number | null | undefined,
  now: number,
  inactivityMs: number,
): LifecycleState | undefined {
  if (!status) return;
  if (status !== 'unachieved') return 'complete';
  if (activity !== undefined)
    return activity !== null && now - activity < inactivityMs
      ? 'active'
      : 'inactive';
}
