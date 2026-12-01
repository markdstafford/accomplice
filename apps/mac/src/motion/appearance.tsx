import * as Dialog from '@radix-ui/react-dialog';
import { motionStyle, type MotionStyle } from '@accomplice/contract';
import { useSyncExternalStore, type ReactNode } from 'react';
import type { MotionPreference } from './preference.js';

const labels: Record<MotionStyle, string> = {
  slide: 'Slide',
  spring: 'Spring',
  crossfade: 'Crossfade in place',
  'highlight-then-move': 'Highlight then move',
  calm: 'Calm',
};

export function Appearance({
  open,
  setOpen,
  preference,
  reduced,
  restoreFocus,
  section,
  chooseSection,
  ai,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  preference: MotionPreference;
  reduced: boolean;
  restoreFocus: () => void;
  section: 'appearance' | 'ai';
  chooseSection: (section: 'appearance' | 'ai') => void;
  ai: ReactNode;
}) {
  const state = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  const message =
    state.status === 'loading'
      ? 'Loading motion setting…'
      : state.status === 'saving'
        ? 'Saving motion setting…'
        : state.status === 'offline'
          ? 'Connect to Accomplice to change this setting.'
          : state.status === 'unavailable'
            ? 'The motion setting is unavailable.'
            : state.issue === 'save-failed'
              ? 'Could not save the motion setting.'
              : state.issue === 'unconfirmed'
                ? 'The change could not be confirmed.'
                : '';
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) preference.discardFailedSave();
        setOpen(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="appearance-overlay" />
        <Dialog.Content
          aria-modal="true"
          className={section === 'ai' ? 'appearance ai-settings' : 'appearance'}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <Dialog.Title>
            {section === 'appearance' ? 'Appearance' : 'Settings › AI'}
          </Dialog.Title>
          <Dialog.Description>
            {section === 'appearance'
              ? 'Choose how rows move in Accomplice.'
              : 'Manage providers, task routes, and usage.'}
          </Dialog.Description>
          <nav aria-label="Settings sections">
            <button
              type="button"
              aria-current={section === 'appearance' ? 'page' : undefined}
              onClick={() => chooseSection('appearance')}
            >
              Appearance
            </button>
            <button
              type="button"
              aria-current={section === 'ai' ? 'page' : undefined}
              onClick={() => chooseSection('ai')}
            >
              AI
            </button>
          </nav>
          {section === 'ai' ? (
            ai
          ) : (
            <>
              {reduced && (
                <p>
                  macOS Reduce Motion is on. Accomplice uses Calm without
                  changing your choice.
                </p>
              )}
              <fieldset disabled={state.status !== 'ready'}>
                <legend>Row motion</legend>
                {motionStyle.options.map((choice) => (
                  <label key={choice}>
                    <input
                      type="radio"
                      name="motion"
                      value={choice}
                      checked={state.choice === choice}
                      onChange={() => preference.choose(choice)}
                      onClick={() => {
                        // A checked radio can be activated without a change event.
                        if (
                          state.choice === choice &&
                          state.issue === 'save-failed'
                        )
                          preference.choose(choice);
                      }}
                    />
                    {labels[choice]}
                  </label>
                ))}
              </fieldset>
              <p role="status">{message}</p>
              {state.issue && state.status === 'ready' && (
                <button type="button" onClick={preference.retry}>
                  Retry save
                </button>
              )}
            </>
          )}
          <Dialog.Close asChild>
            <button type="button">Done</button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
