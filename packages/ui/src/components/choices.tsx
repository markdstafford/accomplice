import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as RadioPrimitive from '@radix-ui/react-radio-group';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as ToggleGroupPrimitive from '@radix-ui/react-toggle-group';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Icon } from './keys.tsx';

type BinaryChoice = {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  required?: boolean;
};

export function Switch({ label, ...props }: BinaryChoice) {
  return (
    <SwitchPrimitive.Root
      {...props}
      className="ac-ui-choice ac-ui-switch"
      aria-label={label}
    >
      <span className="ac-ui-switch-track" aria-hidden="true">
        <SwitchPrimitive.Thumb />
      </span>
      {label}
    </SwitchPrimitive.Root>
  );
}

export function Checkbox({ label, onCheckedChange, ...props }: BinaryChoice) {
  return (
    <CheckboxPrimitive.Root
      {...props}
      onCheckedChange={(v) => onCheckedChange(v === true)}
      className="ac-ui-choice ac-ui-checkbox"
      aria-label={label}
    >
      <span className="ac-ui-checkbox-mark" aria-hidden="true">
        <CheckboxPrimitive.Indicator>
          <Icon icon={Check} />
        </CheckboxPrimitive.Indicator>
      </span>
      {label}
    </CheckboxPrimitive.Root>
  );
}

export type ChoiceOption = Readonly<{
  value: string;
  label: string;
  disabled?: boolean;
}>;
type GroupProps = {
  label: string;
  options: readonly ChoiceOption[];
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
};

export function RadioGroup({
  label,
  options,
  ...props
}: Omit<GroupProps, 'options'> & {
  /** A picture is decorative; the label still names the choice. */
  options: readonly (ChoiceOption & { picture?: ReactNode })[];
}) {
  return (
    <RadioPrimitive.Root
      {...props}
      orientation="horizontal"
      aria-label={label}
      className="ac-ui-radios"
    >
      {options.map(({ label, value, disabled, picture }) => (
        <RadioPrimitive.Item
          key={value}
          value={value}
          disabled={disabled}
          className="ac-ui-choice ac-ui-radio"
        >
          <span className="ac-ui-radio-mark" aria-hidden="true">
            <RadioPrimitive.Indicator />
          </span>
          {picture}
          {label}
        </RadioPrimitive.Item>
      ))}
    </RadioPrimitive.Root>
  );
}

export function SegmentedControl({
  label,
  options,
  onValueChange,
  onReselect,
  value,
  disabled,
}: GroupProps & { onReselect?: () => void }) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      orientation="horizontal"
      aria-label={label}
      className="ac-ui-segments"
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        // Activating the current segment keeps it selected.
        if (next !== '') onValueChange(next);
        else onReselect?.();
      }}
    >
      {options.map(({ label, value: optionValue, disabled }) => (
        <ToggleGroupPrimitive.Item
          key={optionValue}
          value={optionValue}
          disabled={disabled}
          className="ac-ui-choice ac-ui-segment"
        >
          {label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
