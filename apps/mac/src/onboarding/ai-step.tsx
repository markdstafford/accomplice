import type { OnboardingAction } from '@accomplice/contract';
import { Button, SettingsActions } from '@accomplice/ui';
import type { QueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import {
  MainModel,
  mainProfileOf,
  modelFields,
  power,
  useChoices,
} from '../ai/choices.js';
import { DailyLimitField } from '../ai/daily-limit-field.js';
import { ProviderList, useProviders } from '../ai/provider-list.js';
import { isCandidate } from '../ai/providers.js';
import {
  changeConnection,
  failureText,
  useAi,
  type AiData,
  type Refresh,
} from '../ai/use-ai.js';
import type { Session } from '../live/use-live-view.js';

type StepProps = {
  session: Session;
  /** Something is being saved, here or by the step itself. */
  busy: boolean;
  /** Holds navigation until the change has an answer. */
  reportBusy: (busy: boolean) => void;
  act: (action: OnboardingAction) => Promise<void>;
  /** What the step itself has to say, above its buttons. */
  children: ReactNode;
};

function Setup({
  session: { client },
  busy,
  reportBusy,
  act,
  children,
  data,
  catalog,
  refresh,
}: StepProps & {
  data: AiData;
  catalog: Parameters<typeof ProviderList>[0]['catalog'];
  refresh: Refresh;
}) {
  const { configuration, connections, profiles, endpoints } = data;
  const { enabled, checks } = configuration;
  const providers = useProviders({ client, connections, refresh });
  const saved = useChoices(client, data, refresh);
  const [message, setMessage] = useState('');
  async function hold<T>(work: () => Promise<T>) {
    reportBusy(true);
    try {
      return await work();
    } finally {
      reportBusy(false);
    }
  }
  const choices = {
    ...saved,
    chooseMain: (choice: Parameters<typeof saved.chooseMain>[0]) =>
      hold(() => saved.chooseMain(choice)),
  };
  const fields = modelFields(data, providers, catalog);
  const connected = fields.connections.length > 0;
  const main = mainProfileOf(data);
  async function turnOn() {
    if (enabled || (await hold(() => saved.setEnabled(true))))
      await act({ action: 'complete' });
  }
  /** A sign-in still under way ends here. What was connected stays. */
  async function skip() {
    setMessage('');
    try {
      await hold(async () => {
        const { items } = await client.listAiConnections();
        const started = items.filter(isCandidate);
        for (const connection of started)
          await changeConnection(client, connection, { action: 'disconnect' });
        if (started.length) await refresh();
      });
    } catch (error) {
      setMessage(failureText(error));
      return void refresh();
    }
    await act({ action: 'skip' });
  }
  const waiting = busy || providers.connecting;
  return (
    <>
      <ProviderList
        providers={providers}
        choices={{ enabled, main, profiles, checks }}
        configurationVersion={configuration.version}
        endpoints={endpoints}
        catalog={catalog}
        now={Date.now()}
      />
      {connected && (
        <>
          <MainModel data={data} fields={fields} choices={choices} />
          <p role="status">
            {enabled ? 'AI is on.' : 'Nothing is sent until you turn on AI.'}
          </p>
          <h3>Daily limit</h3>
          <DailyLimitField data={data} choices={saved} />
        </>
      )}
      {(message || saved.messages[power]) && (
        <p role="status">{message || saved.messages[power]}</p>
      )}
      {children}
      <SettingsActions pinned>
        {connected && (
          <Button
            variant="primary"
            disabled={!main || waiting}
            onClick={() => void turnOn()}
          >
            {enabled ? 'Continue' : 'Turn on AI'}
          </Button>
        )}
        <Button variant="ghost" disabled={waiting} onClick={() => void skip()}>
          Skip
        </Button>
      </SettingsActions>
    </>
  );
}

/** Connect a provider, choose one model, and turn AI on. */
export function AiStep({
  cache,
  ...props
}: StepProps & { cache: QueryClient }) {
  const { session, busy, act, children } = props;
  const { settings, catalog, refresh } = useAi({
    session,
    healthy: true,
    cache,
    counts: false,
  });
  return (
    <>
      <h2>Set up AI</h2>
      <p>
        AI groups conversations, finds requests and writes summaries. Without
        it, you still get Slack and your views.
      </p>
      {settings.isError && (
        <SettingsActions>
          <Button onClick={() => void settings.refetch()}>Retry</Button>
        </SettingsActions>
      )}
      {settings.data ? (
        <Setup
          {...props}
          data={settings.data}
          catalog={{ data: catalog.data, failed: catalog.isError }}
          refresh={refresh}
        />
      ) : (
        <>
          <p role="status">
            {settings.isError
              ? 'AI settings are unavailable.'
              : 'Loading AI settings…'}
          </p>
          {children}
          <SettingsActions pinned>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void act({ action: 'skip' })}
            >
              Skip
            </Button>
          </SettingsActions>
        </>
      )}
    </>
  );
}
