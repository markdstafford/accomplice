export const packageName = '@accomplice/conversations';
export {
  Conversations,
  ConversationUnavailable,
  type ConversationScope,
} from './conversations.js';
export { registerConversationTuning, defaultGaps } from './tuning.js';
export { InvalidConversationOperation } from './identity/proof.js';
export type { JoinEvidence } from './identity/mutations.js';
export type { LinkInput } from './links/links.js';
