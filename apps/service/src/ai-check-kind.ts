import type { Recipe, Task } from '@accomplice/ai';
import type { AiCheckKind } from '@accomplice/contract';

export function aiCheckKind(task: Task, recipe?: Recipe): AiCheckKind {
  switch (task) {
    case 'attention':
      return recipe === 'ask-reply'
        ? 'answered-requests'
        : recipe === 'ask-generation'
          ? 'new-requests'
          : 'attention';
    case 'grouping-judge':
      return 'grouping';
    case 'embedding':
      return 'search';
    case 'topic-assignment':
      return 'topics';
    case 'conversation-properties':
      return 'details';
    case 'conversation-summary':
      return 'summary';
    case 'outcome-evidence':
      return 'outcome';
  }
}
