import type { MotionPreferenceValue } from '@accomplice/contract';
import type { RowMotionPlayback } from '@accomplice/ui';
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
  { style, speeds }: MotionPreferenceValue,
  reduced: boolean,
): RowMotionPlayback {
  return reduced || style === 'calm'
    ? { style: 'calm' }
    : { style, speed: speeds[style] };
}
