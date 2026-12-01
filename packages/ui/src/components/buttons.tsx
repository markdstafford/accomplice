import * as TogglePrimitive from '@radix-ui/react-toggle';
import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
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
    | 'name'
    | 'value'
    | 'aria-label'
    | 'aria-describedby'
  > & {
    children: ReactNode;
    ref?: Ref<HTMLButtonElement>;
  };

function guard(blocked: boolean, handler?: ButtonProps['onClick']) {
  return (event: MouseEvent<HTMLButtonElement>) => {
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
  onClick,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className="ac-ui-button"
      data-variant={variant}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      type={type}
      onClick={guard(busy || disabled, onClick)}
    >
      {busy && <span className="ac-ui-busy" aria-hidden="true" />}
      {children}
    </button>
  );
}

type IconButtonProps = ActionProps & {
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
    ref,
    className: 'ac-ui-button ac-ui-icon-button',
    'data-variant': variant,
    'aria-label': label,
    'aria-disabled': blocked || undefined,
    'aria-busy': busy || undefined,
    'aria-keyshortcuts': shortcut,
    type: 'button' as const,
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
            onClick={guard(blocked)}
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
  onUndo: () => void;
  nextHint?: KeyHint | undefined;
}) {
  return (
    <div className="ac-ui-undo">
      <span>
        {action}: <strong>{title}</strong>
      </span>
      <Button onClick={onUndo}>
        Undo {nextHint && <Keys hint={nextHint} />}
      </Button>
    </div>
  );
}
