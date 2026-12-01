import { CircleAlert, CircleCheck } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Button } from './buttons.tsx';
import { Icon } from './keys.tsx';

export function SectionLabel({
  children,
  id,
}: {
  children: ReactNode;
  id?: string;
}) {
  return (
    <h3 id={id} className="ac-ui-section-label">
      {children}
    </h3>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <div className="ac-ui-card">{children}</div>;
}

export function Panel({ children }: { children: ReactNode }) {
  return <div className="ac-ui-panel">{children}</div>;
}

export type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'plain';

export function Badge({
  children,
  tone = 'plain',
  dot = false,
}: {
  children: ReactNode;
  tone?: Tone;
  dot?: boolean;
}) {
  return (
    <span className="ac-ui-badge" data-tone={tone}>
      {dot && <span className="ac-ui-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return <span className="ac-ui-tag">{children}</span>;
}

export function SelectValue({
  children,
  tone,
}: {
  children: ReactNode;
  tone: Tone;
}) {
  return (
    <span className="ac-ui-tag" data-tone={tone}>
      <span className="ac-ui-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Banner({
  children,
  tone,
}: {
  children: ReactNode;
  tone: 'warn' | 'danger';
}) {
  return (
    <div className="ac-ui-banner" data-tone={tone}>
      <Icon icon={CircleAlert} />
      {children}
    </div>
  );
}

export function Row({
  title,
  state,
  time,
  properties,
  unread = false,
  selected = false,
  onSelect,
  ...triggerProps
}: Omit<
  ComponentPropsWithRef<'button'>,
  'children' | 'title' | 'onSelect' | 'onClick' | 'className' | 'style' | 'type'
> & {
  title: string;
  state: string;
  time: string;
  properties?: ReactNode;
  unread?: boolean;
  selected?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      {...triggerProps}
      className="ac-ui-row"
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      data-unread={unread || undefined}
    >
      <span className="ac-ui-row-gutter">
        {unread && (
          <>
            <span className="ac-ui-dot" aria-hidden="true" />
            <span className="ac-ui-sr">Unread: </span>
          </>
        )}
      </span>
      <span className="ac-ui-row-text">
        <strong>{title}</strong>
        <span>{state}</span>
      </span>
      {properties && <span className="ac-ui-row-properties">{properties}</span>}
      <time>{time}</time>
    </button>
  );
}

export function NavItem({
  current = false,
  children,
  count,
  onActivate,
}: {
  current?: boolean;
  children: ReactNode;
  count?: number;
  onActivate: () => void;
}) {
  return (
    <button
      className="ac-ui-nav ac-ui-button"
      data-variant="ghost"
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={onActivate}
    >
      <span>{children}</span>
      {count !== undefined && <span className="ac-ui-nav-count">{count}</span>}
    </button>
  );
}

export function Chip({
  active = false,
  children,
  onActivate,
}: {
  active?: boolean;
  children: ReactNode;
  onActivate: () => void;
}) {
  return (
    <button
      className="ac-ui-chip ac-ui-button"
      data-variant="ghost"
      type="button"
      aria-pressed={active}
      onClick={onActivate}
    >
      {children}
    </button>
  );
}

export function StatePane({
  kind,
  title,
  detail,
  action,
}: {
  kind: 'empty' | 'error';
  title: string;
  detail: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="ac-ui-state" data-tone={kind === 'empty' ? 'ok' : 'danger'}>
      <Icon icon={kind === 'empty' ? CircleCheck : CircleAlert} />
      <strong>{title}</strong>
      <p>{detail}</p>
      {action && <Button onClick={action.onClick}>{action.label}</Button>}
    </div>
  );
}

export function Skeleton({
  kind,
  label = 'Loading',
}: {
  kind: 'row' | 'preview';
  label?: string;
}) {
  return (
    <div role="status" className="ac-ui-skeleton" data-kind={kind}>
      <span className="ac-ui-sr">{label}</span>
      <span className="ac-ui-skeleton-line" aria-hidden="true" />
      <span className="ac-ui-skeleton-line" aria-hidden="true" />
      {kind === 'preview' && (
        <span className="ac-ui-skeleton-line" aria-hidden="true" />
      )}
    </div>
  );
}
