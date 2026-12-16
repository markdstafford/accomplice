import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from './buttons.tsx';
import { Badge, ListOption } from './display.tsx';
import { SettingsHeading } from './settings.tsx';
import { RowList, RowEffects } from './shell.tsx';
import { useRowEffects } from './row-effects.ts';
import type { RowMotionPlayback } from './motion-controls.tsx';

const samples = [
  {
    key: 'agenda',
    title: 'Team offsite',
    state: 'Agenda for Friday',
    message: 'Could you review the agenda before Friday?',
    unread: true,
  },
  {
    key: 'release',
    title: 'Launch checklist',
    state: 'Two items left',
    message: 'The release notes and final screenshots are ready for review.',
    unread: false,
  },
  {
    key: 'sketch',
    title: 'Design review',
    state: 'New sketches',
    message: 'I added two layouts for the new dashboard.',
    unread: true,
  },
  {
    key: 'lunch',
    title: 'Lunch plans',
    state: 'Tomorrow at noon',
    message: 'I reserved a table for six on the patio.',
    unread: false,
  },
];
// Move one conversation at a time, including a burst between slower updates.
const beats = [400, 2150, 3300, 3610, 3980, 4300, 4800, 6250, 8450];

export function AppearancePreview({
  playback,
  layout,
}: {
  playback: RowMotionPlayback;
  layout: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const id = useId();
  const [rows, setRows] = useState(() =>
    samples.map((row, rank) => ({ ...row, rank })),
  );
  const [selected, select] = useState(samples[0]!.key);
  const [playing, play] = useState(false);
  const choice = JSON.stringify(playback);
  const previous = useRef(choice);
  useEffect(() => {
    const changed = previous.current !== choice;
    previous.current = choice;
    if (changed) {
      play(playback.style !== 'calm');
    }
    if (!playing) return;
    const timers = beats.map((at, i) =>
      window.setTimeout(() => {
        setRows((current) => {
          const next = [...current];
          const [moved] = next.splice(i % 2 === 0 ? 3 : 2, 1);
          return [{ ...moved!, rank: current[0]!.rank - 1 }, ...next];
        });
      }, at),
    );
    timers.push(window.setTimeout(() => play(false), 10000));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [playing, choice, playback.style]);
  const commit = useMemo(
    () => ({ identity: 'appearance', generation: 0, update: true, rows }),
    [rows],
  );
  useRowEffects({ commit, playback, list, layer, layout });
  const current = rows.findIndex((row) => row.key === selected);
  return (
    <>
      <SettingsHeading title="Preview">
        <Button onClick={() => play(!playing)}>
          {playing ? 'Stop' : 'Replay'}
        </Button>
      </SettingsHeading>
      <div className="ac-ui-appearance-preview">
        <RowList
          ref={list}
          tabIndex={0}
          role="listbox"
          aria-label="Sample conversations"
          aria-activedescendant={id + selected}
          onKeyDown={(event) => {
            if (
              event.altKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.nativeEvent.isComposing
            )
              return;
            const direction =
              event.key === 'j' || event.key === 'ArrowDown'
                ? 1
                : event.key === 'k' || event.key === 'ArrowUp'
                  ? -1
                  : 0;
            if (!direction) return;
            event.preventDefault();
            event.stopPropagation();
            select(rows[current + direction]?.key ?? selected);
          }}
        >
          {rows.map((row) => (
            <ListOption
              key={row.key}
              data-row-key={row.key}
              id={id + row.key}
              title={row.title}
              state={row.state}
              unread={row.unread}
              properties={
                row.key === 'agenda' ? (
                  <Badge tone="accent">input</Badge>
                ) : undefined
              }
              selected={row.key === selected}
              onClick={() => {
                select(row.key);
                list.current?.focus({ preventScroll: true });
              }}
            />
          ))}
          <RowEffects ref={layer} />
        </RowList>
        <p>{rows[current]!.message}</p>
      </div>
    </>
  );
}
