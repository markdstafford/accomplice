import { aiCheckSteps, type AiModel } from '@accomplice/contract';
import type { Connection, Endpoint, Profile, Step } from './labels.js';

/** The names of one connected provider, told apart from the others. */
export type ProviderName = {
  /** Its entry in the list: “Anthropic subscription”. */
  name: string;
  /** What tells it apart when another provider has the same name. */
  login: string | undefined;
  /** Wherever it is named among others. */
  title: string;
  /** The start of a sentence about it: “Claude isn't answering.” */
  short: string;
};
export type ProviderNames = ReadonlyMap<string, ProviderName>;

const keySuffix = ' API key';
export const isSubscription = ({ endpointId }: Connection) =>
  endpointId === null;
const baseName = (connection: Connection) =>
  isSubscription(connection) ? 'Anthropic subscription' : connection.label;
const shortName = (connection: Connection) =>
  isSubscription(connection)
    ? 'Claude'
    : connection.label.endsWith(keySuffix)
      ? connection.label.slice(0, -keySuffix.length)
      : connection.label;
export const keyLabel = ({ keyEnding }: Connection) =>
  keyEnding && 'Key ending ' + keyEnding;
/** An account reads “sam@example.com · Example Co”. */
const loginOf = (account: string | null) => account?.split(' · ')[0];

export function providerNames(
  connections: readonly Connection[],
): ProviderNames {
  return new Map(
    connections.map((connection) => {
      const name = baseName(connection);
      const short = shortName(connection);
      const same = connections.filter((other) => baseName(other) === name);
      const only = (read: (item: Connection) => string | null | undefined) => {
        const value = read(connection);
        return value && same.filter((item) => read(item) === value).length === 1
          ? value
          : undefined;
      };
      const login =
        same.length === 1
          ? undefined
          : (only(({ account }) => loginOf(account)) ??
            only(({ account }) => account) ??
            only(keyLabel));
      const numbered = (value: string) =>
        same.length === 1 || login
          ? value
          : value + ' ' + (same.indexOf(connection) + 1);
      return [
        connection.id,
        {
          name: numbered(name),
          short: numbered(short),
          login,
          title: numbered(name) + (login ? ' · ' + login : ''),
        },
      ];
    }),
  );
}

/** Only an exact, undated Claude name reads better written out. */
export function modelName(id: string) {
  const [, family, major, minor] =
    /^claude-(haiku|sonnet|opus|fable)-(\d)(?:-(\d))?$/.exec(id) ?? [];
  return family
    ? family[0]!.toUpperCase() +
        family.slice(1) +
        ' ' +
        major +
        (minor ? '.' + minor : '')
    : id;
}
/** The login comes first, so a narrow box cuts the part that is the same. */
export const modelLabel = (model: string, provider: ProviderName | undefined) =>
  [modelName(model), provider?.login, provider?.name]
    .filter(Boolean)
    .join(' · ');

/** What an owner can give its own model. Settings writes a whole area. */
export const areas = [
  { name: 'Grouping', checks: ['grouping'] },
  {
    name: 'Requests and attention',
    checks: ['new-requests', 'answered-requests', 'attention'],
  },
  {
    name: 'Summaries and outcomes',
    checks: ['details', 'outcome'],
  },
  { name: 'Topics', checks: ['topics'] },
].map(({ name, checks }) => ({
  name,
  steps: aiCheckSteps.filter(({ check }) => checks.includes(check)),
}));
export type Area = (typeof areas)[number];
export const stepsOf = ({ steps }: Area, checks: readonly Step[]) =>
  checks.filter(({ check, step }) =>
    steps.some((item) => item.check === check && item.step === step),
  );
const list = new Intl.ListFormat('en-US');

export const profileConnection = (profile: Profile | undefined) => {
  const target = profile?.current.target;
  return target && 'connectionId' in target ? target.connectionId : undefined;
};
/** A sign-in that has started but has no account yet. */
export const isCandidate = (connection: Connection) =>
  connection.state === 'setup' && isSubscription(connection);
export const activeConnections = (connections: readonly Connection[]) =>
  connections.filter(({ state }) => state === 'active');

export type Repair =
  'sign-in' | 'replace-key' | 'check' | 'review' | 'retry' | undefined;
/** Why a provider stopped, as its entry, its warning and its button say it. */
export type Stop = {
  status: string;
  text: string;
  /** All that the banner outside Settings says about it. */
  headline: string;
  repair: Repair;
};

function wait(until: number | null, now: number) {
  if (until === null || until <= now) return 'Accomplice will try again soon.';
  const minutes = Math.ceil((until - now) / 60_000);
  const [count, unit] =
    minutes < 60
      ? [minutes, 'minute']
      : minutes < 48 * 60
        ? [Math.round(minutes / 60), 'hour']
        : [Math.round(minutes / (24 * 60)), 'day'];
  return `Accomplice will try again in ${count} ${unit}${count === 1 ? '' : 's'}.`;
}

/** What the owner does about a version that Accomplice can't use. */
export const versionText = (
  { kind, requiredVersion }: Pick<Connection, 'kind' | 'requiredVersion'>,
  next: string,
) =>
  kind !== 'claude-subscription'
    ? 'This program version is not supported.'
    : `Accomplice needs Claude Code ${requiredVersion ?? '2.1.328'} or later. Install or update it, then ${next}.`;

/** Something in Claude Code is extra, or can't be checked. */
export const unsafeText = (next: string) =>
  `Accomplice can't confirm that Claude Code is safe to use. This can happen after Claude Code updates. Update Accomplice, then ${next}.`;

export const heldRequest =
  'A request may have been sent. Accomplice is keeping this check for review.';

export function providerStop(
  connection: Connection,
  names: ProviderNames,
  now: number,
): Stop | undefined {
  const { reason, state, review, health, nextCheckAtMs } = connection;
  // An address saved without its key never became active.
  if (state === 'setup')
    return isSubscription(connection)
      ? undefined
      : {
          status: 'Key missing',
          text: 'Add an API key for this provider.',
          headline: 'Add an API key for this provider.',
          repair: 'replace-key',
        };
  if (!reason) return undefined;
  const { short, login } = names.get(connection.id)!;
  const who = login ? short + ' · ' + login : short;
  const attention = (status: string, why: string, repair: Repair): Stop => ({
    status,
    text: `${who} needs attention. ${why}`,
    headline: `${who} needs attention.`,
    repair,
  });
  const says = (status: string, text: string, repair: Repair): Stop => ({
    status,
    text,
    headline: text,
    repair,
  });
  /** Nothing is tried again while no enabled check uses this provider. */
  const trying = (why: string, next: string) =>
    health?.usedByEnabledCheck ? why + ' ' + next : why;
  switch (reason) {
    case 'sign-in-required':
      return says(
        'Signed out',
        `${short} signed ${login ? 'out ' + login : 'you out'}.`,
        'sign-in',
      );
    case 'account-changed':
      return says(
        'Needs you to sign in again',
        `${who} needs you to sign in again.`,
        'sign-in',
      );
    case 'account-unverified':
      return attention(
        'Account not verified',
        'Accomplice could not verify this account.',
        'check',
      );
    case 'version-unsupported':
      return attention(
        connection.kind === 'claude-subscription'
          ? 'Claude Code needed'
          : 'Version not supported',
        versionText(connection, 'choose Check connection'),
        'check',
      );
    case 'isolation-unverified':
      return attention(
        "Can't send safely",
        connection.kind === 'claude-subscription'
          ? unsafeText('choose Check connection')
          : 'This connection cannot safely send this check.',
        'check',
      );
    case 'connection-unchecked':
      return attention(
        'Not checked',
        'Check the connection before using this model.',
        'check',
      );
    case 'key-rejected':
      return attention(
        'Key rejected',
        'The provider rejected the API key or its permissions.',
        'replace-key',
      );
    case 'key-missing':
      return attention(
        'Key missing',
        'Add an API key for this provider.',
        'replace-key',
      );
    case 'review-required':
      return attention(
        'Needs review',
        heldRequest,
        review?.ready ? 'review' : 'check',
      );
    case 'allowance-reached':
      return says(
        'Usage limit reached',
        trying(
          `${who} reached its usage or spending limit.`,
          wait(nextCheckAtMs, now),
        ),
        'retry',
      );
    case 'rate-limited':
      return says(
        'Limiting requests',
        trying(`${who} is limiting requests.`, wait(nextCheckAtMs, now)),
        // The provider asked for fewer requests, so none is sent early.
        undefined,
      );
    case 'not-responding':
      return says(
        'Not answering',
        trying(`${who} isn't answering.`, 'Accomplice will keep trying.'),
        'retry',
      );
    case 'server-error':
      return says(
        'Reported an error',
        trying(`${who} reported an error.`, 'Accomplice will keep trying.'),
        'retry',
      );
    case 'provider-rejected':
      return says(
        'Rejected requests',
        trying(
          `${who} rejected requests.`,
          'Accomplice will check again automatically.',
        ),
        'retry',
      );
    case 'storage-unavailable':
      return says(
        "Can't save answers",
        `Accomplice can't save answers from ${who} right now. Checks will resume when it can.`,
        undefined,
      );
  }
}

const number = new Intl.NumberFormat('en-US');
export const waitingChecks = (count: number | undefined) =>
  !count
    ? ''
    : count === 1
      ? ' 1 check is waiting.'
      : ` ${number.format(count)} checks are waiting.`;
export const waitingConversations = (count: number | undefined) =>
  !count
    ? ''
    : count === 1
      ? ' 1 conversation is waiting to be checked.'
      : ` ${number.format(count)} conversations are waiting to be checked.`;

/** The saved choices, whether AI is on or off. */
export type Choices = {
  enabled: boolean;
  main: Profile | undefined;
  profiles: readonly Profile[];
  checks: readonly Step[];
};

/** What disconnecting a provider does to the checks that use it. */
export function disconnectEffect(
  id: string,
  { enabled, main, profiles, checks }: Choices,
  names: ProviderNames,
) {
  const own = new Set(
    profiles
      .filter((profile) => profileConnection(profile) === id)
      .map((profile) => profile.id),
  );
  const lost = areas
    .filter((area) =>
      stepsOf(area, checks).some(
        ({ followsMain, profileId }) =>
          !followsMain && profileId !== null && own.has(profileId),
      ),
    )
    .map(({ name }) => name);
  const affected = list.format(lost);
  if (main && own.has(main.id))
    return [
      enabled
        ? 'AI turns off. To resume checks, choose another model to use for everything, then turn on AI.'
        : 'AI stays off. Choose another model to use for everything before turning on AI.',
      ...(lost.length
        ? [`${affected} will use the next model you choose for everything.`]
        : []),
    ].join(' ');
  if (!lost.length) return 'No checks use it.';
  return main
    ? `${affected} will use ${modelLabel(main.current.model, names.get(profileConnection(main) ?? ''))} instead.`
    : `${affected} will use the next model you choose for everything.`;
}

export type Endpoints = readonly Endpoint[];
/** “Subscription · account” or “Pay as you go · Key ending 4f2a”. */
export function billingLine(
  connection: Connection,
  endpoints: readonly Pick<Endpoint, 'id' | 'credentialId'>[],
) {
  const keyless =
    endpoints.find(({ id }) => id === connection.endpointId)?.credentialId ===
    null;
  return (
    isSubscription(connection)
      ? ['Subscription', connection.account]
      : ['Pay as you go', keyless ? 'No API key' : keyLabel(connection)]
  )
    .filter(Boolean)
    .join(' · ');
}

export type Catalog = {
  models: readonly AiModel[];
  /** Providers whose list has been read for their current key or account. */
  read: ReadonlySet<string>;
};
