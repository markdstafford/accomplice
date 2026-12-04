import type {
  ApplicationDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import type { LiveProvider } from './live/providers.js';

const viewId = 'personal-profile';
const event = 'profile.invalidated';

export function profileInvalidation(db: ApplicationDatabase) {
  db.changeLog.registerKind(event, {});
  const pending = new WeakSet<DatabaseTransaction>();
  return (tx: DatabaseTransaction) => {
    if (pending.has(tx)) return;
    pending.add(tx);
    tx.recordChange({
      kind: event,
      subjectKind: 'profile',
      subjectId: 'installation',
      data: {},
      viewHints: [viewId],
    });
  };
}

// Only an invalidation crosses SSE. The permission-fenced REST snapshot
// owns all choice, search and suggestion data.
export const profileLive: LiveProvider = {
  kind: 'profile',
  views: [viewId],
  read: () => ({
    view: () => ({ snapshot: () => [] }),
    visibility: {
      isVisible: () => false,
      denied: () => [],
      withdrawal: () => undefined,
      project: ({ position }, views) =>
        views.has(viewId)
          ? [{ type: 'count', viewId, position, count: 0 }]
          : [],
    },
  }),
};
