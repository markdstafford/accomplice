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
        isVisible: () => false,
        denied: () => [],
        withdrawal: ({ subjectId }) => ({ kind: 'topic', id: subjectId }),
        project: ({ position }, views) =>
          views.has(viewId)
            ? [{ type: 'count', viewId, position, count: 0 }]
            : [],
      },
    };
  },
};
