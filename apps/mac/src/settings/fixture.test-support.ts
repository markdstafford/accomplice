import {
  emptyProfile,
  emptySuggestions,
  fakeChecklist,
  fakeFirstRun,
} from '../onboarding/first-run.test-support.js';
import { launch, launchId, summary } from './topics.test-support.js';
import { createLiveViewsFixture } from './live-views.test-support.js';
import {
  aiTasks,
  appearanceKeys,
  motionStyle,
  slackCreateAppUrl,
  scratchFields,
  type ConfigRecordResponse,
  type RouteOutput,
  type Source,
} from '@accomplice/contract';
import type { NativeClient } from '../connection/native.js';
import {
  anotherSpace,
  embedding,
  endpoint,
  language,
} from './ai.test-support.js';

export const sampleSlackReconciliation = {
  socket: 'connected',
  opening: 1,
  lastAcceptedEvent: 2,
  gap: null,
  recent: {
    phase: 'delayed',
    successorPending: true,
    checked: { from: 4, to: 5, scope: 'partial', places: 1 },
    discovery: 'pending',
    outstandingPlaces: 3,
    oldestPendingAt: 3,
    olderHistoryUnknown: true,
    intervals: [],
    retryAt: 4_000_000_000_000,
  },
  older: {
    edits: { phase: 'partial', checked: { from: 1, to: 2 }, selected: 1 },
    replies: { phase: 'queued', checked: null, selected: 0 },
  },
  deletionRecovery: 'unsupported',
  recovered: { count: 2, since: 1 },
} satisfies NonNullable<Source['health']['reconciliation']>;

export const unconnectedTeam = {
  version: 0,
  evidence: 0,
  status: 'not-connected',
  candidate: null,
  checkedAt: null,
  binding: null,
  billing: 'unknown',
  policyStatus: 'missing',
  policy: null,
  authorized: null,
  enabled: [],
  pause: null,
  routes: [],
} as const;

export function createSettingsFixture(
  query = new URLSearchParams(),
  waitForSave: (key: string) => Promise<boolean> = async () => true,
) {
  const onboarding = fakeFirstRun(!query.has('firstRun'));
  const checklist = fakeChecklist();
  const firstRun = query.has('firstRun');
  let fixtureSlack: Source | undefined;
  let syncRequests = 0;
  let validated = !firstRun;
  const profile = emptyProfile();
  const person = {
    participantId: '5bd2f92f-9853-4608-897b-24ad841cc31e',
    name: 'Morgan Example',
  };
  const viewFixture = createLiveViewsFixture(
    query.has('longAll') ? 32 : query.has('longTriage') ? 9 : 0,
  );
  const config = new Map<string, ConfigRecordResponse>();
  function set(key: string, value: ConfigRecordResponse['value']) {
    const record = {
      namespace: 'ui',
      key,
      value,
      revision: (config.get(key)?.revision ?? 0) + 1,
      updatedAtMs: Date.now(),
    };
    config.set(key, record);
    return record;
  }
  const choices = {
    themeMode: query.get('scheme') ?? 'system',
    accent: 'teal',
    typeface: query.get('font') ?? 'inter',
    density: query.get('density') ?? 'compact',
  };
  for (const key of appearanceKeys) set(key, choices[key]);
  set('timeZone', query.get('timeZone') ?? 'UTC');
  set('motion', {
    style: motionStyle.safeParse(query.get('motion')).data ?? 'slide',
    speeds: { slide: 'normal', lift: 'normal', crossfade: 'normal' },
  });

  const routes: RouteOutput<'listAiRoutes'>['items'] = aiTasks.map((task) => ({
    task,
    profileId: task === 'embedding' ? 'local' : 'fast',
    revisionId: task === 'embedding' ? 'local:1' : 'fast:1',
    version: 1,
    status: firstRun && task !== 'embedding' ? 'needs-setup' : 'ready',
    reason: firstRun && task !== 'embedding' ? 'unchecked' : null,
    runtime: null,
    outputWarning: null,
  }));
  const menus = new Map<string, () => void>();
  let configReads = 0;
  let sourceReads = 0;
  let topicReads = 0;
  const native: NativeClient = {
    connectionInfo: async () => ({
      baseUrl: 'http://127.0.0.1:43127',
      secret: 'A'.repeat(43),
    }),
    startService: async () => {},
    openSlackSetup: async () => {},
    openSource: async () => {},
    listen: async (name, callback) => {
      if (name !== 'service-power')
        menus.set(name, () => (callback as (data: null) => void)(null));
      return () => {
        menus.delete(name);
      };
    },
  };

  const fetchFixture: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const json = Response.json.bind(Response);
    const failure = (code: string, status: number) =>
      json({ error: { code, message: 'Invented failure' } }, { status });
    if (path === '/health')
      return json({ status: 'ready', database: 'ok', version: 'test' });
    if (path.startsWith('/v1/onboarding')) return onboarding(url, init);
    if (path === '/v1/profile') return json(profile);
    if (path === '/v1/profile/manager' && fixtureSlack) {
      if (JSON.parse(String(init?.body)).participantId !== person.participantId)
        return failure('not_found', 404);
      profile.manager = { ...person, state: 'present', origin: 'user' };
      return new Response(null, { status: 204 });
    }
    if (path === '/v1/profile/suggestions')
      return json(
        fixtureSlack
          ? {
              ...emptySuggestions,
              people: [{ ...person, score: 1, importedVip: false }],
              history: { ...emptySuggestions.history, status: 'loading' },
            }
          : emptySuggestions,
      );
    if (path === '/v1/sources/slack/setup-progress') return checklist(init);
    const viewReply = viewFixture(url, init);
    if (viewReply) return viewReply;
    if (
      path === '/v1/views/personal-topics/snapshot' ||
      path === '/v1/views/personal-profile/snapshot'
    )
      return json({
        viewId: path.split('/')[3],
        items: [],
        count: 0,
        marker: 'initial',
      });
    if (path === '/v1/topics') {
      topicReads++;
      return json({ topics: [summary(launch)], nextCursor: null });
    }
    if (path === '/v1/topics/' + launchId) return json(launch);
    if (path === '/v1/topics/' + launchId + '/mappings')
      return json({ mappings: [], nextCursor: null });
    if (path === '/v1/topic-mapping-options')
      return json({ options: [], nextCursor: null });
    if (path === '/v1/participants')
      return json({ participants: [], nextCursor: null });
    if (path === '/v1/views/scratch/snapshot')
      return json({
        viewId: 'scratch',
        marker: 'initial',
        count: 1,
        items: [
          {
            itemRef: { kind: 'scratch', id: 'one' },
            // The wire view schema allows arbitrary projections, but Scratch
            // also requires a safe-integer rank to commit this snapshot.
            fields: scratchFields.parse({ title: 'Invented item', rank: 1 }),
          },
        ],
      });
    if (path === '/v1/stream')
      return new Response(
        new ReadableStream({
          start(wire) {
            wire.enqueue(
              new TextEncoder().encode(
                'data: {"type":"caught-up","position":1,"marker":"initial"}\n\n',
              ),
            );
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    if (path === '/v1/config/ui') {
      configReads++;
      return json({ namespace: 'ui', records: [...config.values()] });
    }
    if (path.startsWith('/v1/config/ui/')) {
      const key = path.split('/').at(-1)!;
      return (await waitForSave(key))
        ? json(set(key, JSON.parse(String(init?.body)).value))
        : failure('invalid_config', 400);
    }
    if (path === '/v1/sources/slack/client-open')
      return new Response(null, { status: 204 });
    if (path === '/v1/sources/example-slack/sync' && init?.method === 'POST')
      return json(
        { outcome: syncRequests++ ? 'joined' : 'queued' },
        { status: 202 },
      );
    if (path === '/v1/sources') {
      sourceReads++;
      return json({ sources: fixtureSlack ? [fixtureSlack] : [] });
    }
    if (path === '/v1/sources/slack/setup')
      return json({
        createAppUrl: slackCreateAppUrl,
        manifest: 'display_information:\n  name: Fixture',
        scopeExplanations: [
          { scope: 'search:read', description: 'Read invented items.' },
        ],
      });
    if (path === '/v1/sources/slack/tokens' && firstRun) {
      fixtureSlack = {
        id: 'example-slack',
        kind: 'slack',
        displayName: 'Example workspace',
        status: 'connected',
        workspaceId: 'TEXAMPLE',
        workspaceName: 'Example workspace',
        workspaceDomain: 'example',
        slackUserId: 'UPRIYA',
        slackUserDisplayName: 'Priya Example',
        appId: 'AEXAMPLE',
        grantedScopes: [],
        createdAt: 1,
        lastValidatedAt: 1,
        canReplaceCredentials: false,
        canForgetSetup: false,
        health: {
          accessIssue: null,
          validationNotice: null,
          rateLimitDelay: null,
          updatedAt: 1,
          reconciliation: sampleSlackReconciliation,
          live: { status: 'current', since: 1 },
          history: {
            status: 'loading',
            completed: 1,
            unit: 'channels',
            total: 4,
            oldestCoveredAt: null,
          },
        },
      };
      return json({ outcome: 'connected', source: fixtureSlack });
    }
    if (
      path === '/v1/ai/endpoints/anthropic-default/test' &&
      init?.method === 'POST'
    ) {
      // A single fixture release must settle the action. A storage_unavailable
      // reply would make the SDK retry and park at another waitForSave.
      if (!(await waitForSave('test-endpoint')))
        return failure('internal_error', 500);
      validated = true;
      return json({
        endpointId: 'anthropic-default',
        checkedAt: 1,
        connection: {
          status: 'valid',
          auth: 'verified',
          reason: null,
          checkedAt: 1,
        },
        profiles: [
          {
            revisionId: 'fast:1',
            status: 'valid',
            reason: null,
            checkedAt: 1,
            modelVerified: true,
          },
        ],
      });
    }
    if (path === '/v1/ai/routes')
      return json({
        items: routes.map((route) =>
          validated && firstRun && route.task !== 'embedding'
            ? { ...route, status: 'ready', reason: null }
            : route,
        ),
      });
    if (path.startsWith('/v1/ai/routes/') && init?.method === 'PUT') {
      const route = routes.find(({ task }) => task === path.split('/').at(-1))!;
      if (!(await waitForSave(route.task)))
        return failure('ai_edit_conflict', 409);
      route.profileId = JSON.parse(String(init.body)).profileId;
      route.revisionId = route.profileId + ':1';
      route.version++;
      return json({
        task: route.task,
        profileId: route.profileId,
        revisionId: route.revisionId,
        version: route.version,
        status: route.status,
        reason: route.reason,
      });
    }
    if (path === '/v1/ai/subscription') return json(unconnectedTeam);
    if (path === '/v1/ai/profiles' || path === '/v1/ai/catalog/profiles')
      return json({
        items: [
          language,
          embedding,
          anotherSpace,
          {
            ...anotherSpace,
            id: 'remote',
            current: {
              ...anotherSpace.current,
              id: 'remote:1',
              profileId: 'remote',
              name: 'Remote',
              target: language.current.target,
            },
          },
        ],
      });
    if (path === '/v1/ai/endpoints')
      return json({
        items: [
          { ...endpoint, runtime: null },
          {
            ...endpoint,
            id: 'local-gateway',
            name: 'Local gateway',
            protocol: 'openai-compatible',
            runtime: null,
          },
        ],
      });
    if (path === '/v1/ai/credentials')
      return json({
        items: [
          {
            id: 'invented-provider',
            name: 'Example provider',
            version: 1,
            keyPresent: true,
            check: { status: 'valid', checkedAt: 1 },
          },
        ],
      } satisfies RouteOutput<'listAiCredentials'>);
    if (path === '/v1/ai/embeddings/status')
      return json({
        download: {
          state: 'not-started',
          bytesReceived: 0,
          totalBytes: null,
          reason: null,
        },
        serving: null,
        pendingReason: 'no-serving-space',
        rebuild: null,
      });
    if (path === '/v1/ai/usage')
      return json({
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
      });
    return failure('not_found', 404);
  };

  return {
    native,
    fetch: fetchFixture,
    openNativeSettings: () => menus.get('open-settings')?.(),
    openNativeShortcuts: () => menus.get('open-shortcuts')?.(),
    undoNativeChoice: () => menus.get('undo-choice')?.(),
    topicReads: () => topicReads,
    viewFixture,
    fixtureReads: () => ({ config: configReads, sources: sourceReads }),
  };
}
