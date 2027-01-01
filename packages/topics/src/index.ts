export const packageName = '@accomplice/topics';
export { Topics, type TopicOptions } from './topics.js';
export {
  TopicError,
  conversationTopicProperty,
  topicMaterial,
  type Edit,
} from './catalog.js';
export { assignmentTuning } from './tuning.js';
export { computedWeight, weights } from './weight.js';
export {
  judgePrompt as topicAssignmentPrompt,
  judgment as topicAssignmentSchema,
  validateJudgments as validateTopicAssignment,
} from './assignment/judge.js';

export {
  topicAssignmentSteps,
  viewTopicAssignments,
  viewTopicNames,
} from './assignment/projection.js';
