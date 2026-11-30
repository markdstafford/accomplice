import { useQuery, type QueryClient } from '@tanstack/react-query';
import { createProfileBody, type RouteOutput } from '@accomplice/contract';
import {
  ApiError,
  TransportError,
  InvalidReplyError,
  type RestClient,
} from '@accomplice/sdk';
import { useRef, useState, type FormEvent } from 'react';
import { labelModel, reasonLabels } from './labels.js';

export type Profile = RouteOutput<'createAiProfile'>;
type Endpoint = RouteOutput<'createAiEndpoint'>;
type Credential = RouteOutput<'createAiCredential'>;
export type Change = (confirmation?: string) => Promise<unknown>;
export type EditProps = {
  client: RestClient;
  disabled: boolean;
  change: (run: Change) => Promise<void>;
};
export function ProfileEditor({
  profile,
  endpoints,
  disabled,
  change,
  client,
  cache,
  sessionId,
}: EditProps & {
  profile?: Profile | undefined;
  endpoints: Endpoint[];
  cache: QueryClient;
  sessionId: number;
}) {
  const rev = profile?.current;
  const [kind, setKind] = useState<'language' | 'embedding'>(
    profile?.kind ?? 'language',
  );
  const [target, setTarget] = useState<'local' | 'remote'>(
    rev?.target.kind ?? 'remote',
  );
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const [before, setBefore] = useState<number>();
  const historyQuery = useQuery(
    {
      queryKey: ['ai', sessionId, 'revisions', profile?.id, before],
      enabled: history && !!profile,
      retry: false,
      queryFn: ({ signal }) =>
        client.listAiProfileRevisions({
          params: { id: profile!.id },
          query: {
            limit: '10',
            ...(before && { beforeRevision: String(before) }),
          },
          signal,
        }),
    },
    cache,
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? '');
    const parsed = createProfileBody.safeParse({
      name: value('name'),
      model: value('model'),
      kind,
      target:
        target === 'local' && kind === 'embedding'
          ? {
              kind: 'local',
              runtime: 'node-llama-cpp',
              fileName: value('file'),
              checksum: value('checksum'),
            }
          : {
              kind: 'remote',
              endpointId: value('endpoint'),
              ...(kind === 'embedding' &&
                value('pin') && { pinnedModelVersion: value('pin') }),
            },
      settings:
        kind === 'language'
          ? {
              ...(value('max') && { maxOutputTokens: Number(value('max')) }),
              ...(value('effort') && { effort: value('effort') }),
              ...(value('thinking') && { thinking: 'adaptive' }),
            }
          : {
              dimension: Number(value('dimension')),
              unitRecipeId: value('unit'),
              topicRecipeId: value('topic'),
            },
    });
    if (!parsed.success) {
      setError('Check the model, target, and settings.');
      return;
    }
    setError('');
    const body = parsed.data;
    void change((embeddingConfirmation) =>
      profile
        ? client.updateAiProfile({
            params: { id: profile.id },
            body: {
              ...body,
              expectedRevisionId: profile.current.id,
              ...(embeddingConfirmation && { embeddingConfirmation }),
            },
          })
        : client.createAiProfile({ body }),
    );
  }
  const initialLanguage =
    rev && !('dimension' in rev.settings) ? rev.settings : undefined;
  const initialEmbedding =
    rev && 'dimension' in rev.settings ? rev.settings : undefined;
  return (
    <>
      <form onSubmit={submit} aria-label="Profile editor">
        <fieldset disabled={disabled}>
          <legend>{profile ? 'Edit profile' : 'New profile'}</legend>
          <label>
            Name <input name="name" required defaultValue={rev?.name} />
          </label>
          <label>
            Kind{' '}
            <select
              value={kind}
              disabled={!!profile}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              <option value="language">Language</option>
              <option value="embedding">Embedding</option>
            </select>
          </label>
          <label>
            Model{' '}
            <input
              name="model"
              required
              placeholder="Choose a model"
              defaultValue={
                rev && labelModel(rev.model) !== 'Choose a model'
                  ? rev.model
                  : ''
              }
            />
          </label>
          {kind === 'embedding' && (
            <label>
              Target{' '}
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value as typeof target)}
              >
                <option value="remote">Endpoint</option>
                <option value="local">Local runtime</option>
              </select>
            </label>
          )}
          {kind === 'language' || target === 'remote' ? (
            <>
              <label>
                Endpoint{' '}
                <select
                  name="endpoint"
                  required
                  defaultValue={
                    rev?.target.kind === 'remote' ? rev.target.endpointId : ''
                  }
                >
                  <option value="">Select endpoint</option>
                  {endpoints
                    .filter(
                      (e) =>
                        kind === 'language' ||
                        e.protocol === 'openai-compatible',
                    )
                    .map((e) => (
                      <option value={e.id} key={e.id}>
                        {e.name}
                      </option>
                    ))}
                </select>
              </label>
              {kind === 'embedding' && (
                <label>
                  Pinned model version{' '}
                  <input
                    name="pin"
                    defaultValue={
                      rev?.target.kind === 'remote'
                        ? rev.target.pinnedModelVersion
                        : ''
                    }
                  />
                </label>
              )}
            </>
          ) : (
            <>
              <p>Runtime: node-llama-cpp</p>
              <label>
                Model filename{' '}
                <input
                  name="file"
                  required
                  defaultValue={
                    rev?.target.kind === 'local' ? rev.target.fileName : ''
                  }
                />
              </label>
              <label>
                Checksum{' '}
                <input
                  name="checksum"
                  required
                  defaultValue={
                    rev?.target.kind === 'local' ? rev.target.checksum : ''
                  }
                />
              </label>
            </>
          )}
          {kind === 'language' ? (
            <>
              <label>
                Output limit{' '}
                <input
                  name="max"
                  type="number"
                  min={1}
                  defaultValue={initialLanguage?.maxOutputTokens}
                />
              </label>
              <label>
                Effort{' '}
                <select
                  name="effort"
                  defaultValue={initialLanguage?.effort ?? ''}
                >
                  <option value="">Provider default</option>
                  {['low', 'medium', 'high', 'xhigh', 'max'].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  name="thinking"
                  defaultChecked={initialLanguage?.thinking === 'adaptive'}
                />{' '}
                Adaptive thinking
              </label>
            </>
          ) : (
            <>
              <label>
                Dimension{' '}
                <input
                  name="dimension"
                  required
                  type="number"
                  min={1}
                  defaultValue={initialEmbedding?.dimension}
                />
              </label>
              <label>
                Unit recipe{' '}
                <input
                  name="unit"
                  required
                  defaultValue={initialEmbedding?.unitRecipeId}
                />
              </label>
              <label>
                Topic recipe{' '}
                <input
                  name="topic"
                  required
                  defaultValue={initialEmbedding?.topicRecipeId}
                />
              </label>
            </>
          )}
          <button>Save profile</button>
          <p role="status">{error}</p>
        </fieldset>
      </form>
      {profile && (
        <button
          type="button"
          onClick={() => {
            setHistory((value) => !value);
            setBefore(undefined);
          }}
        >
          {history ? 'Hide revision history' : 'Show revision history'}
        </button>
      )}
      {history && (
        <>
          {historyQuery.isPending && <p role="status">Loading history…</p>}
          {historyQuery.isError && (
            <button onClick={() => void historyQuery.refetch()}>
              Retry history
            </button>
          )}
          <ol>
            {historyQuery.data?.items.map((revision) => (
              <li key={revision.id}>
                Revision {revision.revisionNumber}: {revision.name} ·{' '}
                {labelModel(revision.model)}
                <div>
                  {revision.target.kind === 'remote'
                    ? revision.target.baseAddress
                    : revision.target.fileName}
                </div>
                <div>
                  {Object.entries(revision.settings)
                    .map(([key, value]) => key + ': ' + value)
                    .join(' · ') || 'Provider defaults'}
                </div>
              </li>
            ))}
          </ol>
          {historyQuery.data?.nextBeforeRevision && (
            <button
              type="button"
              onClick={() => setBefore(historyQuery.data!.nextBeforeRevision!)}
            >
              Older revisions
            </button>
          )}
        </>
      )}
    </>
  );
}

export function EndpointEditor({
  endpoint,
  credentials,
  client,
  disabled,
  change,
}: EditProps & {
  endpoint?: Endpoint | undefined;
  credentials: Credential[];
}) {
  const [protocol, setProtocol] = useState<Endpoint['protocol']>(
    endpoint?.protocol ?? 'anthropic-messages',
  );
  const [address, setAddress] = useState(endpoint?.baseAddress ?? '');
  const [credential, setCredential] = useState(endpoint?.credentialId ?? '');
  const [acknowledged, setAcknowledged] = useState(
    endpoint?.allowInsecureLoopback ?? false,
  );
  const [test, setTest] = useState<RouteOutput<'testAiEndpoint'>>();
  const [testing, setTesting] = useState(false);
  const http = /^http:\/\//i.test(address.trim());
  function addressChanged(next: string) {
    const origin = (value: string) => {
      try {
        return new URL(value).origin;
      } catch {
        return '';
      }
    };
    if (origin(address) !== origin(next)) setCredential('');
    if (address !== next) setAcknowledged(false);
    setAddress(next);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = {
      name: String(new FormData(event.currentTarget).get('name')),
      protocol,
      baseAddress: address,
      credentialId: http ? null : credential || null,
      allowInsecureLoopback: http && acknowledged,
    };
    setTest(undefined);
    void change((embeddingConfirmation) =>
      endpoint
        ? client.updateAiEndpoint({
            params: { id: endpoint.id },
            body: {
              ...body,
              expectedVersion: endpoint.version,
              ...(embeddingConfirmation && { embeddingConfirmation }),
            },
          })
        : client.createAiEndpoint({ body }),
    );
  }
  return (
    <>
      <form onSubmit={submit} aria-label="Endpoint editor">
        <fieldset disabled={disabled || testing}>
          <legend>{endpoint ? 'Edit endpoint' : 'New endpoint'}</legend>
          <label>
            Name <input name="name" required defaultValue={endpoint?.name} />
          </label>
          <label>
            Protocol{' '}
            <select
              value={protocol}
              onChange={(event) =>
                setProtocol(event.target.value as Endpoint['protocol'])
              }
            >
              <option value="anthropic-messages">Anthropic Messages</option>
              <option value="openai-compatible">OpenAI-compatible</option>
            </select>
          </label>
          <label>
            Base address{' '}
            <input
              type="url"
              required
              value={address}
              onChange={(event) => addressChanged(event.target.value)}
            />
          </label>
          <label>
            Credential{' '}
            <select
              value={http ? '' : credential}
              disabled={http}
              onChange={(event) => setCredential(event.target.value)}
            >
              <option value="">No credential</option>
              {credentials.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {http && (
            <label>
              <input
                type="checkbox"
                required
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              Calls to this local server are not encrypted. Use literal
              127.0.0.1 or [::1] and no key.
            </label>
          )}
          <button>Save endpoint</button>
        </fieldset>
      </form>
      {endpoint && (
        <button
          type="button"
          disabled={disabled || testing}
          onClick={() => {
            setTesting(true);
            setTest(undefined);
            void change(async () => {
              try {
                setTest(
                  await client.testAiEndpoint({ params: { id: endpoint.id } }),
                );
              } finally {
                setTesting(false);
              }
            });
          }}
        >
          Test saved endpoint
        </button>
      )}
      {test && (
        <div role="status">
          <p>
            Connection: {test.connection.status} · Authentication:{' '}
            {test.connection.auth}
            {test.connection.reason
              ? ' — ' + reasonLabels[test.connection.reason]
              : ''}
          </p>
          <ul>
            {test.profiles.map((profile) => (
              <li key={profile.revisionId}>
                Revision {profile.revisionId}: {profile.status}
                {profile.reason
                  ? ' — ' + reasonLabels[profile.reason]
                  : ''}{' '}
                {profile.modelVerified ? '' : '(model not verified)'}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function CredentialEditor({
  credential,
  client,
  refresh,
}: {
  credential?: Credential;
  client: RestClient;
  refresh: () => Promise<void>;
}) {
  const secretInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  // Only the action identity and non-secret mutation fields survive a lost reply.
  const [replay, setReplay] = useState<{
    identity: string;
    name: string;
    version?: number;
    hasKey: boolean;
  }>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || (replay?.hasKey && !secretInput.current?.value))
      return;
    const name = replay?.name ?? nameInput.current!.value;
    const secret = secretInput.current!.value;
    secretInput.current!.value = '';
    const identity = replay?.identity ?? globalThis.crypto.randomUUID();
    const version = replay?.version ?? credential?.version;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (credential)
        await client.updateAiCredential({
          params: { id: credential.id },
          identity,
          body: { name, expectedVersion: version!, ...(secret && { secret }) },
        });
      else
        await client.createAiCredential({ identity, body: { name, secret } });
      setReplay(undefined);
      if (!credential && nameInput.current) nameInput.current.value = '';
      setMessage(
        'Credential saved. Select it on the endpoint and test the connection.',
      );
      await refresh();
    } catch (error) {
      if (
        error instanceof TransportError ||
        error instanceof InvalidReplyError ||
        (error instanceof ApiError &&
          [
            'idempotency_in_progress',
            'storage_unavailable',
            'starting',
          ].includes(error.code))
      ) {
        setReplay({
          identity,
          name,
          hasKey: !!secret,
          ...(version !== undefined && { version }),
        });
        setMessage(
          secret
            ? 'The reply was lost. Check the refreshed status. To replay the same save, re-enter the same key.'
            : 'The reply was lost. Check the refreshed status before replaying this save.',
        );
      } else {
        setReplay(undefined);
        setMessage(
          error instanceof ApiError && error.code === 'ai_edit_conflict'
            ? 'The credential changed. Review its updated status and try again.'
            : 'Could not save the credential. Check the name and key.',
        );
      }
      await refresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => void submit(event)}
      aria-label={credential ? 'Edit credential' : 'New credential'}
    >
      <fieldset disabled={busy}>
        <legend>{credential ? credential.name : 'Add a credential'}</legend>
        {credential && (
          <p>
            {credential.keyPresent
              ? 'Key saved'
              : credential.check.status === 'invalid'
                ? 'Keychain unavailable'
                : 'No key saved'}{' '}
            · {credential.check.status}
          </p>
        )}
        <label>
          Credential name{' '}
          <input
            ref={nameInput}
            name="name"
            required
            defaultValue={credential?.name}
            readOnly={!!replay}
          />
        </label>
        <label>
          {credential ? 'Replacement key' : 'Provider key'}
          <input
            ref={secretInput}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!credential || !!replay?.hasKey}
            disabled={!!replay && !replay.hasKey}
          />
        </label>
        <button>{replay ? 'Replay credential save' : 'Save credential'}</button>
        {replay && (
          <button
            type="button"
            onClick={() => {
              setReplay(undefined);
              setMessage('');
            }}
          >
            Start a new save
          </button>
        )}
        <p role="status">{busy ? 'Saving credential…' : message}</p>
      </fieldset>
    </form>
  );
}
