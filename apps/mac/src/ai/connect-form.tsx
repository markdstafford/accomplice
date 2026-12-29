import type { RouteInput } from '@accomplice/contract';
import { ApiError, type RestClient } from '@accomplice/sdk';
import {
  Button,
  CheckField,
  ChoiceField,
  RadioGroup,
  SecretField,
  SettingsActions,
  SettingsField,
  SettingsTextField,
} from '@accomplice/ui';
import { useRef, useState, type FormEvent } from 'react';
import type { Connection } from './labels.js';
import { changeConnection, failureText, isKeyRejected } from './use-ai.js';
import { unsafeText, versionText } from './providers.js';

type NewConnection = Extract<
  RouteInput<'createAiConnection', 'body'>,
  { kind: 'api' }
>;
type Protocol = NewConnection['protocol'];
const apis: Record<
  'Anthropic' | 'OpenAI' | 'OpenRouter',
  Pick<NewConnection, 'baseAddress' | 'protocol'>
> = {
  Anthropic: {
    baseAddress: 'https://api.anthropic.com',
    protocol: 'anthropic-messages',
  },
  OpenAI: {
    baseAddress: 'https://api.openai.com/v1',
    protocol: 'openai-compatible',
  },
  OpenRouter: {
    baseAddress: 'https://openrouter.ai/api/v1',
    protocol: 'openai-compatible',
  },
};
export const companies = [
  'Anthropic',
  'OpenAI',
  'OpenRouter',
  'Another address',
] as const;
export type Company = (typeof companies)[number];

/** Where a sign-in stands. The service keeps it, so reopening shows the same. */
export function signInResult(
  connection: Pick<Connection, 'kind' | 'requiredVersion' | 'signIn'>,
) {
  const { signIn } = connection;
  switch (signIn?.state) {
    case 'timed-out':
      return 'Sign-in timed out. Try signing in again.';
    case 'already-connected':
      return 'This account is already connected.';
    case 'failed':
      switch (signIn.reason) {
        case 'version-unsupported':
          return versionText(connection, 'try signing in again');
        case 'isolation-unverified':
          return unsafeText('try signing in again');
        case 'account-unverified':
          return 'Accomplice could not verify this account.';
        default:
          return 'Could not sign in. Try signing in again.';
      }
    default:
      return undefined;
  }
}
export function SignInWait() {
  return (
    <div role="status">
      <p>Waiting for you to sign in. Finish in your browser, then come back.</p>
      <p>You need a paid plan to connect a subscription.</p>
    </div>
  );
}

/** Pick a company, then a subscription or an API key. */
export function ConnectForm({
  company,
  candidate,
  client,
  busy,
  setBusy,
  refresh,
  stay,
  done,
  cancel,
}: {
  company: Company;
  /** A sign-in that has started but has no account yet. */
  candidate: Connection | undefined;
  client: RestClient;
  /** Kept by the page, which may have to wait for it. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  refresh: () => Promise<unknown>;
  /** Keep this form open once its sign-in is gone. */
  stay: () => void;
  done: (created?: Connection) => void;
  cancel: () => void;
}) {
  const [way, setWay] = useState(
    company === 'Anthropic' ? 'Subscription' : 'API key',
  );
  const [refused, setRefused] = useState<{ key?: string; form?: string }>();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [protocol, setProtocol] = useState<Protocol>('openai-compatible');
  const [acknowledged, setAcknowledged] = useState(false);
  const cancelled = useRef(false);
  const signIn = way === 'Subscription';
  const other = company === 'Another address';
  const who = other ? name.trim() : company;
  const http = other && /^http:\/\//i.test(address.trim());
  const waiting = candidate?.signIn?.state === 'waiting';
  const blocked = busy || waiting;

  async function startSignIn() {
    const connection =
      candidate ??
      (await client.createAiConnection({
        body: { kind: 'claude-subscription' },
      }));
    if (cancelled.current)
      return changeConnection(client, connection, { action: 'disconnect' });
    // The service holds it from here, whatever becomes of the sign-in.
    await changeConnection(client, connection, { action: 'start-sign-in' });
    await refresh();
    done();
  }
  async function connect(secret: string) {
    if (candidate) {
      stay();
      await changeConnection(client, candidate, { action: 'disconnect' });
    }
    const created = await client.createAiConnection({
      body: {
        kind: 'api',
        name: other ? who : company + ' API key',
        ...(other ? { baseAddress: address.trim(), protocol } : apis[company]),
        ...(http
          ? { allowInsecureLoopback: true, protocol: 'openai-compatible' }
          : { secret }),
      },
    });
    if (cancelled.current)
      await changeConnection(client, created, { action: 'disconnect' });
    await refresh();
    if (!cancelled.current) done(created);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || (http && !acknowledged)) return;
    const secret = new FormData(event.currentTarget).get('key');
    setBusy(true);
    setRefused(undefined);
    try {
      await (signIn ? startSignIn() : connect(String(secret ?? '')));
    } catch (error) {
      const text =
        other && error instanceof ApiError && error.status < 409
          ? 'Enter a full address that starts with https://.'
          : failureText(error, {
              who,
              ...(other && { where: 'the address' }),
            });
      setRefused({ [isKeyRejected(error) ? 'key' : 'form']: text });
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    cancelled.current = true;
    if (candidate) {
      setBusy(true);
      try {
        await changeConnection(client, candidate, { action: 'disconnect' });
      } catch (error) {
        cancelled.current = false;
        setRefused({ form: failureText(error) });
        await refresh();
        return;
      } finally {
        setBusy(false);
      }
      await refresh();
    }
    cancel();
  }
  const message =
    refused?.form ?? (signIn && candidate && signInResult(candidate));
  return (
    <form
      aria-label={'Connect ' + company}
      onInput={() => setRefused(undefined)}
      onSubmit={(event) => void submit(event)}
    >
      {company === 'Anthropic' && (
        <SettingsField label="Connect with">
          <RadioGroup
            label="Connect with"
            value={way}
            disabled={blocked}
            onValueChange={(next) => {
              setWay(next);
              setRefused(undefined);
            }}
            options={[
              { value: 'Subscription', label: 'Subscription' },
              { value: 'API key', label: 'API key' },
            ]}
          />
        </SettingsField>
      )}
      {signIn &&
        (waiting ? (
          <SignInWait />
        ) : (
          <p>
            Sign in to Claude in your browser. Checks use your plan's allowance.
          </p>
        ))}
      {other && (
        <>
          <SettingsTextField
            label="Name"
            value={name}
            required
            maxLength={128}
            disabled={blocked}
            onChange={(event) => setName(event.target.value)}
          />
          <SettingsTextField
            label="Address"
            value={address}
            required
            disabled={blocked}
            onChange={(event) => {
              setAddress(event.target.value);
              setAcknowledged(false);
            }}
          />
          <ChoiceField
            label="Works like"
            value={http ? 'openai-compatible' : protocol}
            disabled={blocked || http}
            onValueChange={(next) => next && setProtocol(next as Protocol)}
            options={[
              { value: 'openai-compatible', label: 'OpenAI-compatible' },
              { value: 'anthropic-messages', label: 'Anthropic Messages' },
            ]}
          />
        </>
      )}
      {http ? (
        <>
          <p>
            Calls to this local server are not encrypted. Use literal 127.0.0.1
            or [::1] and no key.
          </p>
          <CheckField
            label="Allow unencrypted loopback"
            checked={acknowledged}
            disabled={blocked}
            onCheckedChange={setAcknowledged}
          />
        </>
      ) : (
        !signIn && (
          <SecretField
            label="API key"
            name="key"
            required
            disabled={blocked}
            error={refused?.key}
          />
        )
      )}
      {message && <p role="status">{message}</p>}
      <SettingsActions>
        <Button
          type="submit"
          variant="primary"
          disabled={blocked || (http && !acknowledged)}
        >
          {signIn
            ? blocked
              ? 'Waiting…'
              : 'Sign in…'
            : blocked
              ? 'Checking…'
              : 'Connect'}
        </Button>
        <Button onClick={() => void leave()}>Cancel</Button>
      </SettingsActions>
    </form>
  );
}
