import type { JobContext } from '@accomplice/jobs';
import { z } from 'zod';
import type { SourceHealth } from '@accomplice/contract';
import {
  identity,
  type MessageRecord,
  type RecordIdentity,
} from './records/types.js';

export const originalsRequest = z.union([
  z.strictObject({ messageIds: z.array(z.uuid()).min(1).max(100) }),
  z
    .strictObject({
      place: identity,
      from: z.int().nonnegative(),
      to: z.int().nonnegative(),
    })
    .refine(({ from, to }) => from < to && to <= 8_640_000_000_000_000),
]);
export type OriginalsRequest = z.infer<typeof originalsRequest>;
export type Original =
  | { status: 'recovered'; message: MessageRecord }
  | { status: 'deleted' | 'unavailable' | 'not_visible'; id: string };
export type CoverageLimit = Extract<
  SourceHealth['history'],
  { status: 'limited' }
>['limits'][number];
export type OriginalsResult =
  | {
      status: 'complete' | 'partial';
      originals: Original[];
      limits: CoverageLimit[];
    }
  | { status: 'retryable'; retryAt?: number };
export type CatchUpState = {
  status: 'idle' | 'checking-access' | 'recovering';
};
export interface SourceConnector {
  backfill(): { status: 'scheduled' | 'unavailable' };
  live(): SourceHealth['live'];
  catchUp(): CatchUpState;
  health(): SourceHealth | null;
  fetchOriginals(request: OriginalsRequest): Promise<OriginalsResult>;
  send?(request: {
    place: RecordIdentity;
    text: string;
    parent?: RecordIdentity;
  }): Promise<{ status: 'confirmed' | 'rejected' | 'unknown' }>;
}

/** Internal, source-owned lookup for a verified original identity (not a range). */
export type ExactOriginal = { place: RecordIdentity; nativeId: string };
/** A source hold stops an exact lookup without making a fetch disposition. */
export type ExactOriginalResult = OriginalsResult | { status: 'held' };
export type ExactOriginals = (
  target: ExactOriginal,
  stillNeeded: (db: import('@accomplice/store').ReadDatabase) => boolean,
  work?: Pick<JobContext, 'signal' | 'call'>,
) => Promise<ExactOriginalResult>;
