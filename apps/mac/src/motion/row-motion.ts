import { useRowEffects, type RowMotionPlayback } from '@accomplice/ui';
import { useMemo, type RefObject } from 'react';
import type { ViewPresentation } from '../live/use-live-view.js';
import type { ViewRow } from '@accomplice/contract';
import { itemKey } from '../live/reducer.js';

export function useRowMotion(
  view: Extract<ViewPresentation, { status: 'live' }> | undefined,
  playback: RowMotionPlayback,
  list: RefObject<HTMLDivElement | null>,
  layer: RefObject<HTMLDivElement | null>,
  layout: string,
  preferenceKey: string,
  feedbackSlots: number,
  lingering?: { row: ViewRow; index: number } | undefined,
) {
  const lingeringRow = lingering?.row;
  const lingeringIndex = lingering?.index;
  const commit = useMemo(() => {
    if (!view) return;
    const rows = [...view.projection.items];
    if (lingeringRow && lingeringIndex !== undefined)
      rows.splice(lingeringIndex, 0, lingeringRow);
    return {
      identity: view.viewId,
      generation: view.generation,
      update: view.update,
      feedbackSlots,
      withdrawals: view.withdrawnAt,
      transitions: view.projection.transitions?.map((event) => ({
        kind: event.transition,
        key: itemKey(event.itemRef),
        related: event.related.map(itemKey),
      })),
      rows: rows.map((row) => ({
        key: itemKey(row.itemRef),
        rank:
          typeof row.fields.rank === 'number'
            ? row.fields.rank
            : view.projection.positions?.get(itemKey(row.itemRef)),
      })),
    };
  }, [view, feedbackSlots, lingeringRow, lingeringIndex]);
  useRowEffects({ commit, playback, list, layer, layout, preferenceKey });
}
