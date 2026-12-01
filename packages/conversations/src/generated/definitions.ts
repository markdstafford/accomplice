import type { Properties } from '@accomplice/properties';

export const shortTask = 'conversation-properties';
export const summaryTask = 'conversation-summary';
export type GeneratedTask = typeof shortTask | typeof summaryTask;

export const generatedNames = {
  [shortTask]: ['title', 'state', 'mover', 'outcome', 'progress'],
  [summaryTask]: ['summary'],
} as const;
export const generatedTasks = [shortTask, summaryTask] as const;

export function registerGenerated(properties: Properties) {
  const common = {
    itemKind: 'conversation',
    origin: 'model',
    scope: 'shared',
  } as const;
  for (const name of ['title', 'state', 'outcome', 'progress', 'summary'])
    properties.defineProperty({ ...common, name, kind: 'text' });
  properties.defineProperty({
    ...common,
    name: 'mover',
    kind: 'reference',
    targetKind: 'participant',
    multiple: true,
  });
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
