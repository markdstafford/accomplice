import * as Dialog from '@radix-ui/react-dialog';
import { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { DesignLab } from '@accomplice/ui/lab';

function LabWindow({ close }: { close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Content
        className="ui-lab-host"
        aria-label="Design lab"
        aria-modal="true"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          heading.current?.focus();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DesignLab close={close} headingRef={heading} />
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** Call only from the Mac development-server entry. */
export function mountDesignLab(
  app: HTMLElement,
  onClose?: () => void,
): () => void {
  const previous = document.activeElement;
  const container = document.createElement('div');
  app.after(container);
  const root = createRoot(container);
  const close = () => {
    if (!container.isConnected) return;
    root.unmount();
    container.remove();
    if (
      previous instanceof HTMLElement &&
      previous.isConnected &&
      previous !== document.body
    ) {
      previous.focus({ preventScroll: true });
    }
    if (document.activeElement !== previous || previous === document.body) {
      app.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    }
    onClose?.();
  };
  root.render(<LabWindow close={close} />);
  return close;
}
