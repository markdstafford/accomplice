export const packageName = '@accomplice/conversations';
export {
  Conversations,
  ConversationUnavailable,
  type ConversationScope,
  type ConversationProjectionObserver,
} from './conversations.js';
export { registerConversationTuning, defaultGaps } from './tuning.js';
export { InvalidConversationOperation } from './identity/proof.js';
export type { JoinEvidence } from './identity/mutations.js';
export type { LinkInput } from './links/links.js';

export type { GroupingJudge, GroupingVectors } from './grouping/ports.js';
export {
  buildPairPrompt,
  pairDecision,
  pairPromptVersion,
  validatePair,
} from './judge/prompt.js';
export type { PromptSide, PairDecision } from './judge/prompt.js';
export {
  normalizeGroupingArchive,
  evaluateGrouping,
  EvalInputError,
  type GroupingEvalCase,
} from './grouping/evaluation.js';
export type { GeneratedOptions } from './generated/jobs.js';
export { conversationOutputBudget } from './generated/recipe.js';
export { conversationGeneratedProperties } from './generated/definitions.js';

export {
  rowItemId,
  rowMaterial,
  conversationRuleProperties,
  type AuthorLookup,
} from './visibility/properties.js';
export {
  conversationProjectedRows,
  conversationProjectedMembers,
  conversationMembership,
} from './schema/conversations.js';
export {
  conversationServingRows,
  conversationServingMembers,
} from './schema/replay.js';
export {
  prepareReplaySnapshot,
  type ReplayPlanner,
  type ReplayPreparation,
} from './visibility/replay.js';

export {
  createReplayStageReader,
  type ReplayStagePlanner,
  type ReplayStageRequest,
} from './visibility/staged-plan.js';

export { captureProof, captureLastKnownProof } from './identity/proof.js';
export { componentOf } from './identity/grouping.js';

export {
  currentConversationBinding,
  conversationProjectionHold,
  conversationHistoryPosition,
  conversationMessageAuthor,
  conversationIntroductionPosition,
  currentConversationRow,
  currentConversationHasReadableMember,
  currentConversationMessages,
  currentConversationViewLookups,
  currentConversationScopeMember,
  currentConversationScopeMessages,
  currentConversationMessage,
  currentConversationAddress,
  currentConversationPage,
  currentConversationPlace,
  currentConversationHistoryImport,
  currentConversationHistoryOwesScope,
  currentConversationBootstrapping,
  currentConversationRetainsLegacy,
  conversationHistoryModelHold,
  holdConversationHistoryModels,
  conversationModelNoticePending,
  conversationLiveReplyHold,
  hasPendingOwnReply,
  captureConversationPermission,
  type ConversationBinding,
  type ActionScopeTarget,
} from './visibility/read-port.js';
