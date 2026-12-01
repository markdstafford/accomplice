import {
  appearanceKeys,
  appearanceSchemas,
  type AppearanceKey,
} from '@accomplice/contract';
import {
  ChoiceField,
  MotionControls,
  type FieldFeedback,
} from '@accomplice/ui';
import { useSyncExternalStore } from 'react';
import type { AppearancePreference } from '../settings/preference.js';
import type { MotionPreference } from './preference.js';
import { effectiveMotion } from './reduced-motion.js';

const labels: Record<AppearanceKey, string> = {
  themeMode: 'Theme mode',
  accent: 'Accent',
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

export function Appearance({
  appearance,
  motion,
  reduced,
}: {
  appearance: AppearancePreference;
  motion: MotionPreference;
  reduced: boolean;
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
  const motionNote: FieldFeedback | undefined =
    state.status === 'saving'
      ? { kind: 'pending', detail: 'Saving motion setting…' }
      : state.status === 'loading' && motionFeedback?.uncertain
        ? { kind: 'pending', detail: 'Checking the save…' }
        : state.issue ||
            (state.status === 'unavailable' && motionFeedback?.uncertain)
          ? {
              kind: 'failed',
              ...(state.status === 'ready' && { retry: motion.retry }),
            }
          : motionFeedback?.saved !== undefined
            ? { kind: 'saved', at: motionFeedback.saved }
            : undefined;
  return (
    <section aria-label="Appearance">
      <h2>Theme and layout</h2>
      {appearanceKeys.map((key) => {
        const field = fields[key];
        const stage = field.intent?.stage;
        const unresolved = stage === 'uncertain';
        const pending = stage === 'writing' || stage === 'checking';
        const feedback: FieldFeedback | undefined = pending
          ? { kind: 'pending' }
          : unresolved || stage === 'failed'
            ? {
                kind: 'failed',
                ...(field.available && { retry: () => appearance.retry(key) }),
              }
            : field.saved === undefined
              ? undefined
              : { kind: 'saved', at: field.saved };
        return (
          <div key={key}>
            <ChoiceField
              label={labels[key]}
              options={options(key)}
              value={field.value}
              disabled={!field.available || pending || unresolved}
              onValueChange={(value) => appearance.choose(key, value)}
              feedback={feedback}
            />
            {unresolved && (
              <p role="status">
                The change to {labels[key].toLowerCase()} could not be
                confirmed.
              </p>
            )}
            {!field.available && (
              <p role="status">{labels[key]} is unavailable.</p>
            )}
          </div>
        );
      })}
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
          style: feedbackField === 'style' ? motionNote : undefined,
          speed: feedbackField === 'speed' ? motionNote : undefined,
        }}
      />
      <p role="status">
        {state.status === 'loading'
          ? 'Loading motion setting…'
          : state.status === 'offline'
            ? 'Connect to Accomplice to change this setting.'
            : state.status === 'unavailable'
              ? motionFeedback?.uncertain
                ? 'The change could not be confirmed. The motion setting is unavailable.'
                : 'The motion setting is unavailable.'
              : state.issue === 'save-failed'
                ? 'Could not save the motion setting.'
                : state.issue === 'unconfirmed'
                  ? 'The change could not be confirmed.'
                  : ''}
      </p>
    </section>
  );
}
