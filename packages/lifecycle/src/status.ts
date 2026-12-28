import { z } from 'zod';

const witness = z.strictObject({
  kind: z.enum(['message', 'activity']),
  id: z.uuid(),
});
export const evidenceSchema = z.strictObject({
  verdict: z.enum(['achieved', 'abandoned', 'unachieved_again', 'unsettled']),
  witnesses: z.array(witness).max(8),
});
export const evidenceAnswer = z.preprocess(
  (value) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter(([key]) => key !== 'reason'),
        )
      : value,
  evidenceSchema,
);
export type OutcomeEvidence = z.infer<typeof evidenceSchema>;
const key = ({ kind, id }: z.infer<typeof witness>) => kind + ':' + id;

export function validEvidence(
  value: OutcomeEvidence,
  inputs: readonly z.infer<typeof witness>[],
) {
  if (!value.witnesses.length && value.verdict !== 'unsettled') return false;
  const allowed = new Set(inputs.map(key));
  return value.witnesses.every((entry) => allowed.delete(key(entry)));
}

export type OutcomeStatus = 'achieved' | 'abandoned' | 'unachieved';
export function outcomeStatus(
  verdict: OutcomeEvidence['verdict'],
): OutcomeStatus {
  return verdict === 'achieved' || verdict === 'abandoned'
    ? verdict
    : 'unachieved';
}
