export const packageName = '@accomplice/attention';
export { Attention, type AttentionOptions } from './asks/coordinator.js';
export type { AskProfile } from './asks/inputs.js';
export { asksTiming } from './tuning.js';

export {
  readViewAttention,
  readViewAttentionSteps,
  AttentionJudgments,
  type JudgmentOptions,
} from './judgments.js';
export { defaultPolicy } from './policy/default-policy.js';
export { contributorKind } from './signals/assemble.js';
export { judgmentTiming } from './tuning.js';
export {
  adaptReview,
  evaluateDefaults,
  hasNormalizedInputs,
  type ReviewCase,
  type EvaluatedCase,
} from './evaluation.js';
export {
  evaluateCase,
  evaluationCacheValue,
  type EvaluationCall,
} from './evaluation-model.js';
export type { ItemSignals, SignalTopic } from './signals/types.js';
export {
  openDwellThresholdMs,
  type AttentionCommand,
} from './actions/commands.js';
export {
  attentionActionReadable,
  readAttentionHistory,
} from './actions/record.js';
export { listImportantPlaceIds } from './profile/places.js';
export { attentionProjectionReadable } from './actions/scopes.js';
export { lastOpenedAt } from './actions/last-opened.js';
export { readPreviewAsks } from './asks/view-read.js';
