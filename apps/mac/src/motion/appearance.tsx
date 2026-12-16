import {
  appearanceKeys,
  appearanceSchemas,
  type AppearanceKey,
} from '@accomplice/contract';
import {
  AppearancePreview,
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
  const anyAvailable = appearanceKeys.some((key) => fields[key].available);
  const uncertain =
    motionFeedback?.uncertain ||
    appearanceKeys.some((key) => fields[key].intent?.stage === 'uncertain');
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
  return (
    <section aria-label="Appearance">
      {sharedNotice && (
        <p role="status">
          {sharedNotice}
          {uncertain && ' A change could not be confirmed.'}
        </p>
      )}
      <h2>Theme and layout</h2>
      {appearanceKeys.map((key) => {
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
        return (
          <ChoiceField
            key={key}
            label={labels[key]}
            options={options(key)}
            value={field.value}
            disabled={!field.available || pending || unresolved}
            onValueChange={(value) => appearance.choose(key, value)}
            feedback={feedback}
          />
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
          style: feedbackField !== 'speed' ? motionNote : undefined,
          speed: feedbackField === 'speed' ? motionNote : undefined,
        }}
      />
      <AppearancePreview
        playback={effectiveMotion(state.value, reduced)}
        layout={JSON.stringify([fields.density.value, fields.typeface.value])}
      />
    </section>
  );
}
