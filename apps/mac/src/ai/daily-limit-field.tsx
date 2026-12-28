import { SettingsTextField } from '@accomplice/ui';
import { useState } from 'react';
import { limitField, type Choices } from './choices.js';
import {
  conversationsText,
  countText,
  explanation,
  limitIn,
  resetText,
} from './daily-limit.js';
import type { AiData } from './use-ai.js';

/** The one limit for all providers. It is always set, and saves on its own. */
export function DailyLimitField({
  data: { configuration, dailyLimit },
  choices: { notes, messages, setDailyLimit },
  disabled = false,
  status = false,
}: {
  data: AiData;
  choices: Choices;
  disabled?: boolean;
  /** Also say how much of today is used. */
  status?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  /** Shown until the service has confirmed it, or something else. */
  const [sent, setSent] = useState<number>();
  const saved = configuration.dailyCheckLimit;
  async function save() {
    const next = draft === undefined ? undefined : limitIn(draft);
    // Anything else goes back to the last number.
    setDraft(undefined);
    if (next === undefined || next === saved || sent !== undefined) return;
    setSent(next);
    try {
      await setDailyLimit(next);
    } finally {
      setSent(undefined);
    }
  }
  const { used, limit, reached, checksPerConversation } = dailyLimit;
  const shown = sent ?? saved;
  const message = messages[limitField];
  return (
    <SettingsTextField
      label="Checks per day"
      inputMode="numeric"
      value={draft ?? countText(shown)}
      disabled={disabled}
      readOnly={sent !== undefined}
      feedback={notes[limitField] ?? null}
      onChange={({ target }) => setDraft(target.value)}
      onBlur={() => void save()}
      onKeyDown={({ key }) => {
        if (key === 'Enter') void save();
      }}
      help={[
        conversationsText(limitIn(draft ?? '') ?? shown, checksPerConversation),
        explanation(checksPerConversation),
      ]}
    >
      {message && <p role="status">{message}</p>}
      {status && configuration.enabled && (
        <>
          {/* The count changes too often to be announced. */}
          {!reached && (
            <>
              <p>
                {countText(used)} of {countText(limit)} checks used today.
              </p>
              <p>Resets {resetText(dailyLimit)}.</p>
            </>
          )}
          <div role="status">
            {reached && (
              <p>
                AI reached today&apos;s limit. Waiting checks can continue{' '}
                {resetText(dailyLimit)}, or when you raise the limit.
              </p>
            )}
          </div>
        </>
      )}
    </SettingsTextField>
  );
}
