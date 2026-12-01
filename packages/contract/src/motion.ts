import { z } from 'zod';

export const motionStyle = z.enum(['slide', 'lift', 'crossfade', 'calm']);
export type MotionStyle = z.infer<typeof motionStyle>;
export const motionSpeed = z.enum([
  'slow',
  'relaxed',
  'normal',
  'brisk',
  'fast',
]);
export type MotionSpeed = z.infer<typeof motionSpeed>;

export const motionPreference = z.strictObject({
  style: motionStyle,
  speeds: z.strictObject({
    slide: motionSpeed,
    lift: motionSpeed,
    crossfade: motionSpeed,
  }),
});
export type MotionPreferenceValue = z.infer<typeof motionPreference>;

export const defaultMotionStyle = 'slide';
export const defaultMotionPreference: MotionPreferenceValue = {
  style: defaultMotionStyle,
  speeds: { slide: 'normal', lift: 'normal', crossfade: 'normal' },
};
