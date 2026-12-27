import {
  aiCheckSteps,
  type AiConfiguration,
  type RouteInput,
  type RouteOutput,
} from '@accomplice/contract';

type Connection = RouteOutput<'listAiConnections'>['items'][number];
type Endpoint = RouteOutput<'listAiEndpoints'>['items'][number];
type Credential = RouteOutput<'createAiCredential'>;
type Profile = RouteOutput<'createAiProfile'>;
type SignIn = NonNullable<Connection['signIn']>;
type Step = (typeof aiCheckSteps)[number];

/** What AI Settings can be opened on. `?ai=` picks one in the browser page. */
export const aiScenarios = [
  'connected',
  'empty',
  'waiting',
  'timed-out',
  'failed',
  'already-connected',
  'confirm',
  'signed-out',
  'review',
  'unchecked',
  'stopped',
  'off',
] as const;
export type AiScenario = (typeof aiScenarios)[number];
export const accounts = {
  first: 'morgan@example.test · Example Team',
  second: 'morgan@personal.example.test · Personal',
  other: 'priya@example.test · Example Team',
};
const claude = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'];
const keyOf = ({ check, step }: Step | { check: string; step: string }) =>
  check + ':' + step;

/**
 * A made-up AI service that remembers what the owner does. It answers the
 * real client, so a reply the contract does not allow is a failure.
 */
export function createAiFixture(
  scenario: AiScenario = 'connected',
  waitForSave: (key: string) => Promise<boolean> = async () => true,
) {
  let made = 0;
  const id = (kind: string) => kind + '-' + ++made;
  const connections: Connection[] = [];
  const endpoints: Endpoint[] = [];
  const credentials: Credential[] = [];
  const profiles: Profile[] = [];
  const models = new Map<string, string[]>();
  const choices = new Map<string, string | null>();
  const settings = { version: 1, enabled: false, main: null as string | null };

  function connect(
    value: Pick<Connection, 'kind' | 'label'> & Partial<Connection>,
  ) {
    const connection: Connection = {
      id: id('connection'),
      endpointId: null,
      state: 'setup',
      billing: 'subscription',
      version: 1,
      capabilities: { listsModels: true },
      account: null,
      reason: null,
      nextCheckAtMs: null,
      health: null,
      review: null,
      signIn: null,
      ...value,
    };
    connections.push(connection);
    return connection;
  }
  function signedIn(connection: Connection, account: string) {
    Object.assign(connection, {
      state: 'active',
      account,
      reason: null,
      signIn: null,
    });
    models.set(connection.id, claude);
    return connection;
  }
  const subscription = (account?: string) => {
    const connection = connect({
      kind: 'claude-subscription',
      label: 'Claude',
    });
    return account ? signedIn(connection, account) : connection;
  };
  function addEndpoint(
    body: RouteInput<'createAiEndpoint', 'body'>,
    endpointId = id('endpoint'),
  ) {
    const endpoint: Endpoint = {
      ...body,
      allowInsecureLoopback: body.allowInsecureLoopback ?? false,
      id: endpointId,
      version: 1,
      check: { status: 'valid', reason: null, checkedAt: 1 },
      runtime: null,
    };
    endpoints.push(endpoint);
    const connection = connect({
      kind: 'api',
      label: body.name,
      endpointId,
      billing: 'pay-as-you-go',
    });
    check(endpoint);
    return connection;
  }
  function check(endpoint: Endpoint) {
    const connection = connections.find((c) => c.endpointId === endpoint.id)!;
    const missing =
      !endpoint.allowInsecureLoopback && endpoint.credentialId === null;
    endpoint.check = missing
      ? { status: 'missing', reason: 'missing-credential', checkedAt: null }
      : { status: 'valid', reason: null, checkedAt: 1 };
    connection.state = missing ? 'setup' : 'active';
    if (!missing) models.set(connection.id, claude.slice(0, 2));
  }
  function saveProfile(
    body: RouteInput<'createAiProfile', 'body'>,
    profileId = id('profile'),
  ) {
    const previous = profiles.find((p) => p.id === profileId);
    const revisionNumber = (previous?.current.revisionNumber ?? 0) + 1;
    const { kind, ...value } = body;
    const profile: Profile = {
      id: profileId,
      kind,
      current: {
        ...value,
        id: profileId + ':' + revisionNumber,
        profileId,
        revisionNumber,
        createdAtMs: 0,
      },
      check: {
        status: 'ready',
        reason: null,
        checkedAt: 1,
        modelVerified: true,
      },
    };
    if (previous) Object.assign(previous, profile);
    else profiles.push(profile);
    return profile;
  }
  const choose = (name: string, connection: Connection, model: string) =>
    saveProfile({
      name,
      model,
      kind: 'language',
      settings: {},
      target: { kind: 'remote', connectionId: connection.id },
    }).id;

  if (scenario !== 'empty') {
    const first = subscription(accounts.first);
    settings.main = choose('Fast', first, claude[0]!);
    settings.enabled = scenario !== 'off';
    if (scenario === 'signed-out') first.reason = 'sign-in-required';
    if (scenario === 'review') {
      first.reason = 'review-required';
      first.review = { call: 'call-1', ready: true };
    }
    if (scenario === 'confirm')
      first.signIn = attempt('confirm', { account: accounts.other });
    else if (
      scenario === 'waiting' ||
      scenario === 'timed-out' ||
      scenario === 'failed' ||
      scenario === 'already-connected'
    )
      subscription().signIn = attempt(scenario);
    else {
      const second = subscription(accounts.second);
      credentials.push({
        id: 'invented-provider',
        name: 'Example provider',
        version: 1,
        keyPresent: true,
        check: { status: 'valid', checkedAt: 1 },
      });
      const api = addEndpoint(
        {
          name: 'Anthropic',
          protocol: 'anthropic-messages',
          baseAddress: 'https://api.anthropic.com',
          credentialId: 'invented-provider',
        },
        'anthropic-default',
      );
      const careful = choose('Careful', second, claude[1]!);
      const metered = choose('Metered', api, claude[1]!);
      choices.set('outcome:evidence', careful);
      choices.set('new-requests:generation', metered);
      choices.set('answered-requests:reply', metered);
      choices.set('attention:rules', metered);
      if (scenario === 'stopped')
        endpoints[0]!.runtime = {
          state: 'paused',
          failureClass: 'quota',
          sinceMs: 1,
          nextCheckAtMs: 4_000_000_000_000,
        };
      if (scenario === 'unchecked')
        profiles.at(-1)!.check = {
          status: 'needs-setup',
          reason: 'unchecked',
          checkedAt: null,
          modelVerified: false,
        };
    }
  }
  function attempt(
    state: SignIn['state'],
    value: Partial<SignIn> = {},
  ): SignIn {
    return {
      attempt: id('attempt'),
      state,
      expiresAtMs: 4_000_000_000_000,
      account: null,
      reason: null,
      ...value,
    };
  }

  function step({ check, step }: Step): AiConfiguration['checks'][number] {
    const own = choices.get(keyOf({ check, step })) ?? null;
    const profileId = own ?? settings.main;
    const profile = profiles.find((p) => p.id === profileId);
    const target = profile?.current.target;
    const connection = connections.find(
      (c) => target && 'connectionId' in target && c.id === target.connectionId,
    );
    const status = profile?.check.status ?? 'needs-setup';
    return {
      check,
      step,
      profileId,
      followsMain: own === null,
      status: status === 'ready' && !settings.enabled ? 'off' : status,
      reason: profile ? profile.check.reason : 'choose-model',
      runtime:
        endpoints.find((e) => e.id === connection?.endpointId)?.runtime ?? null,
      outputWarning: null,
    };
  }
  const configuration = (): AiConfiguration => ({
    version: settings.version,
    enabled: settings.enabled,
    mainProfileId: settings.main,
    checks: aiCheckSteps.map(step),
  });
  function configure({
    mainProfileId,
    enabled,
    checks = [],
  }: Omit<RouteInput<'updateAiConfiguration', 'body'>, 'expectedVersion'>) {
    if (mainProfileId !== undefined) settings.main = mainProfileId;
    if (enabled !== undefined) settings.enabled = enabled;
    if (settings.main === null) settings.enabled = false;
    for (const { check, step, profileId } of checks)
      choices.set(keyOf({ check, step }), profileId);
    settings.version++;
    return configuration();
  }
  function act(
    connection: Connection,
    body: RouteInput<'changeAiConnection', 'body'>,
  ) {
    switch (body.action) {
      case 'start-sign-in':
      case 'sign-in-again':
        connection.signIn = attempt('waiting');
        break;
      case 'cancel-sign-in':
        connection.signIn = null;
        break;
      case 'confirm-account':
        signedIn(connection, connection.signIn!.account!);
        break;
      case 'recheck':
        connection.signIn = null;
        break;
      case 'review-hold':
        connection.review = connection.reason = null;
        break;
      case 'edit-typed-models':
        models.set(connection.id, body.models);
        break;
      case 'disconnect': {
        connections.splice(connections.indexOf(connection), 1);
        for (const profile of profiles.filter(
          ({ current: { target } }) =>
            'connectionId' in target && target.connectionId === connection.id,
        )) {
          profiles.splice(profiles.indexOf(profile), 1);
          for (const [key, value] of choices)
            if (value === profile.id) choices.set(key, null);
          if (settings.main === profile.id) configure({ mainProfileId: null });
        }
        return { ...connection, state: 'disconnected' as const };
      }
    }
    connection.version++;
    return connection;
  }

  async function reply(
    method: string,
    path: string,
    query: URLSearchParams,
    body: never,
  ): Promise<unknown> {
    const [, name, target, action] = path.split('/');
    if (method === 'GET')
      switch (name) {
        case 'connections':
          return { items: connections };
        case 'endpoints':
          return { items: endpoints };
        case 'credentials':
          return { items: credentials };
        case 'configuration':
          return configuration();
        case 'readiness':
          return {
            items: [
              ...aiCheckSteps.map(step).map((s) => ({
                check: s.check,
                step: s.step,
                status: s.status,
                reason: s.reason,
                runtime: s.runtime,
              })),
              {
                check: 'search',
                step: 'embedding',
                status: 'ready',
                reason: null,
                runtime: null,
              },
            ],
          };
        case 'profiles':
          return target
            ? {
                items: [profiles.find((p) => p.id === target)!.current],
                nextBeforeRevision: null,
              }
            : { items: profiles };
        case 'models': {
          const listed = connections.filter(
            (c) => c.id === query.get('connection') && c.state === 'active',
          );
          return {
            items: listed.flatMap((c) =>
              (models.get(c.id) ?? []).map((model) => ({
                connectionId: c.id,
                id: model,
                type: 'language',
                source: c.capabilities.listsModels ? 'listed' : 'typed',
              })),
            ),
            next: null,
            lists: listed.map((c) => ({
              connectionId: c.id,
              checkedAtMs: models.has(c.id) ? 1 : null,
            })),
          };
        }
        case 'incomplete-checks':
          return { items: [], next: null, other: [] };
        case 'embeddings':
          return {
            download: {
              state: 'verified',
              bytesReceived: 0,
              totalBytes: null,
              reason: null,
              bytesPerSecond: null,
            },
            serving: {
              spaceId: 'space',
              profileId: 'local',
              model: 'Qwen3-Embedding-0.6B',
              available: true,
            },
            pendingReason: null,
            rebuild: null,
          };
        case 'usage':
          return usage;
      }
    switch (name) {
      case 'configuration':
        if (!(await waitForSave('configuration'))) return undefined;
        return configure(body);
      case 'connections': {
        if (!target) return subscription();
        return act(
          connections.find((c) => c.id === target)!,
          body,
        );
      }
      case 'credentials': {
        const { name } = body as RouteInput<'createAiCredential', 'body'>;
        const credential = credentials.find((c) => c.id === target);
        if (credential) {
          credential.version++;
          return Object.assign(credential, { name });
        }
        const added: Credential = {
          id: id('credential'),
          name,
          version: 1,
          keyPresent: true,
          check: { status: 'unchecked', checkedAt: null },
        };
        credentials.push(added);
        return added;
      }
      case 'endpoints': {
        const endpoint = endpoints.find((e) => e.id === target);
        if (action === 'test') {
          // One release must settle the action, so fail in a way that the
          // SDK does not retry.
          if (!(await waitForSave('test-endpoint'))) return null;
          check(endpoint!);
          const connection = connections.find(
            (c) => c.endpointId === endpoint!.id,
          )!;
          for (const { current, check } of profiles)
            if (
              'connectionId' in current.target &&
              current.target.connectionId === connection.id
            )
              Object.assign(check, { status: 'ready', reason: null });
          return {
            endpointId: endpoint!.id,
            checkedAt: 1,
            connection: { ...endpoint!.check, auth: 'verified' },
            profiles: [],
          };
        }
        if (endpoint) {
          Object.assign(endpoint, omitVersion(body));
          endpoint.version++;
          check(endpoint);
        } else addEndpoint(body);
        return withoutRuntime(endpoint ?? endpoints.at(-1)!);
      }
      case 'profiles':
        return saveProfile(omitRevision(body), target);
    }
  }

  return {
    async fetch(url: URL, init?: RequestInit): Promise<Response | undefined> {
      const base = '/v1/ai';
      if (!url.pathname.startsWith(base + '/')) return;
      const method = init?.method ?? 'GET';
      const value = await reply(
        method,
        url.pathname.slice(base.length),
        url.searchParams,
        (init?.body ? JSON.parse(String(init.body)) : undefined) as never,
      );
      const failure = (code: string, status: number) =>
        Response.json({ error: { code, message: 'Invented' } }, { status });
      if (value === undefined) return failure('ai_edit_conflict', 409);
      if (value === null) return failure('internal_error', 500);
      const created =
        method === 'POST' &&
        url.pathname.split('/').length === base.split('/').length + 1;
      return Response.json(value, { status: created ? 201 : 200 });
    },
    /** Finish the sign-in that waits, as the browser would. */
    finishSignIn(account: string) {
      const connection = connections.find(
        ({ signIn }) => signIn?.state === 'waiting',
      )!;
      signedIn(connection, account);
    },
    configure,
    connections,
    profiles,
  };
}
const omitVersion = ({
  name,
  protocol,
  baseAddress,
  credentialId,
  allowInsecureLoopback = false,
}: RouteInput<'updateAiEndpoint', 'body'>) => ({
  name,
  protocol,
  baseAddress,
  credentialId,
  allowInsecureLoopback,
});
const withoutRuntime = ({
  id,
  name,
  protocol,
  baseAddress,
  credentialId,
  allowInsecureLoopback,
  version,
  check,
}: Endpoint) => ({
  id,
  name,
  protocol,
  baseAddress,
  credentialId,
  allowInsecureLoopback,
  version,
  check,
});
const omitRevision = ({
  name,
  model,
  kind,
  target,
  settings,
}: RouteInput<'createAiProfile', 'body'>) => ({
  name,
  model,
  kind,
  target,
  settings,
});
const usage: RouteOutput<'getAiUsage'> = {
  items: [
    {
      id: 'grouping-judge',
      calls: 10,
      tokens: { input: 18, output: 12, cacheRead: 3, cacheWrite: 0 },
      missing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 10 },
      reported: [{ amount: 100, currency: 'EUR' }],
      estimated: [],
      unknownCost: 1,
      localZero: 1,
    },
  ],
};
