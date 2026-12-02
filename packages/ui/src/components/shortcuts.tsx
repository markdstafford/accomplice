import { useId, type ReactNode } from 'react';

export function ShortcutGroup({
  title,
  heading: Heading = 'h2',
  children,
}: {
  title: string;
  heading?: 'h2' | 'h3';
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="ac-ui-shortcut-group" role="group" aria-labelledby={id}>
      <Heading id={id} className="ac-ui-shortcut-heading">
        {title}
      </Heading>
      {children}
    </div>
  );
}

export function ShortcutRow({
  label,
  changed,
  detail,
  editor = false,
  reset,
  feedback,
  children,
}: {
  label: string;
  changed?: boolean;
  detail: string | undefined;
  editor?: boolean;
  reset?: ReactNode;
  feedback?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="ac-ui-shortcut-row"
      data-editor={editor || undefined}
      data-changed={changed || undefined}
    >
      <div>
        <strong>{label}</strong>
        {detail && <div className="ac-ui-shortcut-detail">{detail}</div>}
      </div>
      <div className="ac-ui-shortcut-binding">{children}</div>
      {editor && (
        <>
          <div className="ac-ui-shortcut-reset">{reset}</div>
          <div className="ac-ui-shortcut-feedback">{feedback}</div>
        </>
      )}
    </div>
  );
}

export function ShortcutControls({ children }: { children: ReactNode }) {
  return <div className="ac-ui-shortcut-controls">{children}</div>;
}
