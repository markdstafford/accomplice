import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  ListOption,
  MotionControls,
  OverlayScope,
  RowEffects,
  RowList,
  useRowEffects,
} from '../index.ts';
import type { RowMotionPlayback } from '../index.ts';
import '../../styles/base.css';
import '../../styles/components.css';

const original = [
  { key: 'later', rank: 1 },
  { key: 'earlier', rank: 2 },
  { key: 'displaced', rank: 3 },
];
const moved = [
  { key: 'earlier', rank: 0 },
  { key: 'displaced', rank: 3 },
  { key: 'later', rank: 4 },
];

function Fixture() {
  const list = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const [commit, setCommit] = useState({
    rows: original,
    generation: 0,
    identity: 'overlap',
    update: false,
  });
  const [selections, setSelections] = useState(0);
  const [choice, setChoice] = useState<RowMotionPlayback>({
    style: 'lift',
    speed: 'normal',
  });
  const params = new URLSearchParams(location.search);
  const density = params.get('density') ?? 'compact';
  useRowEffects({ commit, playback: choice, layout: density, list, layer });
  return (
    <main
      data-ui-theme={params.get('theme') ?? 'light'}
      data-ui-density={density}
    >
      <OverlayScope target={portal}>
        <MotionControls
          choice={choice}
          choose={(style) => {
            setSelections((count) => count + 1);
            setChoice(
              style === 'calm' ? { style } : { style, speed: 'normal' },
            );
          }}
          chooseSpeed={(speed) => {
            if (choice.style !== 'calm') setChoice({ ...choice, speed });
          }}
        />
        <div ref={setPortal} />
      </OverlayScope>
      <output>{selections}</output>
      <Button
        onClick={() => setCommit({ ...commit, rows: moved, update: true })}
      >
        Move rows
      </Button>
      <RowList ref={list} role="listbox" aria-label="Overlap fixture">
        {commit.rows.map(({ key }) => (
          <ListOption
            key={key}
            title={key}
            selected={key === 'earlier'}
            data-row-key={key}
          />
        ))}
        <RowEffects ref={layer} />
      </RowList>
    </main>
  );
}

createRoot(document.querySelector('#root')!).render(<Fixture />);
