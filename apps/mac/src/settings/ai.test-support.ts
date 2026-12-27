import {
  aiCheckSteps,
  type AiConfiguration,
  type AiEmbeddingsProgress,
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
  'no-model',
  'catalog-paged',
  'duplicate-accounts',
  'typed-models',
  'model-rejected',
  'account-unverified',
  'retrying',
  'storage-paused',
  'provider-rejected',
  'multiple-stops',
  'mixed-stop',
  'unused-provider-stop',
  'off-with-stop',
  'embedding-download',
  'incomplete-checks',
] as const;
export type AiScenario = (typeof aiScenarios)[number];
export const accounts = {
  first: 'morgan@example.test · Example Team',
  second: 'morgan@personal.example.test · Personal',
  other: 'priya@example.test · Example Team',
};
const conversation = (row: number, label: string) => ({
  id: 'r-' + String(row).padStart(43, 'a'),
  label,
});
const incompleteChecks: RouteOutput<'listAiIncompleteChecks'> = {
  items: [
    {
      id: 'check-1',
      conversation: conversation(1, 'Plan the garden party'),
      check: 'summary',
      reason: 'input-too-long',
      condition: 'stopped',
      retryAtMs: null,
    },
    {
      id: 'check-2',
      conversation: conversation(2, 'Book the community hall'),
      check: 'new-requests',
      reason: 'key',
      condition: 'provider',
      retryAtMs: null,
    },
    {
      id: 'check-3',
      conversation: conversation(3, 'Choose a caterer'),
      check: 'attention',
      reason: 'rate-limited',
      condition: 'soon',
      retryAtMs: null,
    },
  ],
  next: null,
  other: [
    {
      check: 'topics',
      reason: 'connection',
      condition: 'provider',
      retryAtMs: null,
    },
  ],
};
/** Invented names, for a list longer than one page. */
const many = ['aster', 'birch', 'cobalt', 'delta', 'ember', 'flint'].flatMap(
  (name) =>
    Array.from({ length: 20 }, (_, size) => name + '-' + (size + 1) + 'b'),
);
/** Keys and addresses that this service treats specially. */
export const rejectedKey = 'rejected';
/** The provider does not answer when it is asked about this one. */
export const silentKey = 'unanswered';
export const silentAddress = 'https://silent.example.com';
const ownerActs = new Set<Connection['reason']>([
  'sign-in-required',
  'account-changed',
  'account-unverified',
  'version-unsupported',
  'isolation-unverified',
  'key-rejected',
  'key-missing',
  'review-required',
  'connection-unchecked',
]);
const pauseReasons = {
  unauthorized: 'key-rejected',
  quota: 'allowance-reached',
  'rate-limited': 'rate-limited',
  'server-error': 'server-error',
  network: 'not-responding',
  'provider-rejected': 'provider-rejected',
  storage: 'storage-unavailable',
} as const;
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
  const waiting = {
    conversations: undefined as number | undefined,
    checks: new Map<string, number>(),
  };
  const embedding: { status: AiEmbeddingsProgress } = {
    status: {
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
    },
  };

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

  /** An API key that works, with the models its provider lists. */
  function apiKey(
    name: string,
    baseAddress: string,
    keyEnding: string,
    listed: string[],
  ) {
    const credential = id('credential');
    credentials.push({
      id: credential,
      name,
      version: 1,
      keyPresent: true,
      check: { status: 'valid', checkedAt: 1 },
    });
    const connection = addEndpoint({
      name,
      protocol:
        name === 'Anthropic API key'
          ? 'anthropic-messages'
          : 'openai-compatible',
      baseAddress,
      credentialId: credential,
    });
    connection.keyEnding = keyEnding;
    models.set(connection.id, listed);
    return connection;
  }
  const chooseArea = (checks: string[], profileId: string) => {
    for (const item of aiCheckSteps)
      if (checks.includes(item.check)) choices.set(keyOf(item), profileId);
  };
  const legacy: AiScenario[] = [
    'connected',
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
  ];
  function several() {
    const first = subscription(accounts.first);
    const anthropic = apiKey(
      'Anthropic API key',
      'https://api.anthropic.com',
      '4f2a',
      claude,
    );
    const openai = apiKey(
      'OpenAI API key',
      'https://api.openai.com/v1',
      '7d3e',
      ['luna'],
    );
    const openrouter = apiKey(
      'OpenRouter API key',
      'https://openrouter.ai/api/v1',
      '91c0',
      ['kimi-k3.1', 'luna', ...many],
    );
    settings.main = choose('Main', first, claude[0]!);
    settings.enabled = scenario !== 'off-with-stop';
    waiting.conversations = 1250;
    if (scenario === 'unused-provider-stop')
      openrouter.reason = 'not-responding';
    else {
      chooseArea(['grouping'], choose('Grouping', openai, 'luna'));
      chooseArea(
        ['details', 'summary', 'outcome'],
        choose('Summaries', anthropic, claude[1]!),
      );
      chooseArea(['topics'], choose('Topics', openrouter, 'kimi-k3.1'));
    }
    if (scenario === 'mixed-stop') first.reason = 'sign-in-required';
    if (['multiple-stops', 'mixed-stop'].includes(scenario)) {
      openai.reason = 'key-rejected';
      waiting.checks.set(openai.id, 340);
    }
    if (
      ['multiple-stops', 'mixed-stop', 'retrying', 'off-with-stop'].includes(
        scenario,
      )
    ) {
      openrouter.reason = 'not-responding';
      waiting.checks.set(openrouter.id, 93);
    }
    if (scenario === 'provider-rejected')
      openrouter.reason = 'provider-rejected';
    if (scenario === 'storage-paused') first.reason = 'storage-unavailable';
    if (scenario === 'account-unverified') first.reason = 'account-unverified';
    if (scenario === 'model-rejected')
      Object.assign(profiles[0]!.check, {
        status: 'invalid',
        reason: 'model-unavailable',
      });
  }
  if (scenario === 'no-model' || scenario === 'embedding-download') {
    subscription(accounts.first);
    if (scenario === 'embedding-download') {
      Object.assign(embedding.status.download, {
        state: 'downloading',
        bytesReceived: 420e6,
        totalBytes: 1.2e9,
        bytesPerSecond: 8e6,
      });
      embedding.status.serving = null;
      embedding.status.pendingReason = 'no-serving-space';
    }
  } else if (scenario === 'typed-models') {
    const first = subscription(accounts.first);
    settings.main = choose('Main', first, claude[0]!);
    settings.enabled = true;
    const gateway = apiKey(
      'Company gateway',
      'https://ai.example.com/v1',
      '5b1d',
      [],
    );
    gateway.capabilities.listsModels = false;
  } else if (scenario === 'duplicate-accounts') {
    const first = subscription(accounts.first);
    const second = subscription(accounts.second);
    settings.main = choose('Main', first, claude[0]!);
    settings.enabled = true;
    chooseArea(
      ['details', 'summary', 'outcome'],
      choose('Summaries', second, claude[1]!),
    );
    second.reason = 'sign-in-required';
    waiting.checks.set(second.id, 52);
    waiting.conversations = 1250;
  } else if (scenario !== 'empty' && !legacy.includes(scenario)) several();
  else if (scenario !== 'empty') {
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
          name: 'Anthropic API key',
          protocol: 'anthropic-messages',
          baseAddress: 'https://api.anthropic.com',
          credentialId: 'invented-provider',
        },
        'anthropic-default',
      );
      api.keyEnding = '4f2a';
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
        // What only waits for the provider has ended by now.
        if (!ownerActs.has(connection.reason)) connection.reason = null;
        if (connection.reason === 'connection-unchecked')
          connection.reason = null;
        break;
      case 'replace-key': {
        connection.state = 'active';
        connection.reason = null;
        connection.keyEnding = body.secret.slice(-4);
        break;
      }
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

  /** A connection as the service describes it, with what stopped it. */
  function described(connection: Connection, detail: boolean): Connection {
    const runtime = endpoints.find(
      ({ id }) => id === connection.endpointId,
    )?.runtime;
    const reason =
      connection.reason ??
      (runtime ? pauseReasons[runtime.failureClass] : null);
    const stopped = connection.state === 'active' && reason !== null;
    const waits = waiting.checks.get(connection.id);
    return {
      ...connection,
      reason,
      nextCheckAtMs: connection.nextCheckAtMs ?? runtime?.nextCheckAtMs ?? null,
      health: stopped
        ? {
            disposition: ownerActs.has(reason) ? 'owner' : 'retrying',
            checking: false,
            usedByEnabledCheck:
              settings.enabled &&
              aiCheckSteps.some((item) => {
                const { profileId } = step(item);
                const target = profiles.find(({ id }) => id === profileId)
                  ?.current.target;
                return (
                  !!target &&
                  'connectionId' in target &&
                  target.connectionId === connection.id
                );
              }),
          }
        : null,
      ...(detail && waits !== undefined && { waitingChecks: waits }),
    };
  }
  function createApi(
    body: Extract<RouteInput<'createAiConnection', 'body'>, { kind: 'api' }>,
  ) {
    const { name, protocol, baseAddress, secret } = body;
    const connection = addEndpoint({
      name,
      protocol,
      baseAddress,
      credentialId: secret === undefined ? null : id('credential'),
      allowInsecureLoopback: body.allowInsecureLoopback ?? false,
    });
    if (secret) connection.keyEnding = secret.slice(-4);
    // Only the named companies can say which models they have.
    if (!/anthropic|openai|openrouter/.test(baseAddress)) {
      connection.capabilities.listsModels = false;
      models.set(connection.id, []);
    }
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
          return {
            items: connections.map((c) =>
              described(c, query.get('detail') === 'settings'),
            ),
            ...(query.get('detail') === 'settings' &&
              waiting.conversations !== undefined && {
                waitingConversations: waiting.conversations,
              }),
          };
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
            (c) =>
              c.state === 'active' &&
              (query.get('connection') ?? c.id) === c.id,
          );
          const items = listed.flatMap((c) =>
            (models.get(c.id) ?? []).map((model) => ({
              connectionId: c.id,
              id: model,
              type: 'language',
              source: c.capabilities.listsModels ? 'listed' : 'typed',
            })),
          );
          const from = Number(query.get('after') ?? 0);
          const to = from + Number(query.get('limit') ?? 50);
          return {
            items: items.slice(from, to),
            next: to < items.length ? String(to) : null,
            lists: listed.map((c) => ({
              connectionId: c.id,
              checkedAtMs: models.has(c.id) ? 1 : null,
            })),
          };
        }
        case 'incomplete-checks':
          return scenario === 'incomplete-checks'
            ? incompleteChecks
            : { items: [], next: null, other: [] };
        case 'embeddings':
          return embedding.status;
        case 'usage':
          return usage;
      }
    switch (name) {
      case 'configuration':
        if (!(await waitForSave('configuration'))) return undefined;
        return configure(body);
      case 'connections': {
        if (!target) {
          const wanted = body as RouteInput<'createAiConnection', 'body'>;
          return described(
            wanted.kind === 'api' ? createApi(wanted) : subscription(),
            false,
          );
        }
        const connection = connections.find((c) => c.id === target);
        const { expectedVersion } = body as { expectedVersion: number };
        if (connection?.version !== expectedVersion) return undefined;
        return described(act(connection, body), false);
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
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      const failure = (code: string, status: number) =>
        Response.json({ error: { code, message: 'Invented' } }, { status });
      // Nothing is saved unless the provider accepts the key.
      if (url.pathname.startsWith(base + '/connections')) {
        if (body?.secret === rejectedKey)
          return failure('ai_key_rejected', 422);
        if (body?.secret === silentKey || body?.baseAddress === silentAddress)
          return failure('ai_provider_unanswered', 422);
      }
      const value = await reply(
        method,
        url.pathname.slice(base.length),
        url.searchParams,
        body as never,
      );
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
    /** Stop a provider, or let it work again. */
    stop(label: string, reason: Connection['reason']) {
      connections.find((item) => item.label === label)!.reason = reason;
    },
    configure,
    connections,
    profiles,
    waiting,
    embedding,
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
