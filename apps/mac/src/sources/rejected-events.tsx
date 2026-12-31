import { rejectedEventLogKey } from '@accomplice/contract';
import { SettingsField, SettingsHeading, Switch } from '@accomplice/ui';
import { useSyncExternalStore } from 'react';
import { fieldFeedback } from '../settings/field-feedback.js';
import type { AppearancePreference } from '../settings/preference.js';

export function RejectedEventLog({
  preference,
}: {
  preference: AppearancePreference;
}) {
  const fields = useSyncExternalStore(
    preference.state.subscribe,
    preference.state.get,
  );
  const field = fields[rejectedEventLogKey];
  const { busy, feedback } = fieldFeedback(field, () =>
    preference.retry(rejectedEventLogKey),
  );
  return (
    <>
      <SettingsHeading title="Troubleshooting" />
      <SettingsField label="Rejected events" feedback={feedback}>
        <Switch
          label="Log events Accomplice can’t read"
          checked={field.value === true}
          disabled={busy}
          onCheckedChange={(next) =>
            preference.choose(rejectedEventLogKey, next)
          }
        />
        <p>
          Adds the kind of event and the fields that didn’t fit to the log on
          this Mac. Messages, names and IDs are never logged.
        </p>
      </SettingsField>
    </>
  );
}
