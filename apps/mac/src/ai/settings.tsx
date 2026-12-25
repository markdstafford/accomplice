import { retryContentRead } from '../connection/async.js';
import { aiReadiness } from './readiness.js';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  Button,
  Confirmation,
  DataTable,
  DetailList,
  DetailListItem,
  Select,
  SettingsControl,
  type FieldFeedback,
} from '@accomplice/ui';
import { focusAvailable } from '../shell/focus.js';
import {
  aiTasks,
  type AiEmbeddingConflict,
  type RouteOutput,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError, TransportError } from '@accomplice/sdk';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Session } from '../live/use-live-view.js';
import {
  ProfileEditor,
  EndpointEditor,
  CredentialEditor,
  type Profile,
  type Change,
} from './editors.js';
import { taskLabels, reasonLabels, stateLabels, labelModel } from './labels.js';
import { Usage } from './usage.js';
import { ClaudeTeamSettings, SubscriptionNotice } from './subscription.js';
import { EmbeddingStatus } from './embedding-status.js';
import { CatchingUpNotice, IncompleteChecks } from './incomplete-checks.js';
import type { TimelineEnvironment } from '../live/conversation-timeline.js';

const allSections = [
  'Routing',
  'Profiles',
  'Endpoints and credentials',
  'Claude Team',
  'Usage',
] as const;
type Section = (typeof allSections)[number];
type Route = RouteOutput<'listAiRoutes'>['items'][number];
const pauseCopy: Record<NonNullable<Route['runtime']>['failureClass'], string> =
  {
    unauthorized:
      'The provider rejected these credentials. Check the API key and its access.',
    quota:
      "The provider rejected requests because of quota or billing. Check your provider's spend limit and available quota.",
    'rate-limited':
      'The provider is limiting requests. Accomplice will retry automatically.',
    'server-error':
      'The provider reported a server error. Accomplice will retry automatically.',
    network:
      "Accomplice couldn't reach the provider. Check your connection and the endpoint address.",
    'provider-rejected':
      'The provider rejected inference requests. Accomplice will check again automatically.',
    storage:
      "Accomplice paused AI checks because it couldn't save an answer. It will keep trying to save.",
  };

function RuntimeNotice({
  runtime,
}: {
  runtime: NonNullable<Route['runtime']>;
}) {
  return (
    <div role="status">
      <p>Model work paused</p>
      <p>{pauseCopy[runtime.failureClass]}</p>
      {runtime.failureClass !== 'storage' && (
        <p>
          {runtime.state === 'checking'
            ? 'Checking…'
            : runtime.nextCheckAtMs !== null &&
              'Next check: ' +
                new Date(runtime.nextCheckAtMs).toLocaleTimeString()}
        </p>
      )}
    </div>
  );
}

function OutputWarning({
  task,
  warning,
}: {
  task: Route['task'];
  warning: NonNullable<Route['outputWarning']>;
}) {
  const format = new Intl.NumberFormat('en-US');
  return (
    <p>
      {taskLabels[task]}: Output limit {format.format(warning.limit)} is below
      the {format.format(warning.needed)} this task needs. Answers may be cut
      off.{warning.reasoningCounts && ' Reasoning counts against the limit.'}
      {warning.truncatedCalls > 0 &&
        ' Truncated calls since this revision was saved: ' +
          format.format(warning.truncatedCalls) +
          '.'}
    </p>
  );
}
type RouteEdit = {
  task: Route['task'];
  profileId: string;
  expectedVersion: number;
};
type Editor = { section: 'Profiles' | 'Endpoints and credentials'; id: string };
const endpointReasons = new Set<Route['reason']>([
  'missing-credential',
  'credential-unavailable',
  'unchecked',
  'unreachable',
  'unauthorized',
]);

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
  const sections = setupOnly ? allSections.slice(0, 3) : allSections;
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
  const [notes, setNotes] = useState<
    Partial<Record<Route['task'], FieldFeedback>>
  >({});
  const routeTriggers = useRef<
    Partial<Record<Route['task'], HTMLButtonElement | null>>
  >({});
  function note(route: RouteEdit, feedback: FieldFeedback | undefined) {
    setNotes((last) => {
      const next = { ...last };
      if (feedback) next[route.task] = feedback;
      else delete next[route.task];
      return next;
    });
  }
  const [approval, setApproval] = useState<{
    details: AiEmbeddingConflict;
    change: Change;
    route?: RouteEdit;
  }>();
  const approvalInitiator = useRef<HTMLElement | null>(null);
  const tabId = useId();
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const query = useQuery(
    {
      queryKey: ['ai', session?.id, setupOnly ? 'setup-settings' : 'settings'],
      enabled: healthy && !!client,
      refetchInterval: 1000,
      refetchOnWindowFocus: 'always',
      retry: false,
      queryFn: ({ signal }) =>
        retryContentRead(
          signal,
          async (signal) => {
            const [routes, profiles, endpoints, credentials] =
              await Promise.all([
                client!.listAiRoutes({ signal }),
                setupOnly
                  ? client!.listAiProfiles({ signal })
                  : client!.listAiExtendedProfiles({ signal }),
                client!.listAiEndpoints({ signal }),
                client!.listAiCredentials({ signal }),
              ]);
            return {
              routes: routes.items,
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
  const team = useQuery(
    {
      queryKey: ['ai', session?.id, 'subscription'],
      queryFn: ({ signal }) => client!.getAiSubscription({ signal }),
      enabled: healthy && !!client && !setupOnly,
      retry: false,
      refetchInterval: 2000,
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
  async function change(run: Change, token?: string, route?: RouteEdit) {
    if (pending.current || !healthy) return;
    const initiator = document.activeElement;
    pending.current = true;
    setBusy(true);
    reportBusy?.(true);
    setMessage('');
    if (route) note(route, { kind: 'pending' });
    try {
      const result = await run(token);
      if (route) {
        const reply = result as Route;
        if (
          reply.task !== route.task ||
          reply.profileId !== route.profileId ||
          reply.version <= route.expectedVersion
        )
          throw new InvalidReplyError();
      }
      await refresh();
      attemptFailed(false);
      if (route) note(route, { kind: 'saved', at: Date.now() });
      else setMessage('AI settings saved.');
    } catch (error) {
      if (error instanceof ApiError && error.embedding) {
        approvalInitiator.current = route
          ? (routeTriggers.current[route.task] ?? null)
          : initiator instanceof HTMLElement
            ? initiator
            : null;
        if (route) note(route, undefined);
        setApproval({
          details: error.embedding,
          change: run,
          ...(route && { route }),
        });
      } else if (
        error instanceof ApiError &&
        error.code === 'ai_edit_conflict'
      ) {
        await refresh();
        resetForms((n) => n + 1);
        attemptFailed(true);
        if (route) note(route, { kind: 'failed' });
        setMessage(
          'Settings changed. Review the current values before trying again.',
        );
      } else {
        if (route) note(route, { kind: 'failed' });
        attemptFailed(true);
        const uncertain =
          error instanceof TransportError ||
          error instanceof InvalidReplyError ||
          (error instanceof ApiError &&
            (error.status >= 500 || error.code === 'idempotency_in_progress'));
        setMessage(
          route && uncertain
            ? 'The route change could not be confirmed. Review the refreshed settings before selecting again.'
            : 'Could not save AI settings. Check the configuration and try again.',
        );
        await refresh();
      }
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
  const data = healthy && !query.isError ? query.data : undefined;
  const languageReady = !!data && aiReadiness(data.routes) === 'ready';
  useEffect(() => {
    reportReady?.(languageReady);
  }, [languageReady, reportReady]);
  function editReason(route: Route, profile: Profile) {
    if (
      (route.runtime || endpointReasons.has(route.reason)) &&
      profile.current.target.kind === 'remote'
    ) {
      setEditor({
        section: 'Endpoints and credentials',
        id: profile.current.target.endpointId,
      });
      setSection('Endpoints and credentials');
      triggers.current[2]?.focus();
    } else {
      setEditor({ section: 'Profiles', id: profile.id });
      setSection('Profiles');
      triggers.current[1]?.focus();
    }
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
          {section === 'Routing' && (
            <>
              {data.routes.some((route) => route.status === 'needs-setup') && (
                <p role="status">
                  {
                    data.routes.filter(
                      (route) => route.status === 'needs-setup',
                    ).length
                  }{' '}
                  AI routes need setup.
                </p>
              )}
              <DataTable label="Task routes" fields>
                <thead role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">
                      Task
                    </th>
                    <th scope="col" role="columnheader">
                      Profile
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {aiTasks.map((task) => {
                    const route = data.routes.find((row) => row.task === task);
                    const profile = data.profiles.find(
                      (row) => row.id === route?.profileId,
                    );
                    if (!route || !profile) return null;
                    return (
                      <tr key={task} role="row">
                        <th role="rowheader" scope="row">
                          {taskLabels[task]}
                        </th>
                        <td role="cell">
                          <SettingsControl feedback={notes[task] ?? null}>
                            <Select
                              label={taskLabels[task] + ' profile'}
                              value={route.profileId}
                              disabled={busy}
                              ref={(node) => {
                                routeTriggers.current[task] = node;
                              }}
                              onValueChange={(profileId) => {
                                if (profileId === route.profileId) return;
                                const expectedVersion = route.version;
                                void change(
                                  (embeddingConfirmation) =>
                                    client.updateAiRoute({
                                      params: { task },
                                      body: {
                                        profileId,
                                        expectedVersion,
                                        ...(embeddingConfirmation && {
                                          embeddingConfirmation,
                                        }),
                                      },
                                    }),
                                  undefined,
                                  { task, profileId, expectedVersion },
                                );
                              }}
                              options={data.profiles
                                .filter(
                                  (item) =>
                                    (task !== 'embedding' ||
                                      item.current.target.kind !==
                                        'subscription') &&
                                    item.kind ===
                                      (task === 'embedding'
                                        ? 'embedding'
                                        : 'language'),
                                )
                                .map((item) => ({
                                  value: item.id,
                                  label: item.current.name,
                                }))}
                            />
                          </SettingsControl>
                          {profile.current.target.kind === 'subscription' &&
                          team.data &&
                          !team.isError ? (
                            <>
                              <SubscriptionNotice
                                state={team.data}
                                route={team.data.routes.find(
                                  (r) => r.task === task,
                                )}
                              />
                              {!team.data.availability && (
                                <Button
                                  onClick={() => {
                                    setSection('Claude Team');
                                    triggers.current[3]?.focus();
                                  }}
                                >
                                  Review Claude Team
                                </Button>
                              )}
                            </>
                          ) : profile.current.target.kind === 'subscription' ? (
                            <p role="status">
                              {team.isError
                                ? 'AI settings are unavailable.'
                                : 'Loading Claude Team settings…'}
                            </p>
                          ) : route.runtime ? (
                            <>
                              <RuntimeNotice runtime={route.runtime} />
                              <Button
                                type="button"
                                onClick={() => editReason(route, profile)}
                              >
                                Edit endpoint
                              </Button>
                            </>
                          ) : (
                            <p>
                              {stateLabels[route.status]}
                              {route.reason
                                ? ': ' + reasonLabels[route.reason]
                                : ''}
                            </p>
                          )}
                          {route.catchingUp && <CatchingUpNotice />}
                          {route.outputWarning && (
                            <OutputWarning
                              task={task}
                              warning={route.outputWarning}
                            />
                          )}
                          {task === 'embedding' && (
                            <EmbeddingStatus
                              status={
                                embeddingStatus.isError
                                  ? undefined
                                  : embeddingStatus.data
                              }
                              loading={embeddingStatus.isPending}
                              label={(profileId, model) =>
                                data.profiles.find(
                                  (p) =>
                                    p.id === profileId &&
                                    p.current.model === model,
                                )?.current.name ?? labelModel(model)
                              }
                            />
                          )}
                          {profile.current.target.kind !== 'subscription' &&
                            !route.runtime &&
                            route.reason &&
                            route.reason !== 'runtime-unavailable' &&
                            route.reason !== 'model-file-missing' && (
                              <Button
                                type="button"
                                onClick={() => editReason(route, profile)}
                              >
                                {endpointReasons.has(route.reason)
                                  ? 'Edit endpoint'
                                  : 'Edit profile'}
                              </Button>
                            )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
              {!setupOnly && session && healthy && (
                <IncompleteChecks
                  key={session.id + ':' + accessEpoch}
                  session={session}
                  accessEpoch={accessEpoch}
                  timeline={timeline}
                  refreshVersion={formGeneration}
                />
              )}
            </>
          )}
          {section === 'Claude Team' &&
            (team.data && !team.isError ? (
              <ClaudeTeamSettings
                state={team.data}
                client={client}
                change={change}
                disabled={busy}
              />
            ) : (
              <>
                <p role="status">
                  {team.isError
                    ? 'Claude Team settings are unavailable.'
                    : 'Loading Claude Team settings…'}
                </p>
                {team.isError && (
                  <Button onClick={() => void team.refetch()}>
                    Retry Claude Team settings
                  </Button>
                )}
              </>
            ))}
          {section === 'Profiles' && (
            <>
              <DetailList label="Profiles">
                {data.profiles.map((profile) => (
                  <DetailListItem
                    key={profile.id}
                    name={profile.current.name}
                    onActivate={() => setEditor({ section, id: profile.id })}
                  >
                    <div>
                      {labelModel(profile.current.model)} · Revision{' '}
                      {profile.current.revisionNumber} ·{' '}
                      {stateLabels[profile.check.status]}
                    </div>
                    {data.routes.map(
                      (route) =>
                        route.profileId === profile.id &&
                        route.outputWarning && (
                          <OutputWarning
                            key={route.task}
                            task={route.task}
                            warning={route.outputWarning}
                          />
                        ),
                    )}
                    <div>
                      Target:{' '}
                      {profile.current.target.kind === 'local'
                        ? profile.current.target.fileName
                        : profile.current.target.kind === 'subscription'
                          ? 'Claude Team'
                          : data.endpoints.find(
                              (e) =>
                                e.id ===
                                (profile.current.target.kind === 'remote'
                                  ? profile.current.target.endpointId
                                  : ''),
                            )?.name}
                    </div>
                  </DetailListItem>
                ))}
              </DetailList>
              <Button
                type="button"
                onClick={() => setEditor({ section, id: 'new' })}
              >
                Add profile
              </Button>
              {editor?.section === 'Profiles' && (
                <ProfileEditor
                  key={editor.id + ':' + formGeneration}
                  profile={data.profiles.find((row) => row.id === editor.id)}
                  endpoints={data.endpoints}
                  binding={team.data?.binding}
                  extended={!setupOnly}
                  primary={primaryEditor}
                  disabled={busy}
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
                    onActivate={() => setEditor({ section, id: endpoint.id })}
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
              <Button
                type="button"
                onClick={() => setEditor({ section, id: 'new' })}
              >
                Add endpoint
              </Button>
              {editor?.section === 'Endpoints and credentials' && (
                <EndpointEditor
                  key={editor.id + ':' + formGeneration}
                  endpoint={data.endpoints.find((row) => row.id === editor.id)}
                  credentials={data.credentials}
                  primary={primaryEditor}
                  disabled={busy}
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
      <Confirmation
        open={!!approval && healthy}
        onOpenChange={(open) => {
          if (!open) setApproval(undefined);
        }}
        title={
          approval?.details.impact.kind === 'cancel-build'
            ? 'Cancel the embedding build?'
            : 'Start a new embedding space?'
        }
        description={
          approval?.details.impact.kind === 'cancel-build'
            ? 'The current building space will be discarded. The serving space will remain in use.'
            : 'A new space will be recorded, replacing any building space. An existing serving space will stay available.'
        }
        restoreFocus={() => {
          if (!focusAvailable(approvalInitiator.current))
            focusAvailable(triggers.current[sections.indexOf(section)]);
        }}
        confirmLabel="Confirm"
        confirm={() => {
          if (!approval) return;
          setApproval(undefined);
          void change(
            approval.change,
            approval.details.embeddingConfirmation,
            approval.route,
          );
        }}
      >
        {approval && (
          <p>
            Proposed model: {approval.details.impact.model}
            {approval.details.impact.servingSpaceId && (
              <>
                <br />
                Serving: {approval.details.impact.servingSpaceId}
              </>
            )}
            {approval.details.impact.buildingSpaceId && (
              <>
                <br />
                Building: {approval.details.impact.buildingSpaceId}
              </>
            )}
          </p>
        )}
      </Confirmation>
    </>
  );
}
