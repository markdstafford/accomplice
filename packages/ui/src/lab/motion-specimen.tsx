import { useMemo, useRef } from 'react';
import { RowEffects, RowList, useRowEffects } from '../index.ts';
import type { RowMotionPlayback } from '../index.ts';

const fixture = [
  { key: 'draft', title: 'Draft agenda', rank: 10 },
  { key: 'layout', title: 'Sketch layout', rank: 20 },
  { key: 'checklist', title: 'Review checklist', rank: 30 },
];
type Action = 'Arrive' | 'Move' | 'Leave' | 'Reset';
export const motionActions: readonly Action[] = [
  'Arrive',
  'Move',
  'Leave',
  'Reset',
];
export const initialMotion = {
  identity: 'motion specimen',
  rows: fixture,
  generation: 0,
  update: false,
};

export function changeMotion(state: typeof initialMotion, action: Action) {
  const { rows } = state;
  const update = (next: typeof rows) => ({
    ...state,
    rows: next,
    update: true,
  });
  switch (action) {
    case 'Reset':
      return { ...initialMotion, generation: state.generation + 1 };
    case 'Arrive':
      return rows.some((row) => row.key === 'notes')
        ? state
        : update([...rows, { key: 'notes', title: 'Share notes', rank: 40 }]);
    case 'Move':
      return update(
        rows
          .map((row) =>
            row.key === 'checklist'
              ? { ...row, rank: row.rank === 30 ? 0 : 30 }
              : row,
          )
          .sort((a, b) => a.rank - b.rank),
      );
    case 'Leave':
      return update(
        rows.filter(
          (row) =>
            row.key !==
            (rows.some((row) => row.key === 'notes') ? 'notes' : 'layout'),
        ),
      );
  }
}

export function MotionSpecimen({
  commit,
  playback,
  layout,
  preferenceKey,
}: {
  commit: typeof initialMotion;
  playback: RowMotionPlayback;
  layout: string;
  preferenceKey: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const projection = useMemo(
    () => ({
      ...commit,
      rows: commit.rows.map(({ key, rank }) => ({ key, rank })),
    }),
    [commit],
  );
  useRowEffects({
    commit: projection,
    playback,
    list,
    layer,
    layout,
    preferenceKey,
  });
  return (
    <section className="ui-lab-motion-specimen">
      <h3>Row motion specimen</h3>
      <RowList ref={list} role="list" aria-label="Invented rows">
        {commit.rows.map(({ key, title }) => (
          <div
            key={key}
            className="ac-ui-row"
            data-row-key={key}
            role="listitem"
          >
            {title}
          </div>
        ))}
        <RowEffects ref={layer} />
      </RowList>
    </section>
  );
}
