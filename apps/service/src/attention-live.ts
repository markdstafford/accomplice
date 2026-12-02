import {
  currentConversationBinding,
  currentConversationRow,
  hasCurrentConversationMessage,
} from '@accomplice/conversations';
import type { LiveProvider } from './live/providers.js';

const judgmentChange = 'attention.judgment.changed';
const rowId = /^r-[A-Za-z0-9_-]{43}$/;

/** Detail invalidations are independent of subscribed view membership. */
export const attentionLive: LiveProvider = {
  kind: 'conversation',
  views: [],
  read(db) {
    const binding = currentConversationBinding(db);
    return {
      view: () => ({ snapshot: () => [] }),
      visibility: {
        isVisible: (id) =>
          !!binding &&
          rowId.test(id) &&
          !!currentConversationRow(db, binding, id.slice(2)) &&
          hasCurrentConversationMessage(db, binding, id.slice(2)),
        denied: () => [],
        withdrawal: ({ subjectId }) =>
          rowId.test(subjectId)
            ? { kind: 'conversation', id: subjectId }
            : undefined,
        project: ({ kind, subjectId, position }) =>
          kind === judgmentChange && rowId.test(subjectId)
            ? [
                {
                  type: 'property',
                  itemRef: { kind: 'conversation', id: subjectId },
                  position,
                  fields: { attentionChanged: true },
                },
              ]
            : [],
      },
    };
  },
};
