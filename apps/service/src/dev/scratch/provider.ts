import {
  scratchFields,
  type ItemRef,
  type ViewRow,
} from '@accomplice/contract';
import { scratchItems } from '@accomplice/store';
import type { LiveProvider } from '../../live/providers.js';
import { UnsafeProjection } from '../../live/providers.js';
import { capacity, scratchKind } from './actions.js';

const viewId = scratchKind;
const ref = (id: string): ItemRef => ({ kind: scratchKind, id });

export const scratchProvider: LiveProvider = {
  kind: scratchKind,
  views: [viewId],
  read(db, check) {
    const rows = db
      .select()
      .from(scratchItems)
      .orderBy(scratchItems.rank, scratchItems.id)
      .limit(capacity + 1)
      .all();
    if (rows.length > capacity) throw new UnsafeProjection();
    const hidden = new Set<string>();
    const positions = new Map<string, number>();
    const visible: (ViewRow & { fields: { title: string; rank: number } })[] =
      [];
    for (const row of rows) {
      check();
      if (!row.visible) {
        hidden.add(row.id);
      } else {
        positions.set(row.id, visible.length);
        visible.push({
          itemRef: ref(row.id),
          fields: scratchFields.parse({ title: row.title, rank: row.rank }),
        });
      }
    }
    return {
      view: () => ({ snapshot: () => visible }),
      visibility: {
        isVisible: (id) => positions.has(id),
        *denied() {
          for (const id of hidden) yield ref(id);
        },
        withdrawal: (row) =>
          row.kind === 'scratch.withdrawn' &&
          (hidden.has(row.subjectId) || positions.has(row.subjectId))
            ? ref(row.subjectId)
            : undefined,
        project(row, views) {
          if (!views.has(viewId)) return [];
          const { position, subjectId } = row;
          if (row.kind === 'scratch.count')
            return [{ type: 'count', position, viewId, count: visible.length }];
          const index = positions.get(subjectId);
          if (index === undefined) return [];
          const current = visible[index]!;
          const itemRef = current.itemRef;
          switch (row.kind) {
            case 'scratch.entered':
              return [
                {
                  type: 'entered',
                  position,
                  viewId,
                  itemRef,
                  index,
                  row: current,
                },
              ];
            case 'scratch.moved':
              return [
                {
                  type: 'moved',
                  position,
                  viewId,
                  itemRef,
                  index,
                  fields: { rank: current.fields.rank },
                },
              ];
            case 'scratch.property':
              return [
                {
                  type: 'property',
                  position,
                  itemRef,
                  fields: { title: current.fields.title },
                },
              ];
            default:
              throw new UnsafeProjection();
          }
        },
      },
    };
  },
};
