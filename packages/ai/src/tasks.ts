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

/** Minimum total completion headroom offered by each routed task. */
export const languageOutputNeeds = {
  'grouping-judge': 4096,
  'conversation-properties': 4096,
  'conversation-summary': 4096,
  'outcome-evidence': 1200,
  'topic-assignment': 4096,
  attention: 8192,
} as const satisfies Record<Exclude<Task, 'embedding'>, number>;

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
