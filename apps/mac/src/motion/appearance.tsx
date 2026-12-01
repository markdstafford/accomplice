import * as Dialog from '@radix-ui/react-dialog';
import { MotionControls, OverlayScope } from '@accomplice/ui';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import type { MotionPreference } from './preference.js';

import { effectiveMotion } from './reduced-motion.js';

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
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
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
        <Dialog.Overlay
          className={section === 'ai' ? 'appearance-overlay' : 'ac-ui-scrim'}
        />
        <Dialog.Content
          ref={setPortal}
          aria-modal="true"
          className={
            section === 'ai'
              ? 'appearance ai-settings'
              : 'ac-ui-overlay ac-ui-dialog'
          }
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          {/* Keep nested Select portals in the dialog, but outside its scroller. */}
          <div
            className={
              section === 'appearance' ? 'ac-ui-dialog-body' : undefined
            }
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
                <OverlayScope target={portal}>
                  <MotionControls
                    choice={effectiveMotion(state.value, false)}
                    choose={preference.choose}
                    chooseSpeed={preference.chooseSpeed}
                    disabled={state.status !== 'ready'}
                  />
                </OverlayScope>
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
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
