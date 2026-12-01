import { expect, test } from 'vitest';
import { rowMotionTracks } from './row-motion.ts';

const speeds = [
  ['slow', 2],
  ['relaxed', 1.5],
  ['normal', 1],
  ['brisk', 0.75],
  ['fast', 0.5],
] as const;
const styles = [
  ['slide', 280],
  ['lift', 1000],
  ['crossfade', 360],
] as const;
const changes = ['enter', 'move', 'leave'] as const;

test.each(
  styles.flatMap(([style, base]) =>
    speeds.map(([speed, multiplier]) => ({ style, base, speed, multiplier })),
  ),
)(
  '$style / $speed uses the right duration for every track',
  ({ style, base, speed, multiplier }) => {
    for (const change of changes) {
      const result = rowMotionTracks({ style, speed }, change, true);
      expect(result.length).toBeGreaterThan(0);
      for (const track of result)
        expect(track.duration).toBe(
          base *
            multiplier *
            (style === 'lift' && change === 'enter' ? 0.6 : 1),
        );
    }
  },
);

function properties(frames: Keyframe[]) {
  return [
    ...new Set(
      frames.flatMap((frame) =>
        Object.keys(frame).filter(
          (key) => key !== 'offset' && key !== 'easing',
        ),
      ),
    ),
  ].sort();
}

test.each(changes)('Slide %s', (change) => {
  const [track] = rowMotionTracks(
    { style: 'slide', speed: 'normal' },
    change,
    true,
    5,
    40,
  );
  expect(track?.target).toBe(change === 'leave' ? 'before' : 'row');
  expect(properties(track!.frames)).toEqual(
    change === 'move' ? ['transform'] : ['opacity', 'transform'],
  );
  expect(track?.easing).toBe(change === 'leave' ? 'ease-in' : '--ease-ui-out');
  expect(track?.frames.map(({ offset }) => offset)).toEqual([
    undefined,
    undefined,
  ]);
  if (change === 'enter')
    expect(track?.frames[0]?.transform).toMatch(/translateX\(calc\(-1/);
  if (change === 'move')
    expect(track?.frames[0]?.transform).toBe('translate(5px, 40px)');
  if (change === 'leave')
    expect(track?.frames[1]?.transform).toBe('translateX(var(--spacing-ui-3))');
});

test.each(changes)('Lift %s', (change) => {
  const [track] = rowMotionTracks(
    { style: 'lift', speed: 'normal' },
    change,
    true,
    5,
    40,
  );
  expect(track?.target).toBe(change === 'leave' ? 'before' : 'row');
  expect(properties(track!.frames)).toEqual(
    change === 'leave'
      ? ['boxShadow', 'opacity', 'transform']
      : ['boxShadow', 'transform'],
  );
  expect(
    track?.frames.some(({ transform }) =>
      String(transform).includes('scale(var(--ui-row-lift-scale))'),
    ),
  ).toBe(true);
  if (change === 'move') {
    expect(track?.easing).toBe('linear');
    expect(track?.frames.map(({ offset, easing }) => [offset, easing])).toEqual(
      [
        [0, 'ease-in-out'],
        [0.22, 'ease-in-out'],
        [0.78, 'ease-in-out'],
        [1, 'ease-in-out'],
      ],
    );
    expect(track?.frames.map(({ transform }) => transform)).toEqual([
      'translate(5px, 40px) scale(1)',
      'translate(5px, 40px) scale(var(--ui-row-lift-scale))',
      'translate(0px, 0px) scale(var(--ui-row-lift-scale))',
      'translate(0px, 0px) scale(1)',
    ]);
    expect(track?.frames[0]?.boxShadow).toBe(track?.frames.at(-1)?.boxShadow);
  } else {
    expect(track?.easing).toBe('ease-in-out');
    expect(track?.frames.map(({ offset }) => offset)).toEqual([
      undefined,
      undefined,
    ]);
    expect(
      track?.frames.every(({ transform }) =>
        String(transform).startsWith('scale('),
      ),
    ).toBe(true);
  }
});

test('Lift displaces neighbors with translation alone', () => {
  expect(
    rowMotionTracks({ style: 'lift', speed: 'brisk' }, 'move', false, 5, 40),
  ).toEqual([
    {
      target: 'row',
      frames: [
        { transform: 'translate(5px, 40px)', offset: 0, easing: 'ease-in-out' },
        {
          transform: 'translate(5px, 40px)',
          offset: 0.22,
          easing: 'ease-in-out',
        },
        {
          transform: 'translate(0px, 0px)',
          offset: 0.78,
          easing: 'ease-in-out',
        },
        { transform: 'translate(0px, 0px)', offset: 1, easing: 'ease-in-out' },
      ],
      duration: 750,
      easing: 'linear',
    },
  ]);
});

test.each(changes)('Crossfade %s is entirely in place', (change) => {
  const tracks = rowMotionTracks(
    { style: 'crossfade', speed: 'normal' },
    change,
    true,
    5,
    40,
  );
  expect(tracks.map(({ target }) => target)).toEqual(
    {
      enter: ['row'],
      move: ['before', 'row'],
      leave: ['before'],
    }[change],
  );
  for (const track of tracks) {
    expect(track.easing).toBe(
      track.target === 'before' ? 'ease-out' : 'ease-in',
    );
    expect(track.frames).toEqual(
      track.target === 'before'
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 1 }],
    );
  }
});

test('Crossfade displaces neighbors with only a fade at the new slot', () => {
  expect(
    rowMotionTracks(
      { style: 'crossfade', speed: 'normal' },
      'move',
      false,
      5,
      40,
    ),
  ).toEqual([
    {
      target: 'row',
      frames: [{ opacity: 0 }, { opacity: 1 }],
      duration: 360,
      easing: 'ease-in',
    },
  ]);
});

test.each(changes)(
  'Calm %s uses only a fixed tint for changed final rows',
  (change) => {
    expect(rowMotionTracks({ style: 'calm' }, change, false)).toEqual([]);
    expect(rowMotionTracks({ style: 'calm' }, change, true)).toEqual(
      change === 'leave'
        ? []
        : [
            {
              target: 'tint',
              duration: 1800,
              easing: 'linear',
              frames: [
                { opacity: 1, offset: 0 },
                { opacity: 1, offset: 0.3 },
                { opacity: 0, offset: 1 },
              ],
            },
          ],
    );
  },
);
