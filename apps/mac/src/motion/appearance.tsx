import {
  appearanceKeys,
  appearanceSchemas,
  conversationPreferenceKeys,
  type AppearanceKey,
  type AppearanceValues,
  type ConversationPreferences,
  type ConversationPreferenceKey,
} from '@accomplice/contract';
import {
  AppIconPicture,
  AppearancePreview,
  ChoiceField,
  ConversationSample,
  MotionControls,
  RadioGroup,
  SettingsField,
  type FieldFeedback,
  type TimelinePreferences,
} from '@accomplice/ui';
import { useId, useSyncExternalStore } from 'react';
import type { AppearancePreference } from '../settings/preference.js';
import type { MotionPreference } from './preference.js';
import { effectiveMotion } from './reduced-motion.js';

const labels: Record<AppearanceKey, string> = {
  themeMode: 'Theme mode',
  accent: 'Accent',
  appIcon: 'App icon',
  typeface: 'Typeface',
  density: 'Density',
};
const options = (key: AppearanceKey) =>
  appearanceSchemas[key].options.map((value) => ({
    value,
    label:
      value === 'inter'
        ? 'Inter'
        : value.charAt(0).toUpperCase() + value.slice(1),
  }));

const conversationFields = {
  conversationAvatars: {
    label: 'Avatars',
    options: [
      { value: 'show', label: 'Show' },
      { value: 'hide', label: 'Hide' },
    ],
  },
  conversationDates: {
    label: 'Dates',
    options: [
      { value: 'both', label: 'Relative and calendar' },
      { value: 'relative', label: 'Relative only' },
      { value: 'calendar', label: 'Calendar only' },
    ],
  },
  conversationTimeFormat: {
    label: 'Time format',
    options: [
      { value: 'system', label: 'System (locale default)' },
      { value: '12-hour', label: '12-hour' },
      { value: '24-hour', label: '24-hour' },
    ],
  },
  conversationPlaceDividerAlignment: {
    label: 'Place divider alignment',
    options: [
      { value: 'right', label: 'Right' },
      { value: 'center', label: 'Center' },
    ],
  },
  conversationFollowUpTimes: {
    label: 'Follow-up times',
    options: [
      { value: 'hover-or-focus', label: 'Hover or keyboard focus' },
      { value: 'always', label: 'Always' },
    ],
  },
} satisfies Record<
  ConversationPreferenceKey,
  { label: string; options: { value: string; label: string }[] }
>;

export function Appearance({
  appearance,
  motion,
  reduced,
  timeZone,
}: {
  appearance: AppearancePreference;
  motion: MotionPreference;
  reduced: boolean;
  timeZone: string;
}) {
  const fields = useSyncExternalStore(
    appearance.state.subscribe,
    appearance.state.get,
  );
  const state = useSyncExternalStore(motion.state.subscribe, motion.state.get);
  const motionFeedback = useSyncExternalStore(
    motion.feedback.subscribe,
    motion.feedback.get,
  );
  const choice = effectiveMotion(state.value, false);
  // A conflicting readback may hide Speed while its unresolved save can
  // still be retried. In that case keep its recovery beside Row motion.
  const feedbackField =
    motionFeedback?.field === 'speed' && choice.style === 'calm'
      ? 'style'
      : motionFeedback?.field;
  const allFields = Object.values(fields);
  const anyAvailable = allFields.some((field) => field.available);
  const uncertain =
    motionFeedback?.uncertain ||
    allFields.some((field) => field.intent?.stage === 'uncertain');
  const sharedNotice =
    state.status === 'offline'
      ? 'Connect to Accomplice to change appearance settings.'
      : !anyAvailable && state.status === 'loading'
        ? 'Loading appearance settings…'
        : !anyAvailable && state.status === 'unavailable'
          ? 'Appearance settings are unavailable.'
          : undefined;
  const motionNote: FieldFeedback | undefined = sharedNotice
    ? undefined
    : state.status === 'saving'
      ? { kind: 'pending', detail: 'Saving motion setting…' }
      : state.status === 'loading'
        ? {
            kind: 'pending',
            detail: motionFeedback?.uncertain
              ? 'Checking the save…'
              : 'Loading…',
          }
        : state.issue ||
            (state.status === 'unavailable' && motionFeedback?.uncertain)
          ? {
              kind: 'failed',
              ...((state.issue === 'unconfirmed' ||
                motionFeedback?.uncertain) && { detail: 'Not confirmed' }),
              ...(state.status === 'ready' && { retry: motion.retry }),
            }
          : state.status === 'unavailable'
            ? { kind: 'unavailable' }
            : motionFeedback?.saved !== undefined
              ? { kind: 'saved', at: motionFeedback.saved }
              : undefined;
  const conversationHeading = useId();
  const conversation = appearance.getConversationPreferences();

  function renderField(
    key: AppearanceKey | ConversationPreferenceKey,
    label: string,
    choices: { value: string; label: string }[],
  ) {
    const field = fields[key];
    const stage = field.intent?.stage;
    const unresolved = stage === 'uncertain';
    const pending = stage === 'writing' || stage === 'checking';
    const feedback: FieldFeedback | null = sharedNotice
      ? null
      : pending
        ? { kind: 'pending' }
        : unresolved || stage === 'failed'
          ? {
              kind: 'failed',
              ...(unresolved && { detail: 'Not confirmed' }),
              ...(field.available && {
                retry: () => appearance.retry(key),
              }),
            }
          : !field.available
            ? { kind: 'unavailable' }
            : field.saved === undefined
              ? null
              : { kind: 'saved', at: field.saved };
    if (key === 'appIcon')
      return (
        <SettingsField key={key} label={label} feedback={feedback}>
          <RadioGroup
            label={label}
            options={appearanceSchemas.appIcon.options.map((value, index) => ({
              value,
              label: choices[index]!.label,
              picture: (
                <AppIconPicture
                  icon={value}
                  accent={fields.accent.value as AppearanceValues['accent']}
                />
              ),
            }))}
            value={field.value as string}
            disabled={!field.available || pending || unresolved}
            onValueChange={(value) => appearance.choose(key, value)}
          />
        </SettingsField>
      );
    return (
      <ChoiceField
        key={key}
        label={label}
        options={choices}
        value={
          typeof field.value === 'boolean'
            ? field.value
              ? 'show'
              : 'hide'
            : field.value
        }
        disabled={!field.available || pending || unresolved}
        onValueChange={(value) =>
          appearance.choose(
            key,
            key === 'conversationAvatars' ? value === 'show' : value,
          )
        }
        feedback={feedback}
      />
    );
  }
  return (
    <section aria-label="Appearance">
      {sharedNotice && (
        <p role="status">
          {sharedNotice}
          {uncertain && ' A change could not be confirmed.'}
        </p>
      )}
      <h2>Theme and layout</h2>
      {appearanceKeys.map((key) => renderField(key, labels[key], options(key)))}
      <h2>Motion</h2>
      {reduced && (
        <p>
          macOS Reduce Motion is on. Accomplice uses Calm without changing your
          choice.
        </p>
      )}
      <MotionControls
        choice={choice}
        choose={motion.choose}
        chooseSpeed={motion.chooseSpeed}
        disabled={state.status !== 'ready'}
        settings={{
          style: feedbackField !== 'speed' ? motionNote : undefined,
          speed: feedbackField === 'speed' ? motionNote : undefined,
        }}
      />
      <AppearancePreview
        playback={effectiveMotion(state.value, reduced)}
        layout={JSON.stringify([fields.density.value, fields.typeface.value])}
      />
      <h2 id={conversationHeading}>Conversations</h2>
      <div role="group" aria-labelledby={conversationHeading}>
        {conversationPreferenceKeys.map((key) => {
          const field = conversationFields[key];
          return renderField(key, field.label, field.options);
        })}
        <ConversationSample {...timelinePreferences(conversation, timeZone)} />
      </div>
    </section>
  );
}

export function timelinePreferences(
  values: ConversationPreferences,
  timeZone: string,
): TimelinePreferences {
  return {
    locale: navigator.language,
    timeZone,
    showAvatar: values.conversationAvatars,
    showRelativeDate: values.conversationDates !== 'calendar',
    showCalendarDate: values.conversationDates !== 'relative',
    hourCycle:
      values.conversationTimeFormat === 'system'
        ? undefined
        : values.conversationTimeFormat === '12-hour'
          ? 'h12'
          : 'h23',
    centerPlace: values.conversationPlaceDividerAlignment === 'center',
    alwaysShowFollowUpTime: values.conversationFollowUpTimes === 'always',
  };
}
