import type { RouteOutput } from '@accomplice/contract';
import { Button } from '@accomplice/ui';
import { CatchingUpNotice } from './incomplete-checks.js';
import {
  providerName,
  reasonLabels,
  stateLabels,
  subscriptionKind,
  type Connection,
  type Endpoint,
  type Profile,
} from './labels.js';

type Runtime = NonNullable<Endpoint['runtime']>;
const pauseCopy: Record<Runtime['failureClass'], string> = {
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

export function RuntimeNotice({ runtime }: { runtime: Runtime }) {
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

const couldNotConnect = "Accomplice couldn't connect to this account.";
export const checkOrSignIn = 'Check this connection or sign in again.';
const triesAgain =
  'Accomplice will try again when the AI provider is available.';
/** Why a signed-in account cannot be used, and what happens next. */
export const accountReasons: Record<
  NonNullable<Connection['reason']>,
  string[]
> = {
  'sign-in-required': [couldNotConnect, checkOrSignIn],
  'account-changed': [
    'Accomplice could not verify this account.',
    checkOrSignIn,
  ],
  'account-unverified': [
    'Accomplice could not verify this account.',
    checkOrSignIn,
  ],
  'version-unsupported': ['This program version is not supported.'],
  'isolation-unverified': [
    'This connection cannot safely send this check.',
    checkOrSignIn,
  ],
  'key-rejected': [pauseCopy.unauthorized],
  'review-required': [
    'A request may have been sent. Accomplice is keeping this check for review.',
    'Review the account and billing settings before continuing. Signing in again does not clear this hold.',
  ],
  'allowance-reached': [
    'Your AI account reached its usage or spending limit.',
    triesAgain,
  ],
  'not-responding': [couldNotConnect, triesAgain],
  'storage-unavailable': [pauseCopy.storage],
  'key-missing': ['Add an API key for this provider.'],
  'rate-limited': [pauseCopy['rate-limited']],
  'server-error': [pauseCopy['server-error']],
  'provider-rejected': [pauseCopy['provider-rejected']],
  'connection-unchecked': ['Check the connection before using this model.'],
};
export function AccountStatus({ connection }: { connection: Connection }) {
  if (connection.state === 'setup') return null;
  return (
    <div role="status">
      {connection.reason ? (
        accountReasons[connection.reason].map((line) => (
          <p key={line}>{line}</p>
        ))
      ) : (
        <p>{subscriptionKind} · Connected</p>
      )}
    </div>
  );
}

const endpointReasons = new Set<Profile['check']['reason']>([
  'missing-credential',
  'credential-unavailable',
  'unchecked',
  'unreachable',
  'unauthorized',
]);
export type Fix =
  | { section: 'Subscriptions' }
  | { section: 'Profiles' | 'Endpoints and credentials'; id: string };

/** Whether the model an owner chose works, and the page that can fix it. */
export function ModelStatus({
  profile,
  connection,
  endpoint,
  catchingUp,
  fix,
}: {
  profile: Profile;
  connection: Connection | undefined;
  endpoint: Endpoint | undefined;
  catchingUp: boolean;
  fix: (target: Fix) => void;
}) {
  const { status, reason } = profile.check;
  const account = connection?.endpointId === null;
  const target: Fix | undefined =
    account && connection.reason
      ? { section: 'Subscriptions' }
      : endpoint && (endpoint.runtime || endpointReasons.has(reason))
        ? { section: 'Endpoints and credentials', id: endpoint.id }
        : reason
          ? { section: 'Profiles', id: profile.id }
          : undefined;
  return (
    <>
      {account && connection.reason ? (
        <AccountStatus connection={connection} />
      ) : endpoint?.runtime ? (
        <RuntimeNotice runtime={endpoint.runtime} />
      ) : (
        <p>
          {stateLabels[status]}
          {reason ? ': ' + reasonLabels[reason] : ''}
        </p>
      )}
      {catchingUp && <CatchingUpNotice />}
      {target && (
        <p>
          <Button onClick={() => fix(target)}>
            {target.section === 'Subscriptions'
              ? 'Review connection'
              : target.section === 'Profiles'
                ? 'Edit profile'
                : 'Edit endpoint'}
          </Button>
        </p>
      )}
    </>
  );
}

export function OutputWarning({
  name,
  warning,
}: {
  name: string;
  warning: NonNullable<
    RouteOutput<'getAiConfiguration'>['checks'][number]['outputWarning']
  >;
}) {
  const format = new Intl.NumberFormat('en-US');
  return (
    <p>
      {name}: Output limit {format.format(warning.limit)} is below the{' '}
      {format.format(warning.needed)} this task needs. Answers may be cut off.
      {warning.reasoningCounts && ' Reasoning counts against the limit.'}
      {warning.truncatedCalls > 0 &&
        ' Truncated calls since these settings were saved: ' +
          format.format(warning.truncatedCalls) +
          '.'}
    </p>
  );
}

/** Two accounts can hold the same model, so a choice always names both. */
export const profileLabel = (
  profile: Profile,
  connection: Connection | undefined,
) => profile.current.name + ' · ' + (providerName(connection) ?? '');
