import * as Primitive from '@radix-ui/react-toast';
import { createPortal } from 'react-dom';
import type { Ref } from 'react';
import { useOverlayTarget } from './overlays.tsx';

export function Toast({
  message,
  onDismiss,
  duration,
  viewportRef,
  toastRef,
}: {
  message: string;
  onDismiss: () => void;
  duration?: number;
  viewportRef?: Ref<HTMLOListElement>;
  toastRef?: Ref<HTMLLIElement>;
}) {
  const target = useOverlayTarget();
  if (!target) return null;
  return createPortal(
    <Primitive.Provider duration={duration} announcerContainer={target}>
      <Primitive.Root
        open
        type="background"
        onOpenChange={(open) => {
          if (!open) onDismiss();
        }}
        className="ac-ui-toast ac-ui-overlay"
        ref={toastRef}
        tabIndex={-1}
      >
        <Primitive.Description>{message}</Primitive.Description>
      </Primitive.Root>
      <Primitive.Viewport
        label="Notifications"
        hotkey={[]}
        className="ac-ui-toast-viewport"
        ref={viewportRef}
      />
    </Primitive.Provider>,
    target,
  );
}
