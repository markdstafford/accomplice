import * as Popover from '@radix-ui/react-popover';
import { ChevronDown } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Icon } from './keys.tsx';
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
  notice,
  disabled = false,
  onSelect,
  onMore,
}: {
  label: string;
  placeholder: string;
  value: string;
  /** `deleted` tells a deletion from new text that replaced the old. */
  onChange: (value: string, deleted?: boolean) => void;
  options: readonly Pick<ChoiceOption, 'value' | 'label'>[];
  loading?: boolean;
  failed?: boolean;
  /** Shown when nothing is listed, in place of the usual line. */
  notice?: string | undefined;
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
            const { inputType } = event.nativeEvent as InputEvent;
            onChange(
              event.currentTarget.value,
              inputType?.startsWith('delete'),
            );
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
                {notice
                  ? notice
                  : failed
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

const pageSize = 30;

/**
 * A choice picked from a list too long for a menu. It shows the choice until
 * the first click or keystroke, then searches. Leaving keeps the choice.
 */
export function SearchSelect({
  label,
  placeholder,
  value,
  options,
  first,
  notice,
  disabled = false,
  onSelect,
  onLeave,
}: {
  label: string;
  placeholder: string;
  /** What is chosen now, as the owner reads it. */
  value: string;
  /** `keywords` are searched too, but not shown. */
  options: readonly (Pick<ChoiceOption, 'value' | 'label'> & {
    keywords?: string;
  })[];
  /** An option that comes before the others. */
  first?: Pick<ChoiceOption, 'value' | 'label'> | undefined;
  notice?: string | undefined;
  disabled?: boolean;
  onSelect: (value: string) => void;
  onLeave?: (() => void) | undefined;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [...(first ? [first] : []), ...options].filter((option) => {
    const text = [
      option.label,
      'keywords' in option ? option.keywords : '',
    ].join(' ');
    return words.every((word) => text.toLowerCase().includes(word));
  });
  function stop() {
    setSearching(false);
    setQuery('');
    setLimit(pageSize);
  }
  return (
    <div
      className="ac-ui-search-select"
      onClickCapture={(event) => {
        if (!disabled && event.target instanceof HTMLInputElement)
          setSearching(true);
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') stop();
        else if (!disabled && event.key.startsWith('Arrow')) setSearching(true);
      }}
      onBlur={() => {
        stop();
        onLeave?.();
      }}
    >
      <Typeahead
        label={label}
        value={searching ? query : value}
        placeholder={value || placeholder}
        notice={query.trim() ? undefined : notice}
        disabled={disabled}
        onChange={(next, deleted) => {
          // The first edit searches for just the new text, whether it was
          // added to the shown choice or replaced it.
          setQuery(searching ? next : deleted ? '' : next.replace(value, ''));
          setSearching(true);
          setLimit(pageSize);
        }}
        options={found
          .slice(0, limit)
          .map(({ value, label }) => ({ value, label }))}
        onMore={
          found.length > limit ? () => setLimit(limit + pageSize) : undefined
        }
        onSelect={(next) => {
          stop();
          onSelect(next);
        }}
      />
      <Icon icon={ChevronDown} />
    </div>
  );
}
