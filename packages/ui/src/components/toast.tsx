import * as Primitive from '@radix-ui/react-toast';
import { createPortal } from 'react-dom';
import type { Ref } from 'react';
import { useOverlayTarget } from './overlays.tsx';
import { Button } from './buttons.tsx';
import { Keys, type KeyHint } from './keys.tsx';

export function Toast({
  message,
  onDismiss,
  duration,
  viewportRef,
  toastRef,
  action,
}: {
  message: string;
  onDismiss: () => void;
  duration?: number;
  viewportRef?: Ref<HTMLOListElement>;
  toastRef?: Ref<HTMLLIElement>;
  action?:
    { label: string; run: () => void; hint?: KeyHint | undefined } | undefined;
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
        {action && (
          <Primitive.Action asChild altText={action.label}>
            <Button onClick={action.run}>
              {action.label} {action.hint && <Keys hint={action.hint} />}
            </Button>
          </Primitive.Action>
        )}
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
