import type { LifecycleState } from './state.js';
import { lifecycleDefaults } from './tuning.js';

type Slot<T> =
  | { state: 'set'; stale: boolean; value: T }
  | { state: 'pending' | 'empty'; stale: boolean };
export function isEligibleForSummarizing(
  row: {
    lifecycleState: Slot<LifecycleState>;
    lastQualifyingActivityAt: Slot<number>;
  },
  now: number,
  boundary = lifecycleDefaults.summarizingMs,
): boolean {
  const { lifecycleState: state, lastQualifyingActivityAt: date } = row;
  return (
    state.state === 'set' &&
    !state.stale &&
    state.value !== 'active' &&
    date.state === 'set' &&
    !date.stale &&
    now - date.value >= boundary
  );
}
