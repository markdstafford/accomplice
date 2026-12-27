import type { RouteInput } from '@accomplice/contract';
import { InvalidReplyError, type RestClient } from '@accomplice/sdk';
import {
  Banner,
  Button,
  DetailEntry,
  DetailList,
  Menu,
  SettingsActions,
  SettingsHeading,
  Switch,
  type FieldFeedback,
} from '@accomplice/ui';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TimelineEnvironment } from '../live/conversation-timeline.js';
import type { Session } from '../live/use-live-view.js';
import { focusAvailable } from '../shell/focus.js';
import { SimilarTextStatus } from './embedding-status.js';
import { IncompleteChecks } from './incomplete-checks.js';
import type { Connection, Profile } from './labels.js';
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
  profileConnection,
  providerNames,
  providerStop,
  stepsOf,
  waitingChecks,
  waitingConversations,
  type Area,
} from './providers.js';
import { Usage } from './usage.js';
import { couldNotSave, failureText, useAi, type AiData } from './use-ai.js';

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

type ConfigurationBody = Omit<
  RouteInput<'updateAiConfiguration', 'body'>,
  'expectedVersion'
>;
const power = 'power';
const main = 'main';

/** Saves choices one at a time, and says beside each how it went. */
function useChoices(
  client: RestClient,
  { configuration, profiles }: AiData,
  refresh: () => Promise<unknown>,
) {
  const [notes, setNotes] = useState<Partial<Record<string, FieldFeedback>>>(
    {},
  );
  const [messages, setMessages] = useState<Partial<Record<string, string>>>({});
  const [saving, setSaving] = useState(false);
  /** Made for a choice that could not be saved, so a retry uses it again. */
  const made = useRef<Profile[]>([]);
  async function profileFor({ connectionId, model }: ModelChoice) {
    const suitable = (profile: Profile) =>
      profile.kind === 'language' &&
      profile.current.model === model &&
      profileConnection(profile) === connectionId &&
      !Object.keys(profile.current.settings).length;
    const found = [...profiles, ...made.current].find(suitable);
    if (found) return found.id;
    const created = await client.createAiProfile({
      body: {
        kind: 'language',
        name: model,
        model,
        settings: {},
        target: { kind: 'remote', connectionId },
      },
    });
    made.current.push(created);
    return created.id;
  }
  async function save(
    field: string,
    body: () => ConfigurationBody | Promise<ConfigurationBody>,
  ) {
    const expectedVersion = configuration.version;
    setSaving(true);
    setNotes((last) => ({ ...last, [field]: { kind: 'pending' } }));
    setMessages((last) => ({ ...last, [field]: undefined }));
    try {
      const saved = await client.updateAiConfiguration({
        body: { ...(await body()), expectedVersion },
      });
      if (saved.version <= expectedVersion) throw new InvalidReplyError();
      await refresh();
      setNotes((last) => ({
        ...last,
        [field]: { kind: 'saved', at: Date.now() },
      }));
      return true;
    } catch (error) {
      const text = failureText(error);
      setMessages((last) => ({
        ...last,
        [field]:
          text !== couldNotSave
            ? text
            : // A model field says this in the space beside it.
              field === power
              ? 'Could not turn on AI. Check the model and its provider.'
              : undefined,
      }));
      setNotes((last) => ({ ...last, [field]: { kind: 'failed' } }));
      await refresh();
      return false;
    } finally {
      setSaving(false);
    }
  }
  return {
    notes,
    messages,
    saving,
    failed: (field: string) => notes[field]?.kind === 'failed',
    setEnabled: (enabled: boolean) => save(power, () => ({ enabled })),
    chooseMain: (choice: ModelChoice) =>
      save(main, async () => ({ mainProfileId: await profileFor(choice) })),
    /** A whole area, so its checks never differ. */
    chooseArea: ({ name, steps }: Area, choice: ModelChoice | 'main') =>
      save(name, async () => {
        const profileId = choice === 'main' ? null : await profileFor(choice);
        return { checks: steps.map((step) => ({ ...step, profileId })) };
      }),
  };
}

function Page({
  client,
  data,
  catalog,
  refresh,
  reportBusy,
  children,
}: {
  client: RestClient;
  data: AiData;
  catalog: Parameters<typeof ProviderList>[0]['catalog'];
  refresh: () => Promise<unknown>;
  reportBusy: ((busy: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const { configuration, connections, profiles, endpoints } = data;
  const { enabled, checks, waitingConversations: waiting } = configuration;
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
  const names = providerNames(
    connections.filter(
      ({ state, endpointId }) => state === 'active' || endpointId !== null,
    ),
  );
  const mainProfile = profiles.find(
    ({ id }) => id === configuration.mainProfileId,
  );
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
  function check(connection: Connection) {
    return {
      busy:
        providers.busy.includes(connection.id) || !!connection.health?.checking,
      run: () => providers.repair(connection, 'check'),
    };
  }
  const shared = { connections: active, names, catalog, check };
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
      <Switch
        label="Use AI"
        checked={enabled}
        disabled={!mainProfile}
        onCheckedChange={(next) => {
          if (!saving) void choices.setEnabled(next);
        }}
      />
      {messages[power] && <p role="status">{messages[power]}</p>}
      <SettingsHeading title="Model" />
      <ModelField
        {...shared}
        label="Use for everything"
        profile={mainProfile}
        placeholder={connected ? 'Choose a model' : 'Connect a provider first'}
        steps={checks.filter(({ followsMain }) => followsMain)}
        feedback={notes[main]}
        message={messages[main]}
        disabled={!connected || saving}
        onChoose={(choice) => {
          if (choice !== 'main' && !sameChoice(choiceOf(mainProfile), choice))
            void choices.chooseMain(choice);
        }}
      />
      {connected && (
        <p role="status">
          {enabled
            ? 'AI is on.' + waitingConversations(waiting)
            : 'AI is off. Nothing is sent to your providers.'}
        </p>
      )}
      {mainProfile && (
        <div ref={except}>
          {shown.length > 0 && <h3>Except</h3>}
          {shown.map(({ area, steps, own, differs, profile }) => (
            <ModelField
              {...shared}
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
}: {
  session: Session | undefined;
  healthy: boolean;
  cache: QueryClient;
  /** A choice is being saved. */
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
