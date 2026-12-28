import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { Row } from './queue.js';

export type ModelCandidate = Readonly<
  Pick<
    Row,
    | 'id'
    | 'key'
    | 'type'
    | 'payload'
    | 'lastTriggerSeq'
    | 'runAfter'
    | 'notBefore'
    | 'state'
  >
>;

export type ModelRank = {
  address: string;
  live: number;
  latest: number | null;
  step: number;
  destination?: string;
};

/** One service-owned overlay; absence means use the existing Jobs policy. */
export interface ReadyModelWork {
  retire?(tx: DatabaseTransaction, candidate: ModelCandidate): void;
  optedIn?(candidate: ModelCandidate): boolean;
  /** Future jobs that can still affect a ready send (for example, ask debounce). */
  sendDebounceTypes?: readonly string[];
  snapshot(
    db: ReadDatabase,
    candidates: readonly ModelCandidate[],
    now: number,
    // A dispatch snapshot can distinguish a due cross-destination contender
    // from one that cannot reserve its connection. Clock readiness ignores this.
    destinationReady?: (destination: string) => boolean,
    turn?: { id: number },
  ): {
    ranks: ReadonlyMap<number, ModelRank | null>;
    checkpointAt?: number;
    checkpoint?: () => void;
  };
}

export const compareModelRank = (a: ModelRank, b: ModelRank) =>
  b.live - a.live ||
  (b.latest ?? -Infinity) - (a.latest ?? -Infinity) ||
  (a.address < b.address ? -1 : a.address > b.address ? 1 : 0) ||
  a.step - b.step;
