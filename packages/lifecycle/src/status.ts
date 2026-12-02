import { z } from 'zod';

const witness = z.strictObject({
  kind: z.enum(['message', 'activity']),
  id: z.uuid(),
});
export const evidenceSchema = z.strictObject({
  verdict: z.enum(['achieved', 'abandoned', 'unachieved_again', 'unsettled']),
  witnesses: z.array(witness).max(8),
  reason: z.string().trim().min(1).max(500),
});
export type OutcomeEvidence = z.infer<typeof evidenceSchema>;
const key = ({ kind, id }: z.infer<typeof witness>) => kind + ':' + id;

export function validEvidence(
  value: OutcomeEvidence,
  inputs: readonly z.infer<typeof witness>[],
) {
  if (!value.witnesses.length && value.verdict !== 'unsettled') return false;
  if (
    [...value.reason].some((char) => {
      const code = char.charCodeAt(0);
      return (
        code === 127 ||
        (code < 32 && char !== '\n' && char !== '\r' && char !== '\t')
      );
    })
  )
    return false;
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
