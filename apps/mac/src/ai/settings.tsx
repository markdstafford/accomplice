import type { RestClient } from '@accomplice/sdk';
import {
  Banner,
  Button,
  DetailEntry,
  DetailList,
  Menu,
  SettingsActions,
  SettingsHeading,
  Switch,
} from '@accomplice/ui';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TimelineEnvironment } from '../live/conversation-timeline.js';
import type { Session } from '../live/use-live-view.js';
import { focusAvailable } from '../shell/focus.js';
import {
  MainModel,
  mainProfileOf,
  modelFields,
  power,
  useChoices,
} from './choices.js';
import { DailyLimitField } from './daily-limit-field.js';
import { SimilarTextStatus } from './embedding-status.js';
import { IncompleteChecks } from './incomplete-checks.js';
import type { Profile } from './labels.js';
import {
  choiceOf,
  ModelField,
  sameChoice,
  type ModelChoice,
} from './model-field.js';
import { ProviderList, RepairButton, useProviders } from './provider-list.js';
import {
  activeConnections,
  areas,
  providerStop,
  stepsOf,
  waitingChecks,
  waitingConversations,
  type Area,
} from './providers.js';
import { Usage } from './usage.js';
import { useAi, type AiData, type Refresh } from './use-ai.js';

/** The local model that finds related messages. It works without a provider. */
function SupportingModels({
  client,
  healthy,
  cache,
  sessionId,
}: {
  client: RestClient;
  healthy: boolean;
  cache: QueryClient;
  sessionId: number;
}) {
  const status = useQuery(
    {
      queryKey: ['ai', sessionId, 'embeddings-status'],
      queryFn: ({ signal }) =>
        client.getAiEmbeddingsStatus({
          signal,
          query: { detail: 'progress' },
        }),
      enabled: healthy,
      refetchInterval: 5000,
      refetchIntervalInBackground: true,
      retry: false,
    },
    cache,
  );
  return (
    <>
      <SettingsHeading title="Supporting models" />
      <DetailList label="Supporting models">
        <DetailEntry name="Similar text">
          <div>Finds related messages for grouping and topics</div>
          <SimilarTextStatus
            status={status.isError ? undefined : status.data}
            loading={status.isPending}
          />
        </DetailEntry>
      </DetailList>
    </>
  );
}

function UsageSection(props: Parameters<typeof Usage>[0]) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsHeading title="Usage" />
      <SettingsActions>
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide usage' : 'Show usage'}
        </Button>
      </SettingsActions>
      {open && <Usage {...props} />}
    </>
  );
}

function Page({
  client,
  data,
  catalog,
  refresh,
  reportBusy,
  recoveredUpdate,
  children,
}: {
  client: RestClient;
  data: AiData;
  catalog: Parameters<typeof ProviderList>[0]['catalog'];
  refresh: Refresh;
  reportBusy: ((busy: boolean) => void) | undefined;
  recoveredUpdate?: boolean | undefined;
  children: ReactNode;
}) {
  const { configuration, connections, profiles, endpoints } = data;
  const { enabled, checks } = configuration;
  const providers = useProviders({ client, connections, refresh });
  const choices = useChoices(client, data, refresh);
  const { saving, notes, messages } = choices;
  const [draft, setDraft] = useState<string>();
  /** Read as the menu closes, when the menu itself may already be gone. */
  const opening = useRef<string>(undefined);
  const except = useRef<HTMLDivElement>(null);
  const now = Date.now();
  const active = activeConnections(connections);
  const connected = active.length > 0;
  const fields = modelFields(data, providers, catalog);
  const { names } = fields;
  const mainProfile = mainProfileOf(data);
  const shown = areas
    .map((area) => {
      const steps = stepsOf(area, checks);
      const chosen = new Set(
        steps.map(({ followsMain, profileId }) =>
          followsMain ? null : profileId,
        ),
      );
      const [own] = chosen;
      return {
        area,
        steps,
        own: steps.some(({ followsMain }) => !followsMain),
        differs: chosen.size > 1,
        profile:
          chosen.size === 1 ? profiles.find(({ id }) => id === own) : undefined,
      };
    })
    .filter(({ area, own }) => own || area.name === draft);
  const rest = areas.filter(
    ({ name }) => !shown.some(({ area }) => area.name === name),
  );
  // A cleared field takes the focus with it.
  const focusExcept = () =>
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        focusAvailable(
          except.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]'),
        );
    });
  async function choose(
    area: Area,
    profile: Profile | undefined,
    choice: ModelChoice | 'main',
  ) {
    const { name } = area;
    const unsaved = !shown.find((item) => item.area.name === name)?.own;
    if (choice === 'main' && unsaved) {
      setDraft(undefined);
      focusExcept();
      return;
    }
    if (choice !== 'main' && sameChoice(choiceOf(profile), choice)) return;
    if (!(await choices.chooseArea(area, choice))) return;
    setDraft((last) => (last === name ? undefined : last));
    if (choice === 'main') focusExcept();
  }
  useEffect(() => {
    reportBusy?.(saving);
    return () => reportBusy?.(false);
  }, [reportBusy, saving]);
  return (
    <>
      {active.map((connection) => {
        const stop = providerStop(connection, names, now);
        return (
          stop && (
            <Banner
              key={connection.id}
              tone="warn"
              action={
                <RepairButton
                  providers={providers}
                  connection={connection}
                  repair={stop.repair}
                />
              }
            >
              {stop.text}
              {waitingChecks(connection.waitingChecks)}
            </Banner>
          )
        );
      })}
      {recoveredUpdate && !enabled && (
        <Banner tone="warn">
          Some checks may run again, and you may be charged again. Your daily
          limit still applies.
        </Banner>
      )}
      <Switch
        label="Use AI"
        checked={enabled}
        disabled={!mainProfile}
        onCheckedChange={(next) => {
          if (notes[power]?.kind !== 'pending') void choices.setEnabled(next);
        }}
      />
      {messages[power] && <p role="status">{messages[power]}</p>}
      <SettingsHeading title="Model" />
      <MainModel data={data} fields={fields} choices={choices} />
      {connected && (
        <p>
          {/* The count changes too often to be announced. */}
          <span role="status">
            {enabled
              ? data.dailyLimit.reached
                ? 'AI is paused until the daily limit resets.'
                : 'AI is on.'
              : 'AI is off. Nothing is sent to your providers.'}
          </span>
          {enabled && waitingConversations(data.waitingConversations)}
        </p>
      )}
      {connected && enabled && data.waitingForGrouping && (
        <p>
          Accomplice groups messages into conversations before checking them.
        </p>
      )}
      {mainProfile && (
        <div ref={except}>
          {shown.length > 0 && <h3>Except</h3>}
          {shown.map(({ area, steps, own, differs, profile }) => (
            <ModelField
              {...fields}
              key={area.name}
              label={area.name}
              profile={profile}
              placeholder={differs ? 'Different models' : 'Choose a model'}
              exception
              steps={steps}
              feedback={notes[area.name]}
              message={messages[area.name]}
              disabled={saving}
              onChoose={(choice) => void choose(area, profile, choice)}
              onLeave={() => {
                // One that is being saved, or could not be, stays.
                if (!own && !saving && !choices.failed(area.name))
                  setDraft(undefined);
              }}
            />
          ))}
          {rest.length > 0 && (
            <SettingsActions>
              <Menu
                label="Use a different model for"
                trigger={<Button>Use a different model for…</Button>}
                onCloseAutoFocus={(event) => {
                  const field = except.current?.querySelector<HTMLElement>(
                    `[role="combobox"][aria-label="${opening.current}"]`,
                  );
                  opening.current = undefined;
                  if (!field) return;
                  event.preventDefault();
                  field.focus();
                }}
                items={rest.map(({ name }) => ({
                  kind: 'action' as const,
                  id: name,
                  label: name,
                  onSelect: () => {
                    opening.current = name;
                    setDraft(name);
                  },
                }))}
              />
            </SettingsActions>
          )}
        </div>
      )}
      <SettingsHeading title="Daily limit" />
      <DailyLimitField
        data={data}
        choices={choices}
        disabled={!connected}
        status
      />
      <SettingsHeading title="Providers" />
      <ProviderList
        providers={providers}
        choices={{ enabled, main: mainProfile, profiles, checks }}
        configurationVersion={configuration.version}
        endpoints={endpoints}
        catalog={catalog}
        now={now}
      />
      {children}
    </>
  );
}

/** Settings › AI: one page, from what stopped to what it cost. */
export function AiSettings({
  session,
  healthy,
  cache,
  accessEpoch = 0,
  timeline,
  reportBusy,
  recoveredUpdate,
}: {
  session: Session | undefined;
  healthy: boolean;
  cache: QueryClient;
  /** A choice is being saved. */
  recoveredUpdate?: boolean | undefined;
  reportBusy?: (busy: boolean) => void;
  accessEpoch?: number;
  timeline?: TimelineEnvironment;
}) {
  const { settings, catalog, refresh } = useAi({ session, healthy, cache });
  const status = !healthy
    ? 'Connect to Accomplice to see current AI settings.'
    : settings.isError
      ? 'AI settings are unavailable.'
      : !settings.data
        ? 'Loading AI settings…'
        : undefined;
  return (
    <>
      {status && <p role="status">{status}</p>}
      {healthy && settings.isError && (
        <SettingsActions>
          <Button onClick={() => void settings.refetch()}>Retry</Button>
        </SettingsActions>
      )}
      {session && settings.data && (
        <div inert={!healthy}>
          <Page
            recoveredUpdate={recoveredUpdate}
            key={session.id}
            reportBusy={reportBusy}
            client={session.client}
            data={settings.data}
            catalog={{ data: catalog.data, failed: catalog.isError }}
            refresh={refresh}
          >
            <SupportingModels
              client={session.client}
              healthy={healthy}
              cache={cache}
              sessionId={session.id}
            />
            {healthy && (
              <IncompleteChecks
                key={session.id + ':' + accessEpoch}
                session={session}
                accessEpoch={accessEpoch}
                timeline={timeline}
              />
            )}
            <UsageSection
              cache={cache}
              client={session.client}
              sessionId={session.id}
            />
          </Page>
        </div>
      )}
    </>
  );
}
