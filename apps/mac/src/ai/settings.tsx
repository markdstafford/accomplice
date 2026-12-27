import { retryContentRead } from '../connection/async.js';
import { aiReadiness } from './readiness.js';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  Button,
  DetailList,
  DetailListItem,
  type FieldFeedback,
} from '@accomplice/ui';
import { ApiError, InvalidReplyError, TransportError } from '@accomplice/sdk';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Session } from '../live/use-live-view.js';
import {
  ProfileEditor,
  EndpointEditor,
  CredentialEditor,
  type Change,
} from './editors.js';
import { OutputWarning, RuntimeNotice, type Fix } from './connection-status.js';
import {
  checkRows,
  connectionOf,
  providerName,
  reasonLabels,
  stateLabels,
} from './labels.js';
import { Routing, type Choice } from './routing.js';
import { Subscriptions } from './subscriptions.js';
import { Usage } from './usage.js';
import { EmbeddingStatus } from './embedding-status.js';
import { CatchingUpNotice, IncompleteChecks } from './incomplete-checks.js';
import type { TimelineEnvironment } from '../live/conversation-timeline.js';

const allSections = [
  'Routing',
  'Profiles',
  'Endpoints and credentials',
  'Subscriptions',
  'Usage',
] as const;
type Section = (typeof allSections)[number];
type Editor = {
  section: 'Profiles' | 'Endpoints and credentials';
  id: string;
  /** Opening an item again shows its current values. */
  visit: number;
};

export function AiSettings({
  session,
  healthy,
  cache,
  setupOnly = false,
  primaryEditor = false,
  reportReady,
  reportBusy,
  reportFailure,
  accessEpoch = 0,
  timeline,
}: {
  session: Session | undefined;
  healthy: boolean;
  cache: QueryClient;
  setupOnly?: boolean;
  primaryEditor?: boolean;
  reportReady?: (ready: boolean) => void;
  reportBusy?: (busy: boolean) => void;
  reportFailure?: ((failed: boolean) => void) | undefined;
  accessEpoch?: number;
  timeline?: TimelineEnvironment;
}) {
  const sections = setupOnly ? allSections.slice(0, 4) : allSections;
  const client = session?.client;
  const [section, setSection] = useState<Section>('Routing');
  const [editor, setEditor] = useState<Editor>();
  const [formGeneration, resetForms] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [message, setMessage] = useState('');
  const [writeFailed, setWriteFailed] = useState(false);
  function attemptFailed(failed: boolean) {
    setWriteFailed(failed);
    reportFailure?.(failed);
  }
  const [notes, setNotes] = useState<Partial<Record<string, FieldFeedback>>>(
    {},
  );
  const note = (field: string, feedback: FieldFeedback) =>
    setNotes((last) => ({ ...last, [field]: feedback }));
  const tabId = useId();
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const query = useQuery(
    {
      queryKey: ['ai', session?.id, 'settings'],
      enabled: healthy && !!client,
      refetchInterval: 1000,
      refetchOnWindowFocus: 'always',
      retry: false,
      queryFn: ({ signal }) =>
        retryContentRead(
          signal,
          async (signal) => {
            const [configuration, readiness, profiles, endpoints, credentials] =
              await Promise.all([
                client!.getAiConfiguration({ signal }),
                client!.listAiReadiness({ signal }),
                client!.listAiProfiles({ signal }),
                client!.listAiEndpoints({ signal }),
                client!.listAiCredentials({ signal }),
              ]);
            return {
              configuration,
              readiness: readiness.items,
              profiles: profiles.items,
              endpoints: endpoints.items,
              credentials: credentials.items,
            };
          },
          2,
        ),
    },
    cache,
  );
  const connectionQuery = useQuery(
    {
      queryKey: ['ai', session?.id, 'connections'],
      queryFn: ({ signal }) => client!.listAiConnections({ signal }),
      enabled: healthy && !!client,
      retry: false,
      refetchInterval: 1000,
    },
    cache,
  );
  const embeddingStatus = useQuery(
    {
      queryKey: ['ai', session?.id, 'embeddings-status'],
      queryFn: ({ signal }) =>
        client!.getAiEmbeddingsStatus({
          signal,
          query: { detail: 'progress' },
        }),
      enabled: healthy && !!client && section === 'Routing',
      refetchInterval: section === 'Routing' && healthy ? 5000 : false,
      refetchIntervalInBackground: true,
      retry: false,
    },
    cache,
  );
  const refresh = () =>
    cache.invalidateQueries({ queryKey: ['ai', session?.id] });
  // What the owner typed stays in its form whatever the reply was.
  async function change(run: Change, field?: string) {
    if (pending.current || !healthy) return;
    pending.current = true;
    setBusy(true);
    reportBusy?.(true);
    setMessage('');
    if (field) note(field, { kind: 'pending' });
    try {
      await run();
      await refresh();
      attemptFailed(false);
      if (field) note(field, { kind: 'saved', at: Date.now() });
      else setMessage('AI settings saved.');
    } catch (error) {
      if (field) note(field, { kind: 'failed' });
      attemptFailed(true);
      const code = error instanceof ApiError ? error.code : undefined;
      const uncertain =
        error instanceof TransportError ||
        error instanceof InvalidReplyError ||
        (error instanceof ApiError &&
          (error.status >= 500 || code === 'idempotency_in_progress'));
      setMessage(
        code === 'ai_edit_conflict'
          ? 'Settings changed. Review the current values before trying again.'
          : code === 'ai_account_connected'
            ? 'This account is already connected.'
            : field && uncertain
              ? 'The route change could not be confirmed. Review the refreshed settings before selecting again.'
              : 'Could not save AI settings. Check the configuration and try again.',
      );
      await refresh();
    } finally {
      pending.current = false;
      setBusy(false);
      reportBusy?.(false);
    }
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % sections.length
        : event.key === 'ArrowLeft'
          ? (index + sections.length - 1) % sections.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? sections.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    setSection(sections[next]!);
    triggers.current[next]?.focus();
  }
  const data = query.data;
  const connections = connectionQuery.data?.items;
  const current = healthy && !query.isError;
  const languageReady =
    current && !!data && aiReadiness(data.configuration.checks) === 'ready';
  useEffect(() => {
    reportReady?.(languageReady);
  }, [languageReady, reportReady]);
  const disabled = busy || !healthy;
  function open(next: Section) {
    setSection(next);
    triggers.current[sections.indexOf(next)]?.focus();
  }
  function edit(section: Editor['section'], id: string) {
    setEditor((last) => ({ section, id, visit: (last?.visit ?? 0) + 1 }));
  }
  function fix(target: Fix) {
    if ('id' in target) edit(target.section, target.id);
    open(target.section);
  }
  function choose({ field, body }: Choice) {
    const expectedVersion = data!.configuration.version;
    void change(async () => {
      const saved = await client!.updateAiConfiguration({
        body: { ...body, expectedVersion },
      });
      if (saved.version <= expectedVersion) throw new InvalidReplyError();
    }, field);
  }
  return (
    <>
      <div role="tablist" aria-label="AI settings sections">
        {sections.map((name, i) => (
          <Button
            key={name}
            type="button"
            variant="ghost"
            role="tab"
            ref={(node) => {
              triggers.current[i] = node;
            }}
            id={tabId + i}
            aria-controls={tabId + '-panel'}
            aria-selected={section === name}
            tabIndex={section === name ? 0 : -1}
            onKeyDown={(event) => keyDown(event, i)}
            onClick={() => setSection(name)}
          >
            {name}
          </Button>
        ))}
      </div>
      <p role="status">
        {!healthy
          ? 'Connect to Accomplice to see current AI settings.'
          : busy
            ? 'Saving AI settings…'
            : query.isError
              ? 'AI settings are unavailable.'
              : !data
                ? 'Loading AI settings…'
                : message}
      </p>
      {setupOnly && writeFailed && (
        <Button
          variant="ghost"
          onClick={() => {
            attemptFailed(false);
            setMessage('');
            setNotes({});
            resetForms((n) => n + 1);
          }}
        >
          Discard attempted AI change
        </Button>
      )}
      {healthy && query.isError && (
        <Button type="button" onClick={() => void query.refetch()}>
          Retry AI settings
        </Button>
      )}
      {data && client && (
        <section
          role="tabpanel"
          id={tabId + '-panel'}
          aria-labelledby={tabId + sections.indexOf(section)}
          tabIndex={0}
        >
          {!connections ? (
            <>
              <p role="status">
                {connectionQuery.isError
                  ? 'Subscriptions are unavailable.'
                  : 'Loading subscriptions…'}
              </p>
              {connectionQuery.isError && (
                <Button onClick={() => void connectionQuery.refetch()}>
                  Retry
                </Button>
              )}
            </>
          ) : section === 'Routing' ? (
            <>
              <Routing
                configuration={data.configuration}
                profiles={data.profiles}
                connections={connections}
                endpoints={data.endpoints}
                search={data.readiness.find(({ check }) => check === 'search')}
                embeddingStatus={
                  <EmbeddingStatus
                    status={
                      embeddingStatus.isError ? undefined : embeddingStatus.data
                    }
                    loading={embeddingStatus.isPending}
                  />
                }
                notes={notes}
                disabled={disabled}
                primary={primaryEditor}
                choose={choose}
                fix={fix}
              />
              {!setupOnly && session && healthy && (
                <IncompleteChecks
                  key={session.id + ':' + accessEpoch}
                  session={session}
                  accessEpoch={accessEpoch}
                  timeline={timeline}
                  refreshVersion={formGeneration}
                  fixedLimit={(check) =>
                    data.configuration.checks.some((step) => {
                      const profile = data.profiles.find(
                        ({ id }) => id === step.profileId,
                      );
                      return (
                        step.check === check &&
                        !!profile &&
                        connectionOf(profile.current, connections)
                          ?.endpointId === null
                      );
                    })
                  }
                />
              )}
            </>
          ) : section === 'Subscriptions' ? (
            <Subscriptions
              connections={connections.filter(
                ({ endpointId }) => endpointId === null,
              )}
              client={client}
              change={change}
              disabled={disabled}
              primary={primaryEditor}
            />
          ) : null}
          {connectionQuery.isError && (
            <>
              {connections && (
                <p role="status">Subscriptions are unavailable.</p>
              )}
              <Button onClick={() => void connectionQuery.refetch()}>
                Retry
              </Button>
            </>
          )}
          {section === 'Profiles' && connections && (
            <>
              <DetailList label="Profiles">
                {data.profiles.map((profile) => (
                  <DetailListItem
                    key={profile.id}
                    name={profile.current.name}
                    onActivate={() => edit(section, profile.id)}
                  >
                    <div>
                      {profile.current.model} · Revision{' '}
                      {profile.current.revisionNumber} ·{' '}
                      {stateLabels[profile.check.status]}
                    </div>
                    {checkRows.map(({ name, checks }) => {
                      const step = data.configuration.checks.find(
                        (step) =>
                          step.profileId === profile.id &&
                          step.outputWarning &&
                          checks.includes(step.check),
                      );
                      return (
                        step?.outputWarning && (
                          <OutputWarning
                            key={name}
                            name={name}
                            warning={step.outputWarning}
                          />
                        )
                      );
                    })}
                    <div>
                      Provider:{' '}
                      {providerName(connectionOf(profile.current, connections))}
                    </div>
                  </DetailListItem>
                ))}
              </DetailList>
              <Button type="button" onClick={() => edit(section, 'new')}>
                Add profile
              </Button>
              {editor?.section === 'Profiles' && (
                <ProfileEditor
                  key={editor.id + ':' + editor.visit + ':' + formGeneration}
                  profile={data.profiles.find((row) => row.id === editor.id)}
                  connections={connections}
                  primary={primaryEditor}
                  disabled={disabled}
                  client={client}
                  cache={cache}
                  sessionId={session.id}
                  change={change}
                />
              )}
            </>
          )}
          {section === 'Endpoints and credentials' && (
            <>
              <DetailList label="Endpoints">
                {data.endpoints.map((endpoint) => (
                  <DetailListItem
                    key={endpoint.id}
                    name={endpoint.name}
                    onActivate={() => edit(section, endpoint.id)}
                  >
                    <div>
                      {endpoint.protocol} · {endpoint.baseAddress} ·{' '}
                      {data.credentials.find(
                        (c) => c.id === endpoint.credentialId,
                      )?.name ?? 'No credential'}
                    </div>
                    {endpoint.catchingUp && <CatchingUpNotice />}
                    {endpoint.runtime ? (
                      <RuntimeNotice runtime={endpoint.runtime} />
                    ) : (
                      <div>
                        Connection: {endpoint.check.status}
                        {endpoint.check.reason
                          ? ' — ' + reasonLabels[endpoint.check.reason]
                          : ''}
                        {endpoint.check.checkedAt !== null && (
                          <>
                            {' '}
                            ·{' '}
                            {new Date(
                              endpoint.check.checkedAt,
                            ).toLocaleString()}
                          </>
                        )}
                      </div>
                    )}
                  </DetailListItem>
                ))}
              </DetailList>
              <Button type="button" onClick={() => edit(section, 'new')}>
                Add endpoint
              </Button>
              {editor?.section === 'Endpoints and credentials' && (
                <EndpointEditor
                  key={editor.id + ':' + editor.visit + ':' + formGeneration}
                  endpoint={data.endpoints.find((row) => row.id === editor.id)}
                  credentials={data.credentials}
                  primary={primaryEditor}
                  disabled={disabled}
                  change={change}
                  client={client}
                />
              )}
              <h3>Credentials</h3>
              {data.credentials.map((credential) => (
                <CredentialEditor
                  key={credential.id + ':' + formGeneration}
                  credential={credential}
                  reportBusy={reportBusy}
                  reportFailure={setupOnly ? attemptFailed : undefined}
                  client={client}
                  refresh={refresh}
                />
              ))}
              <CredentialEditor
                client={client}
                refresh={refresh}
                reportBusy={reportBusy}
                reportFailure={setupOnly ? attemptFailed : undefined}
                primary={primaryEditor && !editor && !data.credentials.length}
              />
            </>
          )}
          {section === 'Usage' && (
            <Usage cache={cache} client={client} sessionId={session.id} />
          )}
        </section>
      )}
    </>
  );
}
