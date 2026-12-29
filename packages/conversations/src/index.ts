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
  pairAnswer,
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
export { generatedAimWait, type GeneratedOptions } from './generated/jobs.js';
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
  captureProof,
  captureLastKnownProof,
  lastKnownProofs,
} from './identity/proof.js';
export { componentOf } from './identity/grouping.js';

export {
  currentConversationBinding,
  currentConversationPublication,
  conversationProjectionHold,
  conversationHistoryPosition,
  conversationMessageAuthor,
  conversationIntroductionPosition,
  currentConversationRow,
  currentConversationMessages,
  currentConversationViewLookups,
  conversationVisibilityWitnesses,
  conversationViewCandidatePage,
  conversationLeadBlocks,
  conversationViewHasRow,
  currentConversationScopeMember,
  currentConversationScopeMessages,
  currentConversationMessage,
  currentConversationAddress,
  currentConversationPage,
  currentConversationPlace,
  currentConversationPlaces,
  projectedConversationScope,
  currentConversationHistoryImport,
  captureConversationPermission,
  readConversationPermission,
  type ConversationBinding,
} from './visibility/read-port.js';
// Internal service fixture wiring; not a published service diagnostic.
export type { RebuildWrite } from './visibility/replay.js';
export {
  assertBrowsePlacements,
  browsePlacementCandidates,
  proveBrowsePlacement,
  resolveBrowseCohorts,
  UnprovedBrowseProjection,
  type BrowseCohorts,
  type BrowseReconstruction,
} from './visibility/browse-routing.js';
export {
  browseCoverage,
  browseCertification,
  browseLedgerBoundary,
  browsePublicationBoundary,
  browseRouteBatches,
  browseRoutingCertified,
  browseRoutingFormat,
  certifyBrowseRouting,
  describeBrowseRoutes,
  finishBrowseRoutes,
  writeBrowseRouteBatch,
} from './identity/routing.js';

export {
  captureNormalizedBodies,
  coveredBodiesCurrent,
  generatedReferencePermits,
  normalizedBodyRevision,
  occurrenceTargets,
  type ReferenceLookup,
  type BodyBasis,
} from './generated/inputs.js';
export {
  groupingComparison,
  groupingRepairSuffix,
  groupingComparisonCap,
  type GroupingTurn,
  type ComparisonAnswer,
} from './grouping/comparison.js';
