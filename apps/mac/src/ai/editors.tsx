import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  createProfileBody,
  type AiModel,
  type RouteOutput,
} from '@accomplice/contract';
import {
  ApiError,
  TransportError,
  InvalidReplyError,
  type RestClient,
} from '@accomplice/sdk';
import { useRef, useState, type FormEvent } from 'react';
import {
  Button,
  CheckField,
  ChoiceField,
  SecretField,
  TextField,
} from '@accomplice/ui';
import {
  connectionOf,
  providerName,
  reasonLabels,
  type Connection,
  type Credential,
  type Endpoint,
  type Profile,
} from './labels.js';

export type Change = () => Promise<unknown>;
export type EditProps = {
  client: RestClient;
  disabled: boolean;
  change: (run: Change) => Promise<void>;
  primary?: boolean;
};

/**
 * The version a form was opened on. Settings are read again every second, so
 * without this an edit made from old values would replace newer ones. After
 * a refused or finished save the next one is made from what is shown now.
 */
function useBase<T>(current: T) {
  const [base, setBase] = useState<T | undefined>(current);
  return [base ?? current, () => setBase(undefined)] as const;
}

/** Every model of one provider, read a page at a time. */
async function readModels(
  client: RestClient,
  connection: string,
  signal?: AbortSignal,
) {
  const items: AiModel[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await client.listAiModels({
      query: { connection, limit: '100', ...(after && { after }) },
      ...(signal && { signal }),
    });
    items.push(...page.items);
    if (page.next === null)
      return { items, read: page.lists[0]?.checkedAtMs != null };
    after = page.next;
  }
}

function ModelField({
  connection,
  value,
  onValueChange,
  models,
  retry,
  disabled,
}: {
  connection: Connection | undefined;
  value: string;
  onValueChange: (model: string) => void;
  models: {
    data: Awaited<ReturnType<typeof readModels>> | undefined;
    isError: boolean;
  };
  retry: () => void;
  disabled: boolean;
}) {
  if (connection && !connection.capabilities.listsModels)
    return (
      <TextField
        label="Model"
        placeholder="Enter model name"
        required
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
    );
  const { data, isError } = models;
  const ids = (data?.items ?? [])
    .filter(({ type }) => type === 'language')
    .map(({ id }) => id);
  // A saved model stays visible when the provider no longer lists it.
  if (value && !ids.includes(value)) ids.unshift(value);
  const loading = !!connection && !data && !isError;
  const missing = !!connection && (isError || data?.read === false);
  return (
    <>
      <ChoiceField
        label="Model"
        placeholder={loading ? 'Loading models…' : 'Choose a model'}
        value={value}
        disabled={disabled || !ids.length}
        options={ids.map((id) => ({ value: id, label: id }))}
        onValueChange={(id) => id && onValueChange(id)}
      />
      {missing && (
        <>
          <p role="status">Models are unavailable</p>
          <Button disabled={disabled} onClick={retry}>
            Retry
          </Button>
        </>
      )}
    </>
  );
}

export function ProfileEditor({
  profile,
  connections,
  disabled,
  primary,
  change,
  client,
  cache,
  sessionId,
}: EditProps & {
  profile?: Profile | undefined;
  connections: Connection[];
  cache: QueryClient;
  sessionId: number;
}) {
  const rev = profile?.current;
  const saved = rev && !('dimension' in rev.settings) ? rev.settings : {};
  const [base, rebase] = useBase(rev?.id);
  const [name, setName] = useState(rev?.name ?? '');
  const [provider, setProvider] = useState(
    rev && 'connectionId' in rev.target ? rev.target.connectionId : '',
  );
  const [model, setModel] = useState(rev?.model ?? '');
  const [limit, setLimit] = useState(String(saved.maxOutputTokens ?? ''));
  const [effort, setEffort] = useState<string>(saved.effort ?? 'default');
  const [thinking, setThinking] = useState(saved.thinking === 'adaptive');
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const [before, setBefore] = useState<number>();
  const connection = connections.find(({ id }) => id === provider);
  const subscription = connection?.endpointId === null;
  const models = useQuery(
    {
      queryKey: ['ai', sessionId, 'models', provider],
      enabled: !disabled && !!connection,
      retry: false,
      refetchInterval: 5000,
      queryFn: ({ signal }) => readModels(client, provider, signal),
    },
    cache,
  );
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
    const parsed = createProfileBody.safeParse({
      name,
      model,
      kind: 'language',
      target: { kind: 'remote', connectionId: provider },
      settings: subscription
        ? {}
        : {
            ...(limit && { maxOutputTokens: Number(limit) }),
            ...(effort !== 'default' && { effort }),
            ...(thinking && { thinking: 'adaptive' }),
          },
    });
    if (!parsed.success || !connection) {
      setError('Check the model, target, and settings.');
      return;
    }
    setError('');
    const body = parsed.data;
    void change(async () => {
      if (!connection.capabilities.listsModels) {
        const { items } = await readModels(client, connection.id);
        const typed = items.map(({ id }) => id);
        if (!typed.includes(body.model))
          await client.changeAiConnection({
            params: { id: connection.id },
            body: {
              action: 'edit-typed-models',
              expectedVersion: connection.version,
              models: [...typed, body.model],
            },
          });
      }
      return profile
        ? client.updateAiProfile({
            params: { id: profile.id },
            body: { ...body, expectedRevisionId: base! },
          })
        : client.createAiProfile({ body });
    }).then(rebase);
  }
  return (
    <>
      <form onSubmit={submit} aria-label="Profile editor">
        <fieldset disabled={disabled}>
          <legend>{profile ? 'Edit profile' : 'New profile'}</legend>
          <TextField
            label="Name"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <ChoiceField
            label="Provider"
            placeholder="Select provider"
            value={provider}
            disabled={disabled}
            options={connections
              .filter(({ state }) => state === 'active')
              .map((item) => ({ value: item.id, label: providerName(item)! }))}
            onValueChange={(id) => {
              if (!id || id === provider) return;
              setProvider(id);
              setModel('');
            }}
          />
          <ModelField
            key={provider}
            connection={connection}
            value={model}
            onValueChange={setModel}
            models={models}
            disabled={disabled}
            retry={() =>
              void change(() =>
                client.changeAiConnection({
                  params: { id: provider },
                  body: {
                    action: 'recheck',
                    expectedVersion: connection!.version,
                  },
                }),
              )
            }
          />
          {subscription ? (
            <p>
              This subscription model's limits are not verified. Long checks may
              wait for a model that accepts more input.
            </p>
          ) : (
            <>
              <TextField
                label="Output limit"
                type="number"
                min={1}
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
              <ChoiceField
                label="Effort"
                disabled={disabled}
                value={effort}
                onValueChange={(value) => value && setEffort(value)}
                options={[
                  { value: 'default', label: 'Provider default' },
                  ...['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
                    value,
                    label: value,
                  })),
                ]}
              />
              <CheckField
                label="Adaptive thinking"
                checked={thinking}
                onCheckedChange={setThinking}
                disabled={disabled}
              />
            </>
          )}
          <Button type="submit" variant={primary ? 'primary' : 'secondary'}>
            Save profile
          </Button>
          <p role="status">{error}</p>
        </fieldset>
      </form>
      {profile && (
        <Button
          type="button"
          onClick={() => {
            setHistory((value) => !value);
            setBefore(undefined);
          }}
        >
          {history ? 'Hide revision history' : 'Show revision history'}
        </Button>
      )}
      {history && (
        <>
          {historyQuery.isPending && <p role="status">Loading history…</p>}
          {historyQuery.isError && (
            <Button onClick={() => void historyQuery.refetch()}>
              Retry history
            </Button>
          )}
          <ol>
            {historyQuery.data?.items.map((revision) => (
              <li key={revision.id}>
                Revision {revision.revisionNumber}: {revision.name} ·{' '}
                {revision.model}
                <div>{providerName(connectionOf(revision, connections))}</div>
                <div>
                  {Object.entries(revision.settings)
                    .map(([key, value]) => key + ': ' + value)
                    .join(' · ') || 'Provider defaults'}
                </div>
              </li>
            ))}
          </ol>
          {historyQuery.data?.nextBeforeRevision && (
            <Button
              type="button"
              onClick={() => setBefore(historyQuery.data!.nextBeforeRevision!)}
            >
              Older revisions
            </Button>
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
  primary,
  change,
}: EditProps & {
  endpoint?: Endpoint | undefined;
  credentials: Credential[];
}) {
  const [base, rebase] = useBase(endpoint?.version);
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
    if (http && !acknowledged) return;
    const body = {
      name: String(new FormData(event.currentTarget).get('name')),
      protocol,
      baseAddress: address,
      credentialId: http ? null : credential || null,
      allowInsecureLoopback: http && acknowledged,
    };
    setTest(undefined);
    void change(() =>
      endpoint
        ? client.updateAiEndpoint({
            params: { id: endpoint.id },
            body: {
              ...body,
              expectedVersion: base!,
            },
          })
        : client.createAiEndpoint({ body }),
    ).then(rebase);
  }
  return (
    <>
      <form onSubmit={submit} aria-label="Endpoint editor">
        <fieldset disabled={disabled || testing}>
          <legend>{endpoint ? 'Edit endpoint' : 'New endpoint'}</legend>
          <TextField
            label="Name"
            name="name"
            required
            defaultValue={endpoint?.name}
          />
          <ChoiceField
            label="Protocol"
            value={protocol}
            disabled={disabled || testing}
            onValueChange={(value) =>
              setProtocol(value as Endpoint['protocol'])
            }
            options={[
              { value: 'anthropic-messages', label: 'Anthropic Messages' },
              { value: 'openai-compatible', label: 'OpenAI-compatible' },
            ]}
          />
          <TextField
            label="Base address"
            type="url"
            required
            value={address}
            onChange={(event) => addressChanged(event.target.value)}
          />
          <ChoiceField
            label="Credential"
            value={http || !credential ? 'none' : credential}
            disabled={disabled || testing || http}
            onValueChange={(value) =>
              setCredential(value === 'none' ? '' : value)
            }
            options={[
              { value: 'none', label: 'No credential' },
              ...credentials.map((item) => ({
                value: item.id,
                label: item.name,
              })),
            ]}
          />
          {http && (
            <>
              <p>
                Calls to this local server are not encrypted. Use literal
                127.0.0.1 or [::1] and no key.
              </p>
              <CheckField
                label="Allow unencrypted loopback"
                required
                checked={acknowledged}
                onCheckedChange={setAcknowledged}
                disabled={disabled || testing}
              />
            </>
          )}
          <Button
            type="submit"
            variant={primary && !endpoint ? 'primary' : 'secondary'}
          >
            Save endpoint
          </Button>
        </fieldset>
      </form>
      {endpoint && (
        <Button
          type="button"
          variant={primary ? 'primary' : 'secondary'}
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
          Check configuration
        </Button>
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
  primary,
  reportBusy,
  reportFailure,
}: {
  credential?: Credential;
  client: RestClient;
  refresh: () => Promise<void>;
  primary?: boolean;
  reportBusy?: ((busy: boolean) => void) | undefined;
  reportFailure?: ((failed: boolean) => void) | undefined;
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
    reportBusy?.(true);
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
      reportFailure?.(false);
      if (!credential && nameInput.current) nameInput.current.value = '';
      setMessage(
        'Credential saved. Select it on the endpoint and test the connection.',
      );
      await refresh();
    } catch (error) {
      reportFailure?.(true);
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
      reportBusy?.(false);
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
        <TextField
          label="Credential name"
          ref={nameInput}
          name="name"
          required
          defaultValue={credential?.name}
          readOnly={!!replay}
        />
        <SecretField
          label={credential ? 'Replacement key' : 'Provider key'}
          ref={secretInput}
          required={!credential || !!replay?.hasKey}
          disabled={busy || (!!replay && !replay.hasKey)}
        />
        <Button type="submit" variant={primary ? 'primary' : 'secondary'}>
          {replay ? 'Replay credential save' : 'Save credential'}
        </Button>
        {replay && (
          <Button
            type="button"
            onClick={() => {
              setReplay(undefined);
              setMessage('');
            }}
          >
            Start a new save
          </Button>
        )}
        <p role="status">{busy ? 'Saving credential…' : message}</p>
      </fieldset>
    </form>
  );
}
