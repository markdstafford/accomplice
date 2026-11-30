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
