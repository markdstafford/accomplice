import * as TogglePrimitive from '@radix-ui/react-toggle';
import type {
  ButtonHTMLAttributes,
  ReactNode,
  Ref,
  SyntheticEvent,
} from 'react';
import type { LucideIcon } from 'lucide-react';
import { Icon, Keys } from './keys.tsx';
import type { KeyHint } from './keys.tsx';
import { Tooltip } from './overlays.tsx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ActionProps = {
  variant?: ButtonVariant;
  busy?: boolean;
  disabled?: boolean;
};
type ButtonProps = ActionProps &
  Pick<
    ButtonHTMLAttributes<HTMLButtonElement>,
    | 'type'
    | 'onClick'
    | 'id'
    | 'aria-expanded'
    | 'aria-controls'
    | 'aria-selected'
    | 'aria-pressed'
    | 'role'
    | 'tabIndex'
    | 'onKeyDown'
    | 'name'
    | 'value'
    | 'aria-label'
    | 'aria-disabled'
    | 'aria-describedby'
    | 'aria-keyshortcuts'
  > & {
    tone?: 'accent' | 'danger';
    children: ReactNode;
    ref?: Ref<HTMLButtonElement>;
  };

function guard<Event extends SyntheticEvent>(
  blocked: boolean,
  handler?: (event: Event) => void,
) {
  return (event: Event) => {
    if (blocked) {
      event.preventDefault();
      event.stopPropagation();
    } else handler?.(event);
  };
}

export function Button({
  children,
  variant = 'secondary',
  busy = false,
  disabled = false,
  type = 'button',
  tone,
  onClick,
  'aria-disabled': ariaDisabled,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className="ac-ui-button ac-ui-action-button"
      data-variant={variant}
      data-tone={variant === 'ghost' ? tone : undefined}
      disabled={disabled}
      aria-disabled={busy || ariaDisabled}
      aria-busy={busy || undefined}
      type={type}
      onClick={guard(
        busy || disabled || ariaDisabled === true || ariaDisabled === 'true',
        onClick,
      )}
    >
      {busy && <span className="ac-ui-busy" aria-hidden="true" />}
      <span className="ac-ui-button-label">{children}</span>
    </button>
  );
}

/** Beside a label, for work the control reports but does not block on. */
export function Spinner() {
  return <span className="ac-ui-busy" aria-hidden="true" />;
}

type IconTriggerProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  | 'type'
  | 'children'
  | 'title'
  | 'style'
  | 'className'
  | 'disabled'
  | 'onClick'
  | 'aria-disabled'
  | 'aria-busy'
  | 'aria-label'
  | 'aria-pressed'
  | 'aria-keyshortcuts'
>;

type IconButtonProps = IconTriggerProps &
  ActionProps & {
    label: string;
    icon: LucideIcon;
    hint?: KeyHint;
    /** Supply only if the caller really binds this shortcut. */
    shortcut?: string;
    ref?: Ref<HTMLButtonElement>;
  } & (
    | {
        onClick?: ButtonProps['onClick'];
        pressed?: never;
        onPressedChange?: never;
      }
    | {
        pressed: boolean;
        onPressedChange: (pressed: boolean) => void;
        onClick?: never;
      }
  );

export function IconButton({
  label,
  icon,
  hint,
  shortcut,
  pressed,
  onPressedChange,
  onClick,
  variant = 'secondary',
  busy = false,
  disabled = false,
  ref,
  onPointerDown,
  onPointerUp,
  onKeyDown,
  onContextMenu,
  ...triggerProps
}: IconButtonProps) {
  if (!label.trim())
    throw new TypeError('IconButton requires a nonblank label');
  const blocked = busy || disabled;
  const content = (
    <>
      {busy ? (
        <span className="ac-ui-busy" aria-hidden="true" />
      ) : (
        <Icon icon={icon} />
      )}
    </>
  );
  const props = {
    ...triggerProps,
    ref,
    className: 'ac-ui-button ac-ui-action-button ac-ui-icon-button',
    'data-variant': variant,
    'aria-label': label,
    'aria-disabled': blocked || undefined,
    'aria-busy': busy || undefined,
    'aria-keyshortcuts': shortcut,
    'data-action-disabled': disabled || undefined,
    type: 'button' as const,
    onPointerDown: guard(blocked, onPointerDown),
    onPointerUp: guard(blocked, onPointerUp),
    onContextMenu: guard(blocked, onContextMenu),
    onKeyDown: ((event) => {
      const { key } = event;
      guard(blocked && key !== 'Tab' && key !== 'Escape', onKeyDown)(event);
    }) satisfies IconTriggerProps['onKeyDown'],
  };
  return (
    <Tooltip
      label={label}
      hint={hint}
      trigger={
        pressed === undefined ? (
          <button {...props} onClick={guard(blocked, onClick)}>
            {content}
          </button>
        ) : (
          // Keep the trigger focusable for its tooltip. Prevent the click's
          // default action to also block Radix's composed press handler.
          <TogglePrimitive.Root
            {...props}
            pressed={pressed}
            onPressedChange={onPressedChange}
            onClick={guard(blocked, onClick)}
          >
            {content}
          </TogglePrimitive.Root>
        )
      }
    />
  );
}

export function UndoMarker({
  action,
  title,
  onUndo,
  nextHint,
}: {
  action: string;
  title: string;
  onUndo?: (() => void) | undefined;
  nextHint?: KeyHint | undefined;
}) {
  return (
    <div className="ac-ui-undo">
      <span>
        {action}: <strong>{title}</strong>
      </span>
      {onUndo && (
        <Button onClick={onUndo}>
          Undo {nextHint && <Keys hint={nextHint} />}
        </Button>
      )}
    </div>
  );
}
