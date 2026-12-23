import * as Primitive from '@radix-ui/react-toast';
import { createPortal } from 'react-dom';
import type { Ref } from 'react';
import { useNoticeArea, useOverlayTarget } from './overlays.tsx';
import { Button } from './buttons.tsx';
import { Keys, type KeyHint } from './keys.tsx';

type NoticeContent = {
  message: string;
  onDismiss: () => void;
  duration?: number | undefined;
  toastRef?: Ref<HTMLLIElement> | undefined;
  action?:
    { label: string; run: () => void; hint?: KeyHint | undefined } | undefined;
};

export type Notice = NoticeContent & { id: string };

export function ToastStack({
  notices,
  viewportRef,
}: {
  notices: readonly Notice[];
  viewportRef?: Ref<HTMLOListElement> | undefined;
}) {
  const scope = useOverlayTarget();
  const area = useNoticeArea();
  const target = area ?? scope;
  if (!target || !notices.length) return null;
  // A kept place holds one line, so it shows only the newest notice.
  const shown = area ? notices.slice(0, 1) : notices;
  return createPortal(
    <Primitive.Provider announcerContainer={target}>
      {shown.map(({ id, message, onDismiss, duration, toastRef, action }) => (
        <Primitive.Root
          key={id}
          open
          type="background"
          duration={duration}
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
      ))}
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

export function Toast({
  viewportRef,
  ...notice
}: NoticeContent & {
  viewportRef?: Ref<HTMLOListElement> | undefined;
}) {
  return (
    <ToastStack
      notices={[{ id: 'toast', ...notice }]}
      viewportRef={viewportRef}
    />
  );
}
