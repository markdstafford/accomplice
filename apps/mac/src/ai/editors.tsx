import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  createProfileBody,
  type RouteOutput,
  type AiSubscriptionState,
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
import { labelModel, reasonLabels } from './labels.js';

export type Profile = RouteOutput<'createAiProfile'>;
type Endpoint = RouteOutput<'createAiEndpoint'>;
type Credential = RouteOutput<'createAiCredential'>;
export type Change = (confirmation?: string) => Promise<unknown>;
export type EditProps = {
  client: RestClient;
  disabled: boolean;
  change: (run: Change) => Promise<void>;
  primary?: boolean;
};
export function ProfileEditor({
  profile,
  endpoints,
  binding,
  extended,
  disabled,
  primary,
  change,
  client,
  cache,
  sessionId,
}: EditProps & {
  profile?: Profile | undefined;
  endpoints: Endpoint[];
  binding?: AiSubscriptionState['binding'] | undefined;
  extended?: boolean;
  cache: QueryClient;
  sessionId: number;
}) {
  const rev = profile?.current;
  const [thinking, setThinking] = useState(
    () =>
      (rev &&
        'thinking' in rev.settings &&
        rev.settings.thinking === 'adaptive') ||
      false,
  );
  const [kind, setKind] = useState<'language' | 'embedding'>(
    profile?.kind ?? 'language',
  );
  const [target, setTarget] = useState<'local' | 'remote' | 'subscription'>(
    rev?.target.kind ?? 'remote',
  );
  const subscription = kind === 'language' && target === 'subscription';
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const [before, setBefore] = useState<number>();
  const historyQuery = useQuery(
    {
      queryKey: ['ai', sessionId, 'revisions', profile?.id, before],
      enabled: history && !!profile,
      retry: false,
      queryFn: ({ signal }) =>
        (extended
          ? client.listAiExtendedProfileRevisions
          : client.listAiProfileRevisions)({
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
      model: subscription ? binding?.model : value('model'),
      kind,
      target: subscription
        ? {
            kind: 'subscription',
            connectionId: 'claude-team',
            bindingRevision: binding?.revision,
          }
        : target === 'local' && kind === 'embedding'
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
              ...(value('effort') &&
                value('effort') !== 'default' && { effort: value('effort') }),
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
          <TextField
            label="Name"
            name="name"
            required
            defaultValue={rev?.name}
          />
          <ChoiceField
            label="Kind"
            value={kind}
            disabled={disabled || !!profile}
            options={[
              { value: 'language', label: 'Language' },
              { value: 'embedding', label: 'Embedding' },
            ]}
            onValueChange={(value) => {
              setKind(value as typeof kind);
              setTarget('remote');
            }}
          />
          {subscription ? (
            <p>
              Exact model: {binding?.model ?? rev?.model}. Select the checked
              seat in Claude Team settings.
            </p>
          ) : (
            <TextField
              label="Model"
              name="model"
              required
              placeholder="Choose a model"
              defaultValue={
                rev && labelModel(rev.model) !== 'Choose a model'
                  ? rev.model
                  : ''
              }
            />
          )}
          {(kind === 'embedding' || !!binding || target === 'subscription') && (
            <ChoiceField
              label="Target"
              value={target}
              disabled={disabled}
              options={[
                { value: 'remote', label: 'Endpoint' },
                ...(kind === 'embedding'
                  ? [{ value: 'local', label: 'Local runtime' }]
                  : [{ value: 'subscription', label: 'Claude Team' }]),
              ]}
              onValueChange={(value) => setTarget(value as typeof target)}
            />
          )}
          {subscription ? null : kind === 'language' || target === 'remote' ? (
            <>
              <ChoiceField
                label="Endpoint"
                name="endpoint"
                placeholder="Select endpoint"
                required
                disabled={disabled}
                defaultValue={
                  rev?.target.kind === 'remote' ? rev.target.endpointId : ''
                }
                options={endpoints
                  .filter(
                    (e) =>
                      kind === 'language' || e.protocol === 'openai-compatible',
                  )
                  .map((e) => ({ value: e.id, label: e.name }))}
              />
              {kind === 'embedding' && (
                <TextField
                  label="Pinned model version"
                  name="pin"
                  defaultValue={
                    rev?.target.kind === 'remote'
                      ? rev.target.pinnedModelVersion
                      : ''
                  }
                />
              )}
            </>
          ) : (
            <>
              <p>Runtime: node-llama-cpp</p>
              <TextField
                label="Model filename"
                name="file"
                required
                defaultValue={
                  rev?.target.kind === 'local' ? rev.target.fileName : ''
                }
              />
              <TextField
                label="Checksum"
                name="checksum"
                required
                defaultValue={
                  rev?.target.kind === 'local' ? rev.target.checksum : ''
                }
              />
            </>
          )}
          {kind === 'language' ? (
            <>
              <TextField
                label="Output limit"
                name="max"
                type="number"
                min={1}
                defaultValue={initialLanguage?.maxOutputTokens}
              />
              <ChoiceField
                label="Effort"
                name="effort"
                disabled={disabled}
                defaultValue={initialLanguage?.effort ?? 'default'}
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
                name="thinking"
                checked={thinking}
                onCheckedChange={setThinking}
                disabled={disabled}
              />
            </>
          ) : (
            <>
              <TextField
                label="Dimension"
                name="dimension"
                required
                type="number"
                min={1}
                defaultValue={initialEmbedding?.dimension}
              />
              <TextField
                label="Unit recipe"
                name="unit"
                required
                defaultValue={initialEmbedding?.unitRecipeId}
              />
              <TextField
                label="Topic recipe"
                name="topic"
                required
                defaultValue={initialEmbedding?.topicRecipeId}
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
                {labelModel(revision.model)}
                <div>
                  {revision.target.kind === 'remote'
                    ? revision.target.baseAddress
                    : revision.target.kind === 'local'
                      ? revision.target.fileName
                      : 'Claude Team'}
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
