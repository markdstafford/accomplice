import {
  defaultMotionPreference,
  motionSpeed,
  motionStyle,
} from '@accomplice/contract';
import type { ConfigRecord } from '@accomplice/store';

export const motionValues = motionStyle.options.map((style, index) => ({
  style,
  speeds: {
    slide: motionSpeed.options[index]!,
    lift: motionSpeed.options[index + 1]!,
    crossfade: motionSpeed.options[4 - index]!,
  },
}));

const defaults = defaultMotionPreference.speeds;
export const invalidMotionValues: readonly ConfigRecord['value'][] = [
  'slide',
  { style: 'spring', speeds: defaults },
  { style: 'highlight-then-move', speeds: defaults },
  { style: 'lift', speeds: { ...defaults, lift: 'medium' } },
  { style: 'calm', speeds: { ...defaults, calm: 'normal' } },
  { style: 'slide', speeds: { slide: 'normal', lift: 'fast' } },
  { style: 'slide', speeds: defaults, extra: true },
  { style: 'slide' },
  { speeds: defaults },
  null,
];
