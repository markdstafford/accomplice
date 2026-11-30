import { useQuery, type QueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import {
  aiTasks,
  type AiEmbeddingConflict,
  type RouteOutput,
} from '@accomplice/contract';
import { ApiError } from '@accomplice/sdk';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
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
import { EmbeddingStatus } from './embedding-status.js';

const sections = [
  'Routing',
  'Profiles',
  'Endpoints and credentials',
  'Usage',
] as const;
type Section = (typeof sections)[number];
type Route = RouteOutput<'updateAiRoute'>;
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
}: {
  session: Session | undefined;
  healthy: boolean;
  cache: QueryClient;
}) {
  const client = session?.client;
  const [section, setSection] = useState<Section>('Routing');
  const [editor, setEditor] = useState<Editor>();
  const [formGeneration, resetForms] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [message, setMessage] = useState('');
  const [approval, setApproval] = useState<{
    details: AiEmbeddingConflict;
    change: Change;
  }>();
  const approvalInitiator = useRef<HTMLElement | null>(null);
  const tabId = useId();
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const query = useQuery(
    {
      queryKey: ['ai', session?.id, 'settings'],
      enabled: healthy && !!client,
      refetchInterval: 5000,
      refetchIntervalInBackground: true,
      retry: false,
      queryFn: async ({ signal }) => {
        const [routes, profiles, endpoints, credentials] = await Promise.all([
          client!.listAiRoutes({ signal }),
          client!.listAiProfiles({ signal }),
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
    },
    cache,
  );
  const embeddingStatus = useQuery(
    {
      queryKey: ['ai', session?.id, 'embeddings-status'],
      queryFn: ({ signal }) => client!.getAiEmbeddingsStatus({ signal }),
      enabled: healthy && !!client && section === 'Routing',
      refetchInterval: section === 'Routing' && healthy ? 5000 : false,
      refetchIntervalInBackground: true,
      retry: false,
    },
    cache,
  );
  const refresh = () =>
    cache.invalidateQueries({ queryKey: ['ai', session?.id] });
  async function change(run: Change, token?: string) {
    if (pending.current || !healthy) return;
    const initiator = document.activeElement;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      await run(token);
      await refresh();
      setMessage('AI settings saved.');
    } catch (error) {
      if (error instanceof ApiError && error.embedding) {
        approvalInitiator.current =
          initiator instanceof HTMLElement ? initiator : null;
        setApproval({ details: error.embedding, change: run });
      } else if (
        error instanceof ApiError &&
        error.code === 'ai_edit_conflict'
      ) {
        await refresh();
        resetForms((n) => n + 1);
        setMessage(
          'Settings changed. Review the current values before trying again.',
        );
      } else {
        setMessage(
          'Could not save AI settings. Check the configuration and try again.',
        );
        await refresh();
      }
    } finally {
      pending.current = false;
      setBusy(false);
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
  function editReason(route: Route, profile: Profile) {
    if (
      endpointReasons.has(route.reason) &&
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
          <button
            key={name}
            type="button"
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
          </button>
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
      {healthy && query.isError && (
        <button type="button" onClick={() => void query.refetch()}>
          Retry AI settings
        </button>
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
              <ul aria-label="Task routes">
                {aiTasks.map((task) => {
                  const route = data.routes.find((row) => row.task === task);
                  const profile = data.profiles.find(
                    (row) => row.id === route?.profileId,
                  );
                  if (!route || !profile) return null;
                  return (
                    <li key={task}>
                      <label>
                        {taskLabels[task]}
                        <select
                          aria-label={taskLabels[task] + ' profile'}
                          value={route.profileId}
                          disabled={busy}
                          onChange={(event) => {
                            const profileId = event.target.value,
                              expectedVersion = route.version;
                            void change((embeddingConfirmation) =>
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
                            );
                          }}
                        >
                          {data.profiles
                            .filter(
                              (item) =>
                                item.kind ===
                                (task === 'embedding'
                                  ? 'embedding'
                                  : 'language'),
                            )
                            .map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.current.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <p>
                        {stateLabels[route.status]}
                        {route.reason ? ': ' + reasonLabels[route.reason] : ''}
                      </p>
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
                                p.id === profileId && p.current.model === model,
                            )?.current.name ?? labelModel(model)
                          }
                        />
                      )}
                      {route.reason &&
                        route.reason !== 'runtime-unavailable' &&
                        route.reason !== 'model-file-missing' && (
                          <button
                            type="button"
                            onClick={() => editReason(route, profile)}
                          >
                            {endpointReasons.has(route.reason)
                              ? 'Edit endpoint'
                              : 'Edit profile'}
                          </button>
                        )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {section === 'Profiles' && (
            <>
              <ul>
                {data.profiles.map((profile) => (
                  <li key={profile.id}>
                    <button
                      type="button"
                      onClick={() => setEditor({ section, id: profile.id })}
                    >
                      {profile.current.name}
                    </button>
                    {' — '}
                    {labelModel(profile.current.model)} · Revision{' '}
                    {profile.current.revisionNumber} ·{' '}
                    {stateLabels[profile.check.status]}
                    <div>
                      Target:{' '}
                      {profile.current.target.kind === 'local'
                        ? profile.current.target.fileName
                        : data.endpoints.find(
                            (e) =>
                              e.id ===
                              (profile.current.target.kind === 'remote'
                                ? profile.current.target.endpointId
                                : ''),
                          )?.name}
                    </div>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => setEditor({ section, id: 'new' })}
              >
                Add profile
              </button>
              {editor?.section === 'Profiles' && (
                <ProfileEditor
                  key={editor.id + ':' + formGeneration}
                  profile={data.profiles.find((row) => row.id === editor.id)}
                  endpoints={data.endpoints}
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
              <ul>
                {data.endpoints.map((endpoint) => (
                  <li key={endpoint.id}>
                    <button
                      type="button"
                      onClick={() => setEditor({ section, id: endpoint.id })}
                    >
                      {endpoint.name}
                    </button>
                    <div>
                      {endpoint.protocol} · {endpoint.baseAddress} ·{' '}
                      {data.credentials.find(
                        (c) => c.id === endpoint.credentialId,
                      )?.name ?? 'No credential'}
                    </div>
                    <p>
                      Connection: {endpoint.check.status}
                      {endpoint.check.reason
                        ? ' — ' + reasonLabels[endpoint.check.reason]
                        : ''}
                      {endpoint.check.checkedAt !== null && (
                        <>
                          {' '}
                          ·{' '}
                          {new Date(endpoint.check.checkedAt).toLocaleString()}
                        </>
                      )}
                    </p>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => setEditor({ section, id: 'new' })}
              >
                Add endpoint
              </button>
              {editor?.section === 'Endpoints and credentials' && (
                <EndpointEditor
                  key={editor.id + ':' + formGeneration}
                  endpoint={data.endpoints.find((row) => row.id === editor.id)}
                  credentials={data.credentials}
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
                  client={client}
                  refresh={refresh}
                />
              ))}
              <CredentialEditor client={client} refresh={refresh} />
            </>
          )}
          {section === 'Usage' && (
            <Usage cache={cache} client={client} sessionId={session.id} />
          )}
        </section>
      )}
      <Dialog.Root
        open={!!approval && healthy}
        onOpenChange={(open) => {
          if (!open) setApproval(undefined);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="appearance-overlay" />
          <Dialog.Content
            className="appearance"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = approvalInitiator.current;
              (target?.isConnected
                ? target
                : triggers.current[sections.indexOf(section)]
              )?.focus();
            }}
          >
            <Dialog.Title>
              {approval?.details.impact.kind === 'cancel-build'
                ? 'Cancel the embedding build?'
                : 'Start a new embedding space?'}
            </Dialog.Title>
            <Dialog.Description>
              {approval?.details.impact.kind === 'cancel-build'
                ? 'The current building space will be discarded. The serving space will remain in use.'
                : 'A new space will be recorded, replacing any building space. An existing serving space will stay available.'}
            </Dialog.Description>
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
            <Dialog.Close asChild>
              <button type="button">Cancel</button>
            </Dialog.Close>
            <button
              type="button"
              onClick={() => {
                if (!approval) return;
                setApproval(undefined);
                void change(
                  approval.change,
                  approval.details.embeddingConfirmation,
                );
              }}
            >
              Confirm
            </button>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
