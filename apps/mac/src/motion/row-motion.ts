import { useRowEffects, type RowMotionPlayback } from '@accomplice/ui';
import { useMemo, type RefObject } from 'react';
import type { ViewPresentation } from '../live/use-live-view.js';
import type { ViewRow } from '@accomplice/contract';
import { occurrenceKey } from '../live/occurrences.js';
import { itemKey } from '../live/reducer.js';

export function useRowMotion(
  view: Extract<ViewPresentation, { status: 'live' }> | undefined,
  playback: RowMotionPlayback,
  list: RefObject<HTMLDivElement | null>,
  layer: RefObject<HTMLDivElement | null>,
  layout: string,
  preferenceKey: string,
  feedbackSlots: number,
  occurrences?: readonly ViewRow[] | undefined,
) {
  const commit = useMemo(() => {
    if (!view) return;
    const rows = occurrences ?? view.projection.items;
    const grouped = !!view.projection.groups;
    const withdrawals = grouped
      ? new Map(
          rows.flatMap((row) => {
            const position = view.withdrawnAt.get(itemKey(row.itemRef));
            return position === undefined
              ? []
              : [[occurrenceKey(row), position] as const];
          }),
        )
      : view.withdrawnAt;
    return {
      identity: view.viewId,
      generation: view.generation,
      update: view.update,
      feedbackSlots,
      withdrawals,
      transitions: grouped
        ? undefined
        : view.projection.transitions?.map((event) => ({
            kind: event.transition,
            key: itemKey(event.itemRef),
            related: event.related.map(itemKey),
          })),
      rows: rows.map((row) => ({
        key: occurrenceKey(row),
        rank:
          typeof row.fields.rank === 'number'
            ? row.fields.rank
            : view.projection.positions?.get(itemKey(row.itemRef)),
      })),
    };
  }, [view, feedbackSlots, occurrences]);
  useRowEffects({ commit, playback, list, layer, layout, preferenceKey });
}
