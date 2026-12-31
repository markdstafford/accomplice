import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode, Ref } from 'react';
import { Button, IconButton } from './buttons.tsx';
import { Icon } from './keys.tsx';

export function SectionLabel({
  children,
  id,
  as: Element = 'h3',
}: {
  children: ReactNode;
  id?: string;
  as?: 'h2' | 'h3' | 'h4';
}) {
  return (
    <Element id={id} className="ac-ui-section-label">
      {children}
    </Element>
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
  return (
    <span className="ac-ui-tag">
      <span className="ac-ui-tag-label">{children}</span>
    </span>
  );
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
  action,
  onDismiss,
  ref,
}: {
  children: ReactNode;
  tone: 'warn' | 'danger';
  /** Sits at the end of the banner, level with its text. */
  action?: ReactNode;
  onDismiss?: () => void;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className="ac-ui-banner" data-tone={tone}>
      <Icon icon={CircleAlert} />
      <span className="ac-ui-banner-text">{children}</span>
      {action}
      {onDismiss && (
        <IconButton
          label="Dismiss warning"
          icon={X}
          variant="ghost"
          onClick={onDismiss}
        />
      )}
    </div>
  );
}

type RowPresentation = {
  title: string;
  state?: string | undefined;
  placeLabel?: string | undefined;
  time?: string | undefined;
  properties?: ReactNode;
  unread?: boolean;
};

export function RowPlaceLabel({ children }: { children: string }) {
  return <bdi className="ac-ui-row-place">{children}</bdi>;
}

function RowBody({
  title,
  placeLabel,
  state,
  time,
  properties,
  unread,
}: RowPresentation) {
  return (
    <>
      <span className="ac-ui-row-gutter">
        {unread && (
          <>
            <span className="ac-ui-dot" aria-hidden="true" />
            <span className="ac-ui-sr">Unread: </span>
          </>
        )}
      </span>
      <span className="ac-ui-row-text">
        <strong dir="auto">{title}</strong>
        {placeLabel && <RowPlaceLabel>{placeLabel}</RowPlaceLabel>}
        {state !== undefined && (
          <span className="ac-ui-row-summary-slot">
            <span dir="auto">{state}</span>
          </span>
        )}
      </span>
      {properties && <span className="ac-ui-row-properties">{properties}</span>}
      {time !== undefined && <time>{time}</time>}
    </>
  );
}

export function Row({
  title,
  placeLabel,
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
> &
  RowPresentation & {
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
      <RowBody {...{ title, placeLabel, state, time, properties, unread }} />
    </button>
  );
}

/** Use inside a listbox with caller-owned aria-activedescendant and selection. */
export function ListOption({
  title,
  placeLabel,
  state,
  time,
  properties,
  unread = false,
  selected,
  ...props
}: Omit<
  ComponentPropsWithRef<'div'>,
  | 'children'
  | 'title'
  | 'className'
  | 'style'
  | 'role'
  | 'aria-selected'
  | 'tabIndex'
> &
  RowPresentation & { selected: boolean }) {
  return (
    <div
      {...props}
      className="ac-ui-row"
      role="option"
      aria-selected={selected}
      data-unread={unread || undefined}
    >
      <RowBody {...{ title, placeLabel, state, time, properties, unread }} />
    </div>
  );
}

export function DetailList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  // WebKit may otherwise drop list semantics when markers are removed.
  return (
    <ul className="ac-ui-detail-list" role="list" aria-label={label}>
      {children}
    </ul>
  );
}

export function DetailListItem({
  name,
  onActivate,
  children,
}: {
  name: string;
  onActivate: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <Button variant="ghost" onClick={onActivate}>
        {name}
      </Button>
      {children}
    </li>
  );
}

/** An entry whose actions sit beside its name, with its details below. */
export function DetailEntry({
  name,
  actions,
  children,
}: {
  name: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li>
      <div className="ac-ui-detail-name">
        {name}
        {actions}
      </div>
      {children}
    </li>
  );
}

/** One line of an entry, what is wrong with it, and what to do about it. */
export function DetailLine({
  children,
  problem,
  action,
}: {
  children: ReactNode;
  problem?: string | undefined;
  action?: ReactNode;
}) {
  return (
    <div className="ac-ui-detail-line">
      <span>
        {children}
        {problem && (
          <>
            {' · '}
            <span className="ac-ui-detail-problem">{problem}</span>
          </>
        )}
      </span>
      {action}
    </div>
  );
}

export function NavItem({
  current = false,
  children,
  count,
  icon,
  disabled = false,
  onActivate,
  ref,
}: {
  current?: boolean;
  children: ReactNode;
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
  onActivate?: () => void;
  ref?: ComponentPropsWithRef<'button'>['ref'];
}) {
  return (
    <button
      ref={ref}
      className="ac-ui-nav ac-ui-button"
      data-variant="ghost"
      type="button"
      disabled={disabled}
      aria-current={current ? 'page' : undefined}
      aria-description={count === undefined ? undefined : count + ' total'}
      onClick={onActivate}
    >
      <span className="ac-ui-nav-label">
        {icon}
        {children}
      </span>
      {count !== undefined && (
        <span className="ac-ui-nav-count" aria-hidden="true">
          {count}
        </span>
      )}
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

const stateMarks = {
  empty: { tone: 'ok', icon: CircleCheck },
  waiting: { tone: 'plain', icon: Info },
  error: { tone: 'danger', icon: CircleAlert },
} as const;

type StatePaneAction = {
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
};

export function StatePane({
  kind,
  title,
  detail,
  action,
  secondaryAction,
}: {
  /** `waiting` is an empty state that is not good news: something is missing. */
  kind: 'empty' | 'waiting' | 'error';
  title: string;
  detail: string;
  action?: StatePaneAction;
  secondaryAction?: StatePaneAction;
}) {
  return (
    <div className="ac-ui-state" data-tone={stateMarks[kind].tone}>
      <Icon icon={stateMarks[kind].icon} />
      <strong>{title}</strong>
      <p>{detail}</p>
      {action && <Button onClick={action.onClick}>{action.label}</Button>}
      {secondaryAction && (
        <Button variant="ghost" onClick={secondaryAction.onClick}>
          {secondaryAction.label}
        </Button>
      )}
    </div>
  );
}

/** Known progress. Say the amount in text beside it; `max` 0 means not yet known. */
export function ProgressBar({
  label,
  value,
  max,
}: {
  label: string;
  value: number;
  max: number;
}) {
  return (
    <progress
      className="ac-ui-progress"
      aria-label={label}
      value={max > 0 ? Math.min(value, max) : 0}
      max={max > 0 ? max : 1}
    />
  );
}

export function Skeleton({
  kind,
  label = 'Loading',
  decorative = false,
}: {
  kind: 'row' | 'preview';
  label?: string;
  decorative?: boolean;
}) {
  return (
    <div
      role={decorative ? undefined : 'status'}
      aria-hidden={decorative || undefined}
      className="ac-ui-skeleton"
      data-kind={kind}
    >
      {!decorative && <span className="ac-ui-sr">{label}</span>}
      <span className="ac-ui-skeleton-line" aria-hidden="true" />
      <span className="ac-ui-skeleton-line" aria-hidden="true" />
      {kind === 'preview' && (
        <span className="ac-ui-skeleton-line" aria-hidden="true" />
      )}
    </div>
  );
}
