import * as Context from '@radix-ui/react-context-menu';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { Icon, Keys } from './keys.tsx';
import type { KeyHint } from './keys.tsx';
import type { ChoiceOption } from './choices.tsx';
import {
  restoreFocusWithoutTooltip,
  suppressReturnTooltip,
  useMenuSurface,
  useOverlayTarget,
} from './overlays.tsx';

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
  value,
  onValueChange,
  disabled,
  id,
  name,
  defaultValue,
  required,
  ref,
  placeholder,
}: Omit<ChoiceMenu, 'value' | 'onValueChange'> & {
  value?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  disabled?: boolean | undefined;
  id?: string;
  name?: string;
  defaultValue?: string | undefined;
  required?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(defaultValue ?? '');
  const selection = value ?? draft;
  const target = useOverlayTarget();
  const origin = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => origin.current!, []);
  const [open, setOpen] = useState(false);
  useMenuSurface(open);
  const hints = useId();
  return (
    <SelectPrimitive.Root
      open={open}
      onOpenChange={setOpen}
      value={selection}
      onValueChange={(next) => {
        if (value === undefined) setDraft(next);
        onValueChange?.(next);
      }}
      disabled={disabled}
      name={name}
      required={required}
    >
      <SelectPrimitive.Trigger
        id={id}
        ref={origin}
        aria-label={label}
        className="ac-ui-button"
        data-variant="secondary"
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <span>
            <Icon icon={ChevronDown} />
          </span>
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      {target && (
        <SelectPrimitive.Portal container={target}>
          <SelectPrimitive.Content
            onCloseAutoFocus={() => suppressReturnTooltip(origin.current)}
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

export type MenuItem =
  | { kind: 'separator'; id: string }
  | {
      kind: 'action';
      id: string;
      label: string;
      onSelect: (event: Event) => void;
      icon?: LucideIcon;
      hint?: KeyHint;
      disabled?: boolean;
      checked?: boolean;
    };

type MenuContentsProps =
  | {
      items: readonly MenuItem[];
      options?: never;
      value?: never;
      onValueChange?: never;
    }
  | (Omit<ChoiceMenu, 'label'> & { items?: readonly MenuItem[] });

// A menu repeated down a long list passes a function, so its items are built
// only while that menu is open.
type ContextMenuContentsProps =
  | MenuContentsProps
  | {
      items: () => readonly MenuItem[];
      options?: never;
      value?: never;
      onValueChange?: never;
    };

type MenuFrame = { label: string; trigger: ReactElement };
type MenuProps = MenuContentsProps & MenuFrame;

type SelectionMark = { selectionMark?: 'check' | 'current' };

function MenuContents({
  primitive: Primitive,
  items,
  options,
  value,
  onValueChange,
  selectionMark = 'check',
}: MenuContentsProps &
  SelectionMark & { primitive: typeof Dropdown | typeof Context }) {
  // Reserve the check and icon columns for the whole menu if any item uses
  // them, so every label starts on the same edge.
  const actions = items?.filter((item) => item.kind === 'action');
  const checks = !!actions?.some((item) => item.checked !== undefined);
  const icons = !!actions?.some((item) => item.icon);
  return (
    <>
      {items?.map((item) => {
        if (item.kind === 'separator')
          return (
            <Primitive.Separator
              key={item.id}
              className="ac-ui-menu-separator"
            />
          );
        const content = (
          <>
            {item.icon ? (
              <Icon icon={item.icon} />
            ) : (
              icons && <span className="ac-ui-option-mark" />
            )}
            <span>{item.label}</span>
            {item.hint && <Keys hint={item.hint} />}
          </>
        );
        const props = {
          textValue: item.label,
          disabled: item.disabled,
          onSelect: item.onSelect,
          className: 'ac-ui-option',
        };
        return item.checked === undefined ? (
          <Primitive.Item key={item.id} {...props}>
            {checks && <span className="ac-ui-option-mark" />}
            {content}
          </Primitive.Item>
        ) : (
          <Primitive.CheckboxItem
            key={item.id}
            {...props}
            checked={item.checked}
          >
            <span className="ac-ui-option-mark">
              <Primitive.ItemIndicator>
                <Icon icon={Check} />
              </Primitive.ItemIndicator>
            </span>
            {content}
          </Primitive.CheckboxItem>
        );
      })}
      {options && (
        <Primitive.RadioGroup value={value} onValueChange={onValueChange}>
          {options.map(({ value: option, label, hint, disabled }) => (
            <Primitive.RadioItem
              key={option}
              value={option}
              textValue={label}
              disabled={disabled}
              className="ac-ui-option"
              data-current={
                (selectionMark === 'current' && option === value) || undefined
              }
            >
              {selectionMark === 'check' && (
                <span className="ac-ui-option-mark">
                  <Primitive.ItemIndicator>
                    <Icon icon={Check} />
                  </Primitive.ItemIndicator>
                </span>
              )}
              <span>{label}</span>
              {hint && <Keys hint={hint} />}
            </Primitive.RadioItem>
          ))}
        </Primitive.RadioGroup>
      )}
    </>
  );
}

export function Menu({
  trigger,
  onCloseAutoFocus,
  label,
  ...contents
}: MenuProps & SelectionMark & { onCloseAutoFocus?: (event: Event) => void }) {
  const target = useOverlayTarget();
  const origin = useRef<HTMLButtonElement>(null);
  const open = useRef(false);
  const [suppressing, setSuppressing] = useState(false);
  useMenuSurface(suppressing);
  return (
    <Dropdown.Root
      onOpenChange={(next) => {
        open.current = next;
        if (next) setSuppressing(true);
      }}
    >
      <Dropdown.Trigger asChild ref={origin}>
        {trigger}
      </Dropdown.Trigger>
      {target && (
        <Dropdown.Portal container={target}>
          <Dropdown.Content
            onCloseAutoFocus={(event) => {
              suppressReturnTooltip(origin.current);
              onCloseAutoFocus?.(event);
              // Keep the gate closed until the close callback has had a
              // chance to hand off to another surface, such as View settings.
              if (!open.current) setSuppressing(false);
            }}
            aria-labelledby={undefined}
            aria-label={label}
            className="ac-ui-overlay ac-ui-dropdown"
            sideOffset={8}
            collisionPadding={8}
          >
            <MenuContents primitive={Dropdown} {...contents} />
          </Dropdown.Content>
        </Dropdown.Portal>
      )}
    </Dropdown.Root>
  );
}

function ContextMenuContents(props: ContextMenuContentsProps) {
  return typeof props.items === 'function' ? (
    <MenuContents primitive={Context} items={props.items()} />
  ) : (
    <MenuContents primitive={Context} {...(props as MenuContentsProps)} />
  );
}

export function ContextMenu({
  label,
  trigger,
  returnFocus,
  announceExpanded = true,
  ...contents
}: ContextMenuContentsProps &
  MenuFrame & { returnFocus?: () => void; announceExpanded?: boolean }) {
  const target = useOverlayTarget();
  const origin = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  useMenuSurface(open);

  function openFromKeyboard(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
    )
      return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    event.currentTarget.dispatchEvent(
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
      <Context.Trigger
        asChild
        aria-haspopup="menu"
        aria-expanded={announceExpanded ? open : undefined}
        ref={(element) => {
          origin.current = element;
        }}
        onKeyDown={openFromKeyboard}
      >
        {trigger}
      </Context.Trigger>
      {target && (
        <Context.Portal container={target}>
          <Context.Content
            aria-label={label}
            className="ac-ui-overlay ac-ui-context"
            collisionPadding={8}
            onCloseAutoFocus={(event) => {
              if (origin.current?.isConnected) {
                event.preventDefault();
                if (returnFocus) returnFocus();
                else restoreFocusWithoutTooltip(origin.current);
              }
            }}
          >
            <ContextMenuContents {...contents} />
          </Context.Content>
        </Context.Portal>
      )}
    </Context.Root>
  );
}
