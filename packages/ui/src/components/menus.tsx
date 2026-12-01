import * as Context from '@radix-ui/react-context-menu';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { Icon, Keys } from './keys.tsx';
import type { KeyHint } from './keys.tsx';
import type { ChoiceOption } from './choices.tsx';
import { useOverlayTarget } from './overlays.tsx';

export type MenuOption = ChoiceOption & { hint?: KeyHint };
type ChoiceMenu = {
  label: string;
  options: readonly MenuOption[];
  value: string;
  onValueChange: (value: string) => void;
};

export function Select({
  label,
  options,
  value: selection,
  onValueChange,
  disabled,
}: ChoiceMenu & { disabled?: boolean }) {
  const target = useOverlayTarget();
  const hints = useId();
  return (
    <SelectPrimitive.Root
      value={selection}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        aria-label={label}
        className="ac-ui-button"
        data-variant="secondary"
      >
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon asChild>
          <span>
            <Icon icon={ChevronDown} />
          </span>
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      {target && (
        <SelectPrimitive.Portal container={target}>
          <SelectPrimitive.Content
            aria-label={label}
            className="ac-ui-overlay ac-ui-select"
            position="popper"
            sideOffset={8}
            collisionPadding={8}
          >
            <SelectPrimitive.Viewport>
              {options.map(({ value, label, disabled, hint }, index) => (
                <SelectPrimitive.Item
                  key={value}
                  value={value}
                  disabled={disabled}
                  textValue={label}
                  aria-selected={value === selection}
                  aria-describedby={hint ? `${hints}-${index}` : undefined}
                  className="ac-ui-option"
                >
                  <span className="ac-ui-option-mark">
                    <SelectPrimitive.ItemIndicator>
                      <Icon icon={Check} />
                    </SelectPrimitive.ItemIndicator>
                  </span>
                  <SelectPrimitive.ItemText>{label}</SelectPrimitive.ItemText>
                  {hint && <Keys hint={hint} id={`${hints}-${index}`} />}
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      )}
    </SelectPrimitive.Root>
  );
}

export function Menu({
  trigger,
  label,
  value,
  options,
  onValueChange,
}: ChoiceMenu & { trigger: ReactElement }) {
  const target = useOverlayTarget();
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      {target && (
        <Dropdown.Portal container={target}>
          <Dropdown.Content
            aria-labelledby={undefined}
            aria-label={label}
            className="ac-ui-overlay ac-ui-dropdown"
            sideOffset={8}
            collisionPadding={8}
          >
            <Dropdown.RadioGroup value={value} onValueChange={onValueChange}>
              {options.map(({ value, label, hint, disabled }) => (
                <Dropdown.RadioItem
                  key={value}
                  value={value}
                  textValue={label}
                  disabled={disabled}
                  className="ac-ui-option"
                >
                  <span className="ac-ui-option-mark">
                    <Dropdown.ItemIndicator>
                      <Icon icon={Check} />
                    </Dropdown.ItemIndicator>
                  </span>
                  <span>{label}</span>
                  {hint && <Keys hint={hint} />}
                </Dropdown.RadioItem>
              ))}
            </Dropdown.RadioGroup>
          </Dropdown.Content>
        </Dropdown.Portal>
      )}
    </Dropdown.Root>
  );
}

export function ContextMenu({
  label,
  triggerLabel,
  value,
  options,
  onValueChange,
}: ChoiceMenu & { triggerLabel: string }) {
  const target = useOverlayTarget();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  function openFromKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (!(
      event.key === 'ContextMenu' ||
      (event.key === 'F10' && event.shiftKey) ||
      event.key === 'Enter' ||
      event.key === ' '
    ))
      return;
    event.preventDefault();
    openAtTrigger(event.currentTarget);
  }
  function openAtTrigger(button: HTMLButtonElement) {
    const bounds = button.getBoundingClientRect();
    button.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: bounds.left,
        clientY: bounds.bottom,
      }),
    );
  }
  return (
    <Context.Root onOpenChange={setOpen}>
      <Context.Trigger asChild>
        <button
          type="button"
          className="ac-ui-button"
          data-variant="secondary"
          aria-haspopup="menu"
          aria-expanded={open}
          ref={trigger}
          onKeyDown={openFromKeyboard}
          onClick={(event) => openAtTrigger(event.currentTarget)}
        >
          {triggerLabel}
        </button>
      </Context.Trigger>
      {target && (
        <Context.Portal container={target}>
          <Context.Content
            aria-label={label}
            className="ac-ui-overlay ac-ui-context"
            collisionPadding={8}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <Context.RadioGroup value={value} onValueChange={onValueChange}>
              {options.map(({ value, label, hint, disabled }) => (
                <Context.RadioItem
                  key={value}
                  value={value}
                  textValue={label}
                  disabled={disabled}
                  className="ac-ui-option"
                >
                  <span className="ac-ui-option-mark">
                    <Context.ItemIndicator>
                      <Icon icon={Check} />
                    </Context.ItemIndicator>
                  </span>
                  <span>{label}</span>
                  {hint && <Keys hint={hint} />}
                </Context.RadioItem>
              ))}
            </Context.RadioGroup>
          </Context.Content>
        </Context.Portal>
      )}
    </Context.Root>
  );
}
