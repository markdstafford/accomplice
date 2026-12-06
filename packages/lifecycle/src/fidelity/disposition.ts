import type { OriginalsResult } from '@accomplice/sources';

export const initialRetryMs = 30_000;

/** Unknown access consumes no provider attempt. Keep its persisted recheck
 * cadence rather than accumulate scheduler jitter on each wake. */
export function unknownAclRetryAt(due: number, now: number): number {
  return (
    due +
    initialRetryMs * (1 + Math.floor(Math.max(0, now - due) / initialRetryMs))
  );
}

export type MissingReason = 'deleted' | 'not_visible' | 'unknown';
export function recoveryDisposition(
  result: OriginalsResult,
  attempts: number,
  now: number,
) {
  const original =
    result.status === 'retryable' ? undefined : result.originals[0];
  if (original?.status === 'recovered') return { reason: 'recovered' } as const;
  if (original?.status === 'deleted' || original?.status === 'not_visible')
    return { reason: original.status, retryAt: null } as const;
  return {
    reason: 'unknown',
    retryAt: Math.max(
      now + Math.min(3_600_000, initialRetryMs * 2 ** Math.min(attempts, 7)),
      result.status === 'retryable' ? (result.retryAt ?? 0) : 0,
    ),
  } as const;
}
