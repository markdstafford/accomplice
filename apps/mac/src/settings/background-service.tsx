import { useRef, useState } from 'react';
import { Button, Confirmation } from '@accomplice/ui';
import type { ConnectionState } from '../connection/controller.js';
import type { NativeClient } from '../connection/native.js';
import { focusAvailable } from '../shell/focus.js';

export const startAfterReplacement =
  '"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service start-after-replacement';
export const pausedTitle = 'Background service paused for app replacement';
export const approvalMessage =
  'Starting Accomplice. Allow its background service in Login Items.';

export function BackgroundServiceSettings({
  state,
  native,
  recheck,
}: {
  state: ConnectionState;
  native: NativeClient;
  recheck: () => void;
}) {
  const operation = useRef(false);
  const action = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, confirm] = useState(false);
  const [message, setMessage] = useState('');
  const background = state.background;
  const remove =
    background === 'enabled' ||
    background === 'approval-required' ||
    background === 'setup-pending' ||
    background === 'removal-pending';

  async function run(
    perform: (() => Promise<void>) | undefined,
    success: string,
    failure: string,
  ) {
    if (!perform || operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage('');
    try {
      await perform();
      setMessage(success);
    } catch {
      setMessage(failure);
    } finally {
      operation.current = false;
      setBusy(false);
      recheck();
      if (document.activeElement === document.body)
        focusAvailable(heading.current);
    }
  }

  return (
    <section aria-label="Background Service">
      <h2 ref={heading} tabIndex={-1}>
        Background Service
      </h2>
      <p role="status">{busy ? 'Updating background service…' : message}</p>
      {background === 'maintenance-hold' ? (
        <>
          <h3>{pausedTitle}</h3>
          <p>
            The service stays paused after a restart. Finish replacing the app,
            then run this command in Terminal.
          </p>
          <p>
            <code>{startAfterReplacement}</code>
          </p>
          <Button
            onClick={() =>
              void run(
                native.copyStartCommand,
                'Start command copied.',
                'Copy failed. Select the command above to copy it.',
              )
            }
            disabled={busy}
          >
            Copy start command
          </Button>
        </>
      ) : (
        <>
          {background === 'removed' && (
            <>
              <h3>Background service removed</h3>
              <p>
                Your database, model, logs, and Keychain items were kept. See
                the Accomplice installation instructions for optional data
                deletion after removal.
              </p>
              <details>
                <summary>How to delete retained data</summary>
                <p>
                  Quit Accomplice. In Finder, choose Go → Go to Folder and open{' '}
                  <code>~/Library/Application Support/</code>. Move the
                  Accomplice folder to Trash to delete the database and model.
                  This also clears your removal choice, so delete the app first
                  if you don’t want it to set up the service again.
                </p>
                <p>
                  To delete logs, remove the Accomplice folder from{' '}
                  <code>~/Library/Logs/</code>. In Keychain Access, delete only
                  Accomplice items for <code>com.accomplice.service</code> and{' '}
                  <code>com.accomplice.service.slots</code>.
                </p>
              </details>
            </>
          )}
          {background === 'removal-pending' && (
            <p>
              Removal incomplete. Background work is disabled. Retry to confirm
              the service has stopped and unregistered.
            </p>
          )}
          {background === 'setup-pending' && (
            <p>
              Setup incomplete. The background service has not been restored.
              Your data was kept.
            </p>
          )}
          {background === 'approval-required' && (
            <>
              <p>{approvalMessage}</p>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    native.openLoginItems,
                    '',
                    'Open System Settings → Login Items manually.',
                  )
                }
              >
                Open Login Items
              </Button>
            </>
          )}
          {background === 'invalid' && (
            <p>
              {state.guidance ?? 'Background service status is unavailable.'}
            </p>
          )}
          {(background === 'removed' || background === 'setup-pending') && (
            <Button
              disabled={busy}
              onClick={() =>
                void run(
                  native.setupBackgroundService,
                  'Background service registration confirmed.',
                  'Setup could not be confirmed. Check the current status and try again.',
                )
              }
            >
              {background === 'removed'
                ? 'Set up background service'
                : 'Retry setup'}
            </Button>
          )}
          {remove && (
            <Button ref={action} disabled={busy} onClick={() => confirm(true)}>
              {background === 'removal-pending'
                ? 'Retry removal'
                : 'Remove background service'}
            </Button>
          )}
        </>
      )}
      <Confirmation
        open={confirmed && remove}
        onOpenChange={confirm}
        title="Remove background service?"
        description="Background work will stop. Your database, model, logs, and Keychain items will stay. You can set up the service again later."
        restoreFocus={() => {
          if (!focusAvailable(action.current)) focusAvailable(heading.current);
        }}
        disabled={busy}
        confirmLabel="Remove background service"
        confirm={() => {
          confirm(false);
          void run(
            native.removeBackgroundService,
            'Background service stopped and unregistered.',
            'Removal could not be verified. No data was deleted.',
          );
        }}
      />
    </section>
  );
}
