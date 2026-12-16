import { restoreFocusWithoutTooltip } from '@accomplice/ui';
import { useCallback, useRef, type RefObject } from 'react';

export const activeModal = () =>
  !!document.querySelector('[aria-modal="true"][data-state="open"]');

export function focusAvailable(target: HTMLElement | null | undefined) {
  if (
    !target?.isConnected ||
    target === document.body ||
    target.closest('[hidden], [aria-hidden="true"], [inert]') ||
    getComputedStyle(target).visibility === 'hidden' ||
    getComputedStyle(target).display === 'none' ||
    target.matches(':disabled')
  )
    return false;
  restoreFocusWithoutTooltip(target);
  return document.activeElement === target;
}

// Ref detachment runs before React removes the node. A stale focusin record
// cannot distinguish this from an earlier blur to the document body.
export function useRemovalFocus<T extends HTMLElement>(
  removedWithFocus: RefObject<boolean>,
  external?: RefObject<T | null>,
) {
  const own = useRef<T>(null);
  const ref = external ?? own;
  return useCallback(
    (node: T | null) => {
      if (!node && ref.current?.contains(document.activeElement))
        removedWithFocus.current = true;
      ref.current = node;
    },
    [ref, removedWithFocus],
  );
}
