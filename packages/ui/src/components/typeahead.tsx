import * as Popover from '@radix-ui/react-popover';
import { useId, useRef, useState } from 'react';
import { useOverlayTarget } from './overlays.tsx';
import type { ChoiceOption } from './choices.tsx';

export function Typeahead({
  label,
  placeholder,
  value,
  onChange,
  options,
  loading = false,
  failed = false,
  disabled = false,
  onSelect,
  onMore,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly Pick<ChoiceOption, 'value' | 'label'>[];
  loading?: boolean;
  failed?: boolean;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onMore?: (() => void) | undefined;
}) {
  const target = useOverlayTarget();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string | null>();
  const choices =
    loading || failed
      ? []
      : onMore
        ? [...options, { label: 'More results', value: null }]
        : options;
  const index = choices.findIndex((option) => option.value === active);
  const visible = open && !disabled;
  const close = () => {
    setActive(undefined);
    setOpen(false);
  };
  function select(key: string | null) {
    if (disabled) return;
    if (key === null) {
      setActive(undefined);
      onMore?.();
      return;
    }
    close();
    onChange('');
    onSelect(key);
  }
  return (
    <Popover.Root
      open={visible}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Popover.Anchor asChild>
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={visible}
          aria-controls={visible ? id : undefined}
          aria-activedescendant={
            visible && index >= 0 ? id + '-' + index : undefined
          }
          className="ac-ui-input"
          placeholder={placeholder}
          autoComplete="off"
          readOnly={disabled}
          aria-disabled={disabled}
          maxLength={128}
          value={value}
          onFocus={() => {
            if (!disabled) setOpen(true);
          }}
          onClick={() => {
            if (!disabled) setOpen(true);
          }}
          onChange={(event) => {
            onChange(event.currentTarget.value);
            setActive(undefined);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (disabled || event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && visible && index >= 0) {
              event.preventDefault();
              select(choices[index]!.value);
              return;
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            setOpen(true);
            if (!choices.length) return;
            const next =
              event.key === 'ArrowDown'
                ? (index + 1) % choices.length
                : index <= 0
                  ? choices.length - 1
                  : index - 1;
            setActive(choices[next]!.value);
            requestAnimationFrame(() =>
              document
                .getElementById(id + '-' + next)
                ?.scrollIntoView({ block: 'nearest' }),
            );
          }}
        />
      </Popover.Anchor>
      {target && (
        <Popover.Portal container={target}>
          <Popover.Content
            role="presentation"
            className="ac-ui-overlay ac-ui-typeahead"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target === input.current) event.preventDefault();
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              close();
            }}
          >
            <div id={id} role="listbox" aria-label={label}>
              {choices.map((option, i) => (
                <div
                  key={option.value ?? id + '-more'}
                  role="option"
                  id={id + '-' + i}
                  className="ac-ui-option"
                  aria-selected={index === i}
                  data-highlighted={index === i ? '' : undefined}
                  onPointerMove={() => setActive(option.value)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(option.value)}
                >
                  {option.label}
                </div>
              ))}
            </div>
            {!choices.length && (
              <div role="status">
                {failed
                  ? 'Could not search. Change the search and try again.'
                  : loading
                    ? 'Searching…'
                    : value.trim()
                      ? 'No matches.'
                      : 'Type to search.'}
              </div>
            )}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
