import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as RadioPrimitive from '@radix-ui/react-radio-group';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { Check } from 'lucide-react';
import { Icon } from './keys.tsx';

type BinaryChoice = {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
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

function SingleChoice({
  label,
  options,
  segmented,
  ...props
}: GroupProps & { segmented: boolean }) {
  return (
    <RadioPrimitive.Root
      {...props}
      orientation="horizontal"
      aria-label={label}
      className={segmented ? 'ac-ui-segments' : 'ac-ui-radios'}
    >
      {options.map(({ label, value, disabled }) => (
        <RadioPrimitive.Item
          key={value}
          value={value}
          disabled={disabled}
          className={
            segmented
              ? 'ac-ui-choice ac-ui-segment'
              : 'ac-ui-choice ac-ui-radio'
          }
        >
          <span
            className={segmented ? 'ac-ui-segment-mark' : 'ac-ui-radio-mark'}
            aria-hidden="true"
          >
            <RadioPrimitive.Indicator>
              {segmented && <Icon icon={Check} />}
            </RadioPrimitive.Indicator>
          </span>
          {label}
        </RadioPrimitive.Item>
      ))}
    </RadioPrimitive.Root>
  );
}

export function RadioGroup(props: GroupProps) {
  return <SingleChoice {...props} segmented={false} />;
}

export function SegmentedControl(props: GroupProps) {
  return <SingleChoice {...props} segmented />;
}
