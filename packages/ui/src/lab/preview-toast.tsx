import { useCallback, useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';
import { Toast } from '../index.ts';

export type PreviewToastKind = 'saved' | 'live-view';

export function PreviewToast({
  id,
  kind,
  preview,
  scroller,
  dismiss,
}: {
  id: number;
  kind: PreviewToastKind;
  preview: HTMLElement;
  scroller: RefObject<HTMLDivElement | null>;
  dismiss: (id: number) => void;
}) {
  const [viewport, setViewport] = useState<HTMLOListElement | null>(null);
  const [toast, setToast] = useState<HTMLLIElement | null>(null);
  const close = useCallback(() => dismiss(id), [dismiss, id]);
  // Radix skips the expiry timer with Infinity, leaving focus and resize live.
  const noExpiry =
    new URLSearchParams(window.location.search).get('test-no-toast-expiry') ===
    '1';
  useLayoutEffect(() => {
    const clip = scroller.current;
    if (!viewport || !toast || !clip) return;
    function update() {
      if (!viewport || !toast || !clip) return;
      const pane = preview.getBoundingClientRect();
      const region = clip.getBoundingClientRect();
      const x = region.left + clip.clientLeft;
      const y = region.top + clip.clientTop;
      const left = Math.max(pane.left, x, 0);
      const right = Math.min(
        pane.right,
        x + clip.clientWidth,
        window.innerWidth,
      );
      const top = Math.max(pane.top, y, 0);
      const bottom = Math.min(
        pane.bottom,
        y + clip.clientHeight,
        window.innerHeight,
      );
      const width = right - left;
      if (width <= 0 || bottom <= top) {
        delete viewport.dataset.placed;
        close();
        return;
      }
      viewport.style.left = `${left}px`;
      viewport.style.width = `${width}px`;
      viewport.style.right = 'auto';
      viewport.style.bottom = `calc(${window.innerHeight - bottom}px + var(--spacing-ui-2))`;
      const bounds = toast.getBoundingClientRect();
      if (
        bounds.top < top ||
        bounds.left < left - 0.5 ||
        bounds.right > right + 0.5
      ) {
        delete viewport.dataset.placed;
        close();
      } else viewport.dataset.placed = 'true';
    }
    const observer = new ResizeObserver(update);
    observer.observe(preview);
    observer.observe(clip);
    observer.observe(toast);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [preview, scroller, close, toast, viewport]);
  return (
    <Toast
      message={
        kind === 'live-view'
          ? 'Muted: Winter planting'
          : 'Sample saved. No project data changed.'
      }
      action={
        kind === 'live-view'
          ? {
              label: 'Undo',
              run: close,
              hint: { kind: 'combination', keys: ['⌘', 'Z'] },
            }
          : undefined
      }
      onDismiss={close}
      duration={noExpiry ? Infinity : undefined}
      viewportRef={setViewport}
      toastRef={setToast}
    />
  );
}
