import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { ArrowLeft } from 'lucide-react';
import { Icon } from './keys.tsx';
import { Button } from './buttons.tsx';
import { Checkbox } from './choices.tsx';
import { NavItem, Tag } from './display.tsx';
import { Select } from './menus.tsx';
import { OverlayScope } from './overlays.tsx';
import { ShellToolbar } from './shell.tsx';

export type SetupSectionState = {
  status: 'pending' | 'completed' | 'skipped';
  source?: string;
};

export function SettingsHeading({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="ac-ui-settings-heading">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function SettingsActions({
  children,
  pinned = false,
}: {
  children: ReactNode;
  /** Keep the page's way forward in sight while its content scrolls. */
  pinned?: boolean;
}) {
  return (
    <div className="ac-ui-settings-actions" data-pinned={pinned || undefined}>
      {children}
    </div>
  );
}

export function SettingsPage({
  title,
  sections,
  current,
  select,
  back,
  heading,
  children,
  nativeDrag = false,
  setup,
  actions,
  as: Content = 'main',
}: {
  title: string;
  sections: readonly string[];
  current: string;
  select: (section: string) => void;
  back?: (() => void) | undefined;
  setup?: Readonly<Partial<Record<string, SetupSectionState>>> | undefined;
  actions?: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
  nativeDrag?: boolean;
  as?: 'main' | 'section';
}) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <OverlayScope target={target}>
      <div className="ac-ui-settings">
        <ShellToolbar
          nativeDrag={nativeDrag}
          controls={null}
          search={null}
          actions={actions}
          title={
            <h1 ref={heading} tabIndex={-1}>
              {title}
            </h1>
          }
        />
        <nav
          className="ac-ui-settings-nav"
          data-setup={!!setup}
          aria-label={setup ? 'Get started steps' : 'Settings sections'}
          onKeyDown={(event) => {
            if (
              !setup ||
              ![
                'ArrowDown',
                'ArrowUp',
                'ArrowLeft',
                'ArrowRight',
                'Home',
                'End',
              ].includes(event.key)
            )
              return;
            const buttons = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                'button:not(:disabled)',
              ),
            ];
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            if (index < 0) return;
            const forward =
              event.key === 'ArrowRight' || event.key === 'ArrowDown';
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : (index + (forward ? 1 : buttons.length - 1)) %
                    buttons.length;
            event.preventDefault();
            buttons[next]?.focus();
          }}
        >
          {back && (
            <NavItem icon={<Icon icon={ArrowLeft} />} onActivate={back}>
              Back to app
            </NavItem>
          )}
          {sections.map((section) => (
            <NavItem
              key={section}
              current={section === current}
              onActivate={() => select(section)}
              icon={
                setup?.[section] && (
                  <span
                    className="ac-ui-setup-mark"
                    data-status={setup[section].status}
                    aria-hidden={
                      setup[section].status !== 'completed' || undefined
                    }
                    role={
                      setup[section].status === 'completed' ? 'img' : undefined
                    }
                    aria-label={
                      setup[section].status === 'completed'
                        ? 'Completed'
                        : undefined
                    }
                  >
                    {setup[section].status === 'completed' ? '✓' : '○'}
                  </span>
                )
              }
            >
              {section}
              {setup?.[section]?.source && <Tag>{setup[section].source}</Tag>}
              {setup?.[section]?.status === 'skipped' && (
                <span className="ac-ui-setup-status">Skipped</span>
              )}
            </NavItem>
          ))}
        </nav>
        <Content
          key={current}
          className="ac-ui-settings-scroll"
          aria-label={title}
        >
          <div className="ac-ui-settings-content">{children}</div>
        </Content>
        <div ref={setTarget} />
      </div>
    </OverlayScope>
  );
}

export type FieldFeedback =
  | { kind: 'pending' | 'unavailable'; detail?: string }
  | { kind: 'failed'; detail?: string; retry?: () => void }
  | { kind: 'saved'; at: number };

// Null reserves room during idle states on fields that save on change.
type FeedbackSlot = FieldFeedback | null | undefined;

const savedMs = 2200;

export function FieldNote({ feedback }: { feedback?: FeedbackSlot }) {
  const [expired, setExpired] =
    useState<Extract<FieldFeedback, { kind: 'saved' }>['at']>();
  const saved = feedback?.kind === 'saved' ? feedback.at : undefined;
  // Mounting a field with a previously confirmed value is not a new save.
  const previouslySaved = useRef(saved).current;
  useEffect(() => {
    if (saved === undefined || saved === previouslySaved) return;
    const timer = setTimeout(
      () => setExpired(saved),
      Math.max(0, saved + savedMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [previouslySaved, saved]);
  const visible =
    saved !== undefined &&
    saved !== previouslySaved &&
    expired !== saved &&
    Date.now() - saved < savedMs;
  const status = feedback?.kind;
  return (
    <div className="ac-ui-field-note" data-feedback={status}>
      <span role="status">
        {feedback?.kind === 'pending' && (feedback.detail ?? 'Saving…')}
        {feedback?.kind === 'failed' && (feedback.detail ?? 'Could not save')}
        {feedback?.kind === 'unavailable' && (feedback.detail ?? 'Unavailable')}
        {visible && (
          <span className="ac-ui-field-saved" key={saved}>
            Saved
          </span>
        )}
      </span>
      {feedback?.kind === 'failed' && feedback.retry && (
        <Button variant="ghost" onClick={feedback.retry}>
          Retry save
        </Button>
      )}
    </div>
  );
}

export function SettingsControl({
  children,
  feedback,
}: {
  children: ReactNode;
  feedback?: FeedbackSlot;
}) {
  return (
    <div
      className="ac-ui-settings-control"
      data-feedback-slot={feedback !== undefined || undefined}
    >
      <div className="ac-ui-settings-input">{children}</div>
      <FieldNote feedback={feedback} />
    </div>
  );
}

export function ChoiceField({
  feedback,
  ...props
}: Parameters<typeof Select>[0] & {
  feedback?: FeedbackSlot;
}) {
  const id = useId();
  return (
    <div className="ac-ui-settings-field">
      <label htmlFor={id}>{props.label}</label>
      <SettingsControl feedback={feedback}>
        <Select {...props} id={id} />
      </SettingsControl>
    </div>
  );
}

export function DataTable({
  label,
  children,
  fields = false,
}: {
  label: string;
  children: ReactNode;
  fields?: boolean;
}) {
  const table = (
    <table
      role="table"
      aria-label={label}
      className="ac-ui-data-table"
      data-fields={fields}
    >
      {children}
    </table>
  );
  return fields ? (
    table
  ) : (
    <div
      className="ac-ui-table-scroll"
      role="region"
      aria-label={label + ' table'}
      tabIndex={0}
    >
      {table}
    </div>
  );
}

export function ChecklistStep({
  title,
  current,
  complete,
  open,
  toggle,
  headingRef,
  children,
}: {
  title: string;
  current: boolean;
  complete: boolean;
  open: boolean;
  toggle: () => void;
  headingRef?: RefObject<HTMLHeadingElement | null> | undefined;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <li
      className="ac-ui-checklist-step"
      data-current={current}
      data-complete={complete}
    >
      <h3 tabIndex={-1} ref={headingRef}>
        <Button
          variant="ghost"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
        >
          {complete && <span aria-hidden="true">✓</span>}
          {title}
        </Button>
      </h3>
      <span>
        {complete ? 'Done locally' : current ? 'Current step' : 'Not done'}
      </span>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </li>
  );
}

export function Checklist({ children }: { children: ReactNode }) {
  return <ol className="ac-ui-checklist">{children}</ol>;
}

export function CodeExcerpt({ children }: { children: ReactNode }) {
  return <pre className="ac-ui-code-excerpt">{children}</pre>;
}

export function CheckField({
  label,
  ...props
}: Parameters<typeof Checkbox>[0]) {
  return (
    <div className="ac-ui-settings-field">
      <span aria-hidden="true">{label}</span>
      <SettingsControl>
        <Checkbox {...props} label={label} />
      </SettingsControl>
    </div>
  );
}

/** A Settings text control aligned with ChoiceField and its feedback slot. */
export function SettingsTextField({
  label,
  feedback,
  multiline,
  help = [],
  children,
  ...input
}: Pick<
  React.InputHTMLAttributes<HTMLInputElement>,
  | 'onBlur'
  | 'onChange'
  | 'onKeyDown'
  | 'inputMode'
  | 'value'
  | 'disabled'
  | 'maxLength'
  | 'required'
  | 'readOnly'
  | 'defaultValue'
> & {
  label: string;
  feedback?: FeedbackSlot;
  multiline?: boolean;
  /** What to know about the field, a line each. Read out with the field. */
  help?: readonly string[];
  /** What the field has come to, below its help. */
  children?: ReactNode;
}) {
  const id = useId();
  const described = {
    ...input,
    'aria-describedby':
      help.map((_, index) => id + '-help-' + index).join(' ') || undefined,
  };
  return (
    <div className="ac-ui-settings-field">
      <label htmlFor={id}>{label}</label>
      <SettingsControl feedback={feedback}>
        {multiline ? (
          <textarea
            id={id}
            className="ac-ui-input ac-ui-settings-textarea"
            rows={3}
            {...(described as React.TextareaHTMLAttributes<HTMLTextAreaElement>)}
          />
        ) : (
          <input id={id} className="ac-ui-input" {...described} />
        )}
        {help.map((line, index) => (
          <p
            key={index}
            id={id + '-help-' + index}
            className="ac-ui-form-message"
          >
            {line}
          </p>
        ))}
        {children}
      </SettingsControl>
    </div>
  );
}

export function SettingsField({
  label,
  children,
  feedback,
}: {
  label: string;
  children: ReactNode;
  feedback?: FeedbackSlot;
}) {
  const id = useId();
  return (
    <div className="ac-ui-settings-field" role="group" aria-labelledby={id}>
      <span id={id}>{label}</span>
      <SettingsControl feedback={feedback}>{children}</SettingsControl>
    </div>
  );
}
