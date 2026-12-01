import { useRowEffects, type RowMotionPlayback } from '@accomplice/ui';
import { useMemo, type RefObject } from 'react';
import type { ViewPresentation } from '../live/use-live-view.js';
import { itemKey } from '../live/reducer.js';

export function useRowMotion(
  view: Extract<ViewPresentation, { status: 'live' }> | undefined,
  playback: RowMotionPlayback,
  list: RefObject<HTMLDivElement | null>,
  layer: RefObject<HTMLDivElement | null>,
  layout: string,
  preferenceKey: string,
) {
  const commit = useMemo(
    () =>
      view && {
        identity: view.viewId,
        generation: view.generation,
        update: view.update,
        withdrawals: view.withdrawnAt,
        rows: view.projection.items.map((row) => ({
          key: itemKey(row.itemRef),
          rank:
            typeof row.fields.rank === 'number' ? row.fields.rank : undefined,
        })),
      },
    [view],
  );
  useRowEffects({ commit, playback, list, layer, layout, preferenceKey });
}
