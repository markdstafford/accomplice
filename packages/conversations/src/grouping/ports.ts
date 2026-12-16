import type { Disposition, DomainGuards, JobContext } from '@accomplice/jobs';
import type { MaterialEvidence } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { z } from 'zod';
import type { PromptSide } from '../judge/prompt.js';

export type GroupingProvenance = {
  task: string;
  provider: string;
  model: string;
  revisionId: string;
};
export interface GroupingJudge {
  <T>(
    ctx: JobContext,
    input: string,
    schema: z.ZodType<T>,
    guards: DomainGuards,
    payload: unknown,
    validate: (value: T) => boolean,
    recipe: 'grouping-pair' | 'grouping-split' | 'grouping-cut-recheck',
    onTeamSplitStopped?: (tx: DatabaseTransaction) => void,
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | {
        kind: 'result';
        value: T;
        provenance: GroupingProvenance;
        rejectPlacement?: (tx: DatabaseTransaction) => void;
      }
  >;
}
export interface UnitEmbeddingSnapshot {
  version: number;
  side: PromptSide;
  support: MaterialEvidence[];
}
export type VectorPair =
  | { status: 'pending' | 'none' }
  | {
      status: 'ready';
      space: string;
      score: number;
      versions: [number, number];
      support: MaterialEvidence[];
    };
export interface GroupingVectors {
  changed(
    tx: DatabaseTransaction,
    id: string,
    action: 'upsert' | 'remove',
  ): number;
  compare(db: ReadDatabase, a: string, b: string): VectorPair;
  /**
   * Cheap filter for discovery: which of `others` have a stored serving vector
   * scoring at least `min` against `id`. It reads no input and checks no
   * support, so `compare` must still confirm each hit. Return undefined when
   * the answer isn't available; discovery then prepares every candidate.
   */
  near?(
    db: ReadDatabase,
    id: string,
    others: readonly string[],
    min: number,
  ): Set<string> | undefined;
}
