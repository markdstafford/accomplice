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
export type LanguageTask = Exclude<Task, 'embedding'>;
export type Kind = 'language' | 'embedding';

/**
 * Every language step the service can run. The owner chooses a model for each
 * one. `check` and `step` key the saved choice, `task` is its usage family and
 * `output` is the completion headroom the step needs.
 */
export const checkSteps = {
  'grouping-pair': step('grouping', 'pair', 'grouping-judge', 4096),
  'grouping-split': step('grouping', 'split', 'grouping-judge', 16_384),
  'grouping-cut-recheck': step(
    'grouping',
    'cut-recheck',
    'grouping-judge',
    4096,
  ),
  properties: step('details', 'properties', 'conversation-properties', 4096),
  summary: step('summary', 'summary', 'conversation-summary', 4096),
  'outcome-evidence': step('outcome', 'evidence', 'outcome-evidence', 1200),
  'topic-assignment': step('topics', 'assignment', 'topic-assignment', 4096),
  'ask-generation': step('new-requests', 'generation', 'attention', 8192),
  'ask-reply': step('answered-requests', 'reply', 'attention', 8192),
  'unstructured-rules': step('attention', 'rules', 'attention', 8192),
} as const;

function step<
  const C extends string,
  const S extends string,
  const T extends LanguageTask,
>(check: C, key: S, task: T, output: number) {
  return {
    check,
    step: key,
    task,
    output,
    modelType: 'language',
    codec: 'json',
  } as const;
}

export type Recipe = keyof typeof checkSteps;
export const recipes = Object.keys(checkSteps) as Recipe[];
export const recipesFor = (task: LanguageTask) =>
  recipes.filter((recipe) => checkSteps[recipe].task === task);

/** Internal structured recipes are not additional routing settings. */
export const asksRecipe = {
  task: 'asks',
  routingKey: 'attention',
  steps: { generate: 'ask-generation', check: 'ask-reply' },
  promptVersion: { generate: 2, check: 3 },
} as const;

export const attentionRulesRecipe = {
  task: 'attention-rules',
  step: 'unstructured-rules',
  routingKey: 'attention',
  promptVersion: 2,
} as const;
