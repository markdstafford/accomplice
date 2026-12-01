import { useId, type ReactNode } from 'react';

export function ShortcutGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="ac-ui-shortcut-group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export function ShortcutRow({
  label,
  changed,
  detail,
  children,
}: {
  label: string;
  changed?: boolean;
  detail: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="ac-ui-shortcut-row" data-changed={changed || undefined}>
      <div>
        <strong>{label}</strong>
        {detail && <div className="ac-ui-shortcut-detail">{detail}</div>}
      </div>
      <ShortcutControls>{children}</ShortcutControls>
    </div>
  );
}

export function ShortcutControls({ children }: { children: ReactNode }) {
  return <div className="ac-ui-shortcut-controls">{children}</div>;
}
