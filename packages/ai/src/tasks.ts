export const tasks = [
  'grouping-judge',
  'conversation-properties',
  'conversation-summary',
  'outcome-evidence',
  'topic-assignment',
  'attention',
  'embedding',
] as const;

export type Task = (typeof tasks)[number];
export type Kind = 'language' | 'embedding';
export const taskKind = (task: Task): Kind =>
  task === 'embedding' ? 'embedding' : 'language';

/** Internal structured recipes are not additional routing settings. */
export const asksRecipe = {
  task: 'asks',
  routingKey: 'attention',
  promptVersion: { generate: 1, check: 2 },
} as const;

export const attentionRulesRecipe = {
  task: 'attention-rules',
  routingKey: 'attention',
  promptVersion: 1,
} as const;
