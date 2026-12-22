import type {
  Properties,
  PropertyDefinitionInput,
} from '@accomplice/properties';

export const shortTask = 'conversation-properties';
export const summaryTask = 'conversation-summary';
export type GeneratedTask = typeof shortTask | typeof summaryTask;

export const generatedNames = {
  [shortTask]: ['title', 'state', 'mover', 'outcome', 'progress'],
  [summaryTask]: ['summary'],
} as const;
export const generatedTasks = [shortTask, summaryTask] as const;

const common = {
  itemKind: 'conversation',
  origin: 'model',
  scope: 'shared',
} as const;
export const conversationGeneratedProperties = [
  ...['title', 'state', 'outcome', 'progress', 'summary'].map(
    (name) =>
      ({
        ...common,
        name,
        kind: 'text',
        textProjection: 'validated-markdown',
      }) as const,
  ),
  {
    ...common,
    name: 'mover',
    kind: 'reference',
    targetKind: 'participant',
    multiple: true,
  },
] as const satisfies readonly PropertyDefinitionInput[];

export function registerGenerated(properties: Properties) {
  for (const definition of conversationGeneratedProperties)
    properties.defineProperty(definition);
  return {
    [shortTask]: properties.registerModelBatch(
      common.itemKind,
      generatedNames[shortTask],
    ),
    [summaryTask]: properties.registerModelBatch(
      common.itemKind,
      generatedNames[summaryTask],
    ),
  };
}
