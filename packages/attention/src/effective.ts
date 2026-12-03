import type { AttentionImportance, AttentionValue } from '@accomplice/contract';

interface Values {
  attention: AttentionValue;
  importance: AttentionImportance;
}
const corrected = (computed: Values): Values => computed;
const suppressed = (value: Values): Values => value;

/** Corrections and choices are identity operations until #20. */
export const effective = (computed: Values) => suppressed(corrected(computed));
