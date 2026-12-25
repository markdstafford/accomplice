import { useRef, useState, type RefObject } from 'react';
import {
  Button,
  CodeExcerpt,
  Confirmation,
  SettingsField,
} from '@accomplice/ui';
import type { ConnectionState } from '../connection/controller.js';
import {
  registrationFailureMessage,
  type NativeClient,
} from '../connection/native.js';
import { focusAvailable } from '../shell/focus.js';

const maintenance =
  '"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service ';
export const startAfterReplacement = maintenance + 'start-after-replacement';
export const preparationTitle = 'Database preparation required';
export const pausedTitle = 'Background service paused for app replacement';
export const approvalMessage =
  'Starting Accomplice. Allow its background service in Login Items.';

export function BackgroundServiceSettings({
  state,
  native,
  recheck,
  heading,
}: {
  state: ConnectionState;
  native: NativeClient;
  recheck: () => void;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const operation = useRef(false);
  const action = useRef<HTMLButtonElement>(null);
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
    failure: string | ((error: unknown) => string),
  ) {
    if (!perform || operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage('');
    try {
      await perform();
      setMessage(success);
    } catch (error) {
      setMessage(typeof failure === 'string' ? failure : failure(error));
    } finally {
      operation.current = false;
      setBusy(false);
      recheck();
      if (document.activeElement === document.body)
        focusAvailable(heading.current);
    }
  }

  const statuses: Partial<
    Record<NonNullable<ConnectionState['background']>, string>
  > = {
    'maintenance-hold': pausedTitle,
    'preparation-required': preparationTitle,
    removed: 'Background service removed',
    'removal-pending':
      'Removal incomplete. Background work is disabled. Retry to confirm the service has stopped and unregistered.',
    'setup-pending':
      'Setup incomplete. The background service has not been restored. Your data was kept.',
    'approval-required': approvalMessage,
    invalid: state.guidance ?? 'Background service status is unavailable.',
    enabled: 'Background service enabled.',
    'needs-registration': 'The background service is not registered yet.',
  };
  const status =
    (background && statuses[background]) ??
    'Background service status is unavailable.';

  return (
    <>
      <SettingsField label="Status">
        <p>{status}</p>
        <p role="status">{busy ? 'Updating background service…' : message}</p>
      </SettingsField>
      {background === 'preparation-required' && (
        <SettingsField label="Offline preparation">
          <p>
            Browse is unavailable until offline preparation finishes. Run these
            commands in Terminal in order. Continue only after each command
            succeeds.
          </p>
          <ol>
            <li>
              <CodeExcerpt>{maintenance + 'stop-for-replacement'}</CodeExcerpt>
            </li>
            <li>
              <CodeExcerpt>
                {maintenance + 'prepare-browse-routing'}
              </CodeExcerpt>
            </li>
            <li>
              <CodeExcerpt>{startAfterReplacement}</CodeExcerpt>
            </li>
          </ol>
          <p>
            Preparation does not start the service. Start it explicitly after
            preparation succeeds.
          </p>
          <Button onClick={recheck}>Retry status check</Button>
        </SettingsField>
      )}
      {background === 'maintenance-hold' && (
        <SettingsField label="Start command">
          <p>
            The service stays paused after a restart. Finish replacing the app,
            then run this command in Terminal.
          </p>
          <CodeExcerpt>{startAfterReplacement}</CodeExcerpt>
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
        </SettingsField>
      )}
      {background === 'removed' && (
        <SettingsField label="Retained data">
          <p>Your database, model, logs, and Keychain items were kept.</p>
        </SettingsField>
      )}
      {background === 'approval-required' && (
        <SettingsField label="Approval">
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
        </SettingsField>
      )}
      {(background === 'removed' || background === 'setup-pending') && (
        <SettingsField label="Setup">
          <Button
            disabled={busy}
            onClick={() =>
              void run(
                native.setupBackgroundService,
                'Background service registration confirmed.',
                (error) =>
                  error === 'registration-failed'
                    ? registrationFailureMessage
                    : error === 'supervisor-unavailable' ||
                        error === 'supervisor-deadline'
                      ? 'Could not start the background service. Retry to check it again.'
                      : 'Setup could not be confirmed. Check the current status and try again.',
              )
            }
          >
            {background === 'removed'
              ? 'Set up background service'
              : 'Retry setup'}
          </Button>
        </SettingsField>
      )}
      {remove && (
        <SettingsField label="Removal">
          <Button ref={action} disabled={busy} onClick={() => confirm(true)}>
            {background === 'removal-pending'
              ? 'Retry removal'
              : 'Remove background service'}
          </Button>
        </SettingsField>
      )}
      {background === 'removed' && (
        <SettingsField label="Delete retained data">
          <p>
            Quit Accomplice. In Finder, choose Go → Go to Folder and open{' '}
            <code>~/Library/Application Support/</code>. Move the Accomplice
            folder to Trash to delete the database and model. This also clears
            your removal choice, so delete the app first if you don’t want it to
            set up the service again.
          </p>
          <p>
            To delete logs, remove the Accomplice folder from{' '}
            <code>~/Library/Logs/</code>. Installed Accomplice Keychain items
            start with <code>com.accomplice.service.installed.v</code>. Leave
            development Keychain items alone.
          </p>
        </SettingsField>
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
    </>
  );
}
