import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { GroupingTuning } from '../tuning.js';

export const observation = z.strictObject({
  code: z.enum([
    'shared_reference',
    'slack_link',
    'relayed_event',
    'similarity',
  ]),
  left: z.string(),
  right: z.string(),
  marker: z.string().optional(),
  hubLeft: z.boolean().optional(),
  hubRight: z.boolean().optional(),
  score: z.number().min(-1).max(1).optional(),
  space: z.string().optional(),
  versions: z.tuple([z.int().nonnegative(), z.int().nonnegative()]).optional(),
});
export type Observation = z.infer<typeof observation>;
export type ReferenceTarget = {
  namespace: string;
  identifier: string;
  nativeEvent?: string | null;
};
export const referenceKey = (r: ReferenceTarget) =>
  JSON.stringify([r.namespace, r.identifier]);
export const eventKey = (r: ReferenceTarget) =>
  r.nativeEvent
    ? JSON.stringify([r.namespace, r.identifier, r.nativeEvent])
    : undefined;
export const pairOf = (a: string, b: string): [string, string] =>
  a < b ? [a, b] : [b, a];
export const workKey = (kind: string, ...operands: string[]) =>
  `conversations.grouping.${kind}:${createHash('sha256').update(JSON.stringify(operands)).digest('hex')}`;

export interface Citation {
  unit: string;
  message: string;
  at: number;
}

export function qualifiesReference(
  a: Citation,
  b: Citation,
  bucket: Iterable<Citation>,
  tuning: GroupingTuning,
): boolean {
  const newer = Math.max(a.at, b.at);
  const cutoff = newer - tuning.referenceWindowMs;
  if (Math.min(a.at, b.at) < cutoff) return false;
  const units = new Set<string>();
  for (const citation of bucket) {
    if (citation.at >= cutoff && citation.at <= newer) {
      units.add(citation.unit);
      if (units.size > tuning.referenceUnitLimit) return false;
    }
  }
  return true;
}

export const activityGap = (
  a: { start: number; end: number },
  b: { start: number; end: number },
) => Math.max(0, a.start - b.end, b.start - a.end);

export function qualifiesSimilarity(
  score: number,
  gapMs: number,
  sharedPerson: boolean,
  tuning: GroupingTuning,
) {
  return (
    Number.isFinite(score) &&
    score >= tuning.similarityCosine &&
    score <= 1 &&
    gapMs >= 0 &&
    gapMs <= tuning.similarityWindowMs &&
    sharedPerson
  );
}
