import { SegmentedControl } from './choices.tsx';
import { Select } from './menus.tsx';
import {
  ChoiceField,
  SettingsControl,
  type FieldFeedback,
} from './settings.tsx';

export const motionStyles = [
  { value: 'slide', label: 'Slide' },
  { value: 'lift', label: 'Lift' },
  { value: 'crossfade', label: 'Crossfade in place' },
  { value: 'calm', label: 'Calm' },
] as const;
export const motionSpeeds = [
  { value: 'slow', label: 'Slow' },
  { value: 'relaxed', label: 'Relaxed' },
  { value: 'normal', label: 'Normal' },
  { value: 'brisk', label: 'Brisk' },
  { value: 'fast', label: 'Fast' },
] as const;

export type RowMotionStyle = (typeof motionStyles)[number]['value'];
export type RowMotionSpeed = (typeof motionSpeeds)[number]['value'];
export type RowMotionPlayback =
  | { style: 'calm' }
  | { style: Exclude<RowMotionStyle, 'calm'>; speed: RowMotionSpeed };

export function MotionControls({
  choice,
  choose,
  chooseSpeed,
  disabled = false,
  settings,
}: {
  choice: RowMotionPlayback;
  choose: (style: RowMotionStyle) => void;
  chooseSpeed: (speed: RowMotionSpeed) => void;
  disabled?: boolean;
  settings?: {
    style?: FieldFeedback | undefined;
    speed?: FieldFeedback | undefined;
  };
}) {
  function chooseStyle(value: string) {
    const style = motionStyles.find((option) => option.value === value);
    if (style) choose(style.value);
  }
  const stylePicker = (
    <SegmentedControl
      label="Row motion"
      options={motionStyles}
      value={choice.style}
      onValueChange={chooseStyle}
      onReselect={() => choose(choice.style)}
      disabled={disabled}
    />
  );
  const speed =
    choice.style === 'calm'
      ? undefined
      : {
          label: 'Speed',
          options: motionSpeeds,
          value: choice.speed,
          disabled,
          onValueChange(value: string) {
            const speed = motionSpeeds.find((option) => option.value === value);
            if (speed) chooseSpeed(speed.value);
          },
        };
  return settings ? (
    <>
      <div className="ac-ui-settings-field">
        <span aria-hidden="true">Row motion</span>
        <SettingsControl feedback={settings.style ?? null}>
          {stylePicker}
        </SettingsControl>
      </div>
      {speed && <ChoiceField {...speed} feedback={settings.speed ?? null} />}
    </>
  ) : (
    <div className="ac-ui-motion-controls">
      <div>
        <span aria-hidden="true">Row motion</span>
        {stylePicker}
      </div>
      {speed && (
        <div>
          <span aria-hidden="true">Speed</span>
          <Select {...speed} />
        </div>
      )}
    </div>
  );
}
