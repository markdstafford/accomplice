import type { ErrorCode, SlackCheck, Source } from '@accomplice/contract';
import type { ActionIdentity } from '@accomplice/store';

type Binding = string | null | undefined;
export type PairVersion = readonly [Binding, Binding];
export interface SourceState {
  source: Source;
  version: PairVersion;
  readable: readonly [string | null, string | null];
  validationRetryAt?: number;
}
type Candidate = {
  kind: 'candidate';
  target?: string;
} & (
  | { check: Exclude<SlackCheck, { outcome: 'verified' }> }
  | {
      check: Extract<SlackCheck, { outcome: 'verified' }>;
      id: string;
      slots: [string, string];
    }
);
export type SourceEffect =
  | { kind: 'client-open' }
  | { kind: 'sync'; id: string }
  | Candidate
  | { kind: 'check'; id: string; version: PairVersion; check: SlackCheck }
  | { kind: 'suppress'; id: string; version: PairVersion }
  | { kind: 'disconnect'; id: string }
  | { kind: 'forget'; id: string };
export type SourceWrite = {
  action?: ActionIdentity;
  now: number;
  effect: SourceEffect;
};

export function sourceConflict(
  state:
    | { id: string; status: Source['status']; canReplaceCredentials: boolean }
    | undefined,
  id?: string,
): ErrorCode | undefined {
  if (id === undefined) return state ? 'slack_source_exists' : undefined;
  if (state?.id !== id) return 'not_found';
  if (state.status === 'connected' && !state.canReplaceCredentials)
    return 'source_state_conflict';
  return undefined;
}
