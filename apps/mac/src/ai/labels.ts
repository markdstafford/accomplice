import type {
  AiConfiguration,
  AiTask,
  RouteOutput,
} from '@accomplice/contract';

export type Connection = RouteOutput<'listAiConnections'>['items'][number];
export type Profile = RouteOutput<'createAiProfile'>;
export type Endpoint = RouteOutput<'listAiEndpoints'>['items'][number];
export type Step = AiConfiguration['checks'][number];

/** Usage is counted by the names that calls have always been saved under. */
export const taskLabels: Record<AiTask, string> = {
  'grouping-judge': 'Grouping judge',
  'conversation-properties': 'Conversation properties',
  'conversation-summary': 'Conversation summary',
  'outcome-evidence': 'Outcome evidence',
  'topic-assignment': 'Topic assignment',
  attention: 'Attention',
  embedding: 'Embedding',
};
