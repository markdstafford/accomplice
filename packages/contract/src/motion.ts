import { z } from 'zod';

export const motionStyle = z.enum([
  'slide',
  'spring',
  'crossfade',
  'highlight-then-move',
  'calm',
]);
export type MotionStyle = z.infer<typeof motionStyle>;
export const defaultMotionStyle: MotionStyle = 'slide';
