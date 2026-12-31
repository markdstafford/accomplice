import type { FieldFeedback } from '@accomplice/ui';
import type { PreferenceField } from './preference.js';

/** What a save-on-change preference says beside its control. */
export function fieldFeedback(
  field: PreferenceField,
  retry: () => void,
): { busy: boolean; feedback: FieldFeedback | null } {
  const stage = field.intent?.stage;
  const unresolved = stage === 'uncertain';
  const pending = stage === 'writing' || stage === 'checking';
  return {
    busy: !field.available || pending || unresolved,
    feedback: pending
      ? { kind: 'pending' }
      : unresolved || stage === 'failed'
        ? {
            kind: 'failed',
            ...(unresolved && { detail: 'Not confirmed' }),
            ...(field.available && { retry }),
          }
        : !field.available
          ? { kind: 'unavailable' }
          : field.saved === undefined
            ? null
            : { kind: 'saved', at: field.saved },
  };
}
