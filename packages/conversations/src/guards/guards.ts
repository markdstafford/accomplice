import { z } from 'zod';
import type { GroupingTuning } from '../tuning.js';
import type { Observation } from '../candidates/signals.js';

export const guardCode = z.enum([
  'hub',
  'automated_start',
  'recurring_start',
  'cut',
  'witness_budget',
]);
export type GuardCode = z.infer<typeof guardCode>;
export type Start = {
  kind?: 'person' | 'agent' | 'bot' | 'unknown';
  recurring?: boolean;
};

export function admitSignals(raw: readonly Observation[], a: Start, b: Start) {
  const codes = new Set<GuardCode>();
  const explicit = raw.filter((s) => {
    if (
      (s.code === 'shared_reference' || s.code === 'slack_link') &&
      (s.hubLeft || s.hubRight)
    ) {
      codes.add('hub');
      return false;
    }
    return s.code !== 'similarity';
  });
  const similarity = raw.filter((s) => s.code === 'similarity');
  if (similarity.length && !explicit.length) {
    if ([a, b].some((s) => s.kind === 'agent' || s.kind === 'bot'))
      codes.add('automated_start');
    if (a.recurring || b.recurring) codes.add('recurring_start');
    if (codes.has('automated_start') || codes.has('recurring_start'))
      return { admitted: [], codes: [...codes] };
  }
  return { admitted: [...explicit, ...similarity], codes: [...codes] };
}

const trigrams = (text: string) => {
  const chars = Array.from(
    text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' '),
  );
  const counts = new Map<string, number>();
  for (let i = 0; i + 2 < chars.length; i++) {
    const key = chars.slice(i, i + 3).join('');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};
export function trigramCosine(a: string, b: string): number {
  const left = trigrams(a),
    right = trigrams(b);
  const norm = (v: Map<string, number>) =>
    [...v.values()].reduce((sum, n) => sum + n * n, 0);
  const denom = Math.sqrt(norm(left) * norm(right));
  if (!denom) return 0;
  return (
    [...left].reduce((sum, [key, n]) => sum + n * (right.get(key) ?? 0), 0) /
    denom
  );
}

export function isRecurring(
  start: string,
  texts: Iterable<string>,
  tuning: GroupingTuning,
) {
  let count = 0;
  for (const text of texts)
    if (
      trigramCosine(start, text) >= tuning.recurrenceCosine &&
      ++count >= tuning.recurrenceCount
    )
      return true;
  return false;
}
