import type { RowMotionPlayback } from './motion-controls.tsx';

type Change = 'enter' | 'leave' | 'move';
type Track = {
  target: 'row' | 'before' | 'tint';
  frames: Keyframe[];
  duration: number;
  easing: string;
};

const base = { slide: 280, lift: 1000, crossfade: 360 } as const;
const multiplier = {
  slow: 2,
  relaxed: 1.5,
  normal: 1,
  brisk: 0.75,
  fast: 0.5,
} as const;
const tintDuration = 1800;
const shift = (x: number, y: number) => `translate(${x}px, ${y}px)`;
const atRest = shift(0, 0);
const fadeOut = [{ opacity: 1 }, { opacity: 0 }];
const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
const enlarged = 'scale(var(--ui-row-lift-scale))';
const shadow = 'var(--ui-row-lift-shadow), var(--ui-row-ring)';
const liftOff = 0.22;
const touchDown = 0.78;
const liftEasing = 'ease-in-out';
// Ease each phase, not the timeline: the offsets stay at 22% and 78% of elapsed time.
const liftPhases = [0, liftOff, touchDown, 1].map((offset) => ({
  offset,
  easing: liftEasing,
}));
const noShadow = '0 0 0 transparent, var(--ui-row-ring)';

/** Resolve the scoped CSS token once per playback batch before passing it to WAAPI. */
export function rowMotionEasing(scope: HTMLElement) {
  let easeUiOut: string | undefined;
  return (easing: string) =>
    easing === '--ease-ui-out'
      ? (easeUiOut ??=
          getComputedStyle(scope).getPropertyValue(easing).trim() || 'ease-out')
      : easing;
}

export function rowMotionTracks(
  playback: RowMotionPlayback,
  change: Change,
  changed: boolean,
  x = 0,
  y = 0,
): Track[] {
  if (playback.style === 'calm')
    return change === 'leave' || !changed
      ? []
      : [
          {
            target: 'tint',
            frames: [
              { opacity: 1, offset: 0 },
              { opacity: 1, offset: 0.3 },
              { opacity: 0, offset: 1 },
            ],
            duration: tintDuration,
            easing: 'linear',
          },
        ];

  const { style, speed } = playback;
  const duration = base[style] * multiplier[speed];
  const target = change === 'leave' ? 'before' : 'row';
  const travel = shift(x, y);
  if (style === 'crossfade') {
    return [
      ...(change === 'move' && changed
        ? [
            {
              target: 'before' as const,
              frames: fadeOut,
              duration,
              easing: 'ease-out',
            },
          ]
        : []),
      {
        target,
        frames: change === 'leave' ? fadeOut : fadeIn,
        duration,
        easing: change === 'leave' ? 'ease-out' : 'ease-in',
      },
    ];
  }

  if (change === 'move' && style === 'slide') {
    return [
      {
        target,
        frames: [{ transform: travel }, { transform: atRest }],
        duration,
        easing: '--ease-ui-out',
      },
    ];
  }

  if (change === 'move' && !changed) {
    return [
      {
        target,
        frames: liftPhases.map((phase) => ({
          ...phase,
          transform: phase.offset < touchDown ? travel : atRest,
        })),
        duration,
        easing: 'linear',
      },
    ];
  }

  let frames: Keyframe[];
  if (style === 'slide') {
    const exit = change === 'leave';
    frames = [
      {
        transform: exit ? atRest : 'translateX(calc(-1 * var(--spacing-ui-3)))',
        opacity: exit ? 1 : 0,
      },
      {
        transform: exit ? 'translateX(var(--spacing-ui-3))' : atRest,
        opacity: exit ? 0 : 1,
      },
    ];
  } else if (change === 'move') {
    frames = [
      { transform: `${travel} scale(1)`, boxShadow: noShadow },
      { transform: `${travel} ${enlarged}`, boxShadow: shadow },
      { transform: `${atRest} ${enlarged}`, boxShadow: shadow },
      { transform: `${atRest} scale(1)`, boxShadow: noShadow },
    ].map((frame, index) => ({ ...frame, ...liftPhases[index] }));
  } else if (change === 'enter') {
    frames = [
      { transform: enlarged, boxShadow: shadow },
      { transform: 'scale(1)', boxShadow: noShadow },
    ];
  } else {
    frames = [
      { transform: 'scale(1)', boxShadow: noShadow, opacity: 1 },
      { transform: enlarged, boxShadow: shadow, opacity: 0 },
    ];
  }
  return [
    {
      target,
      frames,
      duration,
      easing:
        style === 'slide'
          ? change === 'leave'
            ? 'ease-in'
            : '--ease-ui-out'
          : change === 'move'
            ? 'linear'
            : liftEasing,
    },
  ];
}
