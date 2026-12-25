import type { LiveProvider } from './live/providers.js';

const viewId = 'personal-topics';
export const topicsLive: LiveProvider = {
  kind: 'topic',
  views: [viewId],
  read() {
    // This subscription carries only invalidations. Details always come from
    // the permission-fenced REST projection, never a log or stream replay.
    return {
      view: () => ({ snapshot: () => [] }),
      visibility: {
        // A content-free installation invalidation has no topic authority.
        isVisible: (id) => id === 'installation',
        denied: () => [],
        withdrawal: ({ subjectId }) => ({ kind: 'topic', id: subjectId }),
        project: ({ kind, position }, views) =>
          !views.has(viewId)
            ? []
            : kind === 'topic.presentation.changed'
              ? [
                  {
                    type: 'property',
                    itemRef: { kind: 'topic', id: 'installation' },
                    fields: {},
                    position,
                  },
                ]
              : [{ type: 'count', viewId, position, count: 0 }],
      },
    };
  },
};
