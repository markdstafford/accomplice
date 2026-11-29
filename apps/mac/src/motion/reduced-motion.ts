import type { MotionStyle } from '@accomplice/contract';
import { useSyncExternalStore } from 'react';

const query = '(prefers-reduced-motion: reduce)';
const media = () =>
  typeof matchMedia === 'function' ? matchMedia(query) : undefined;
function subscribe(update: () => void) {
  const preference = media();
  preference?.addEventListener('change', update);
  return () => preference?.removeEventListener('change', update);
}
export function useReducedMotion() {
  return useSyncExternalStore(
    subscribe,
    () => media()?.matches ?? false,
    () => false,
  );
}
export function effectiveMotion(
  choice: MotionStyle,
  reduced: boolean,
): MotionStyle {
  return reduced ? 'calm' : choice;
}
