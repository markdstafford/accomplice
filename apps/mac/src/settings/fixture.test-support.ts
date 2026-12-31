import {
  emptyProfile,
  emptySuggestions,
  fakeChecklist,
  fakeFirstRun,
} from '../onboarding/first-run.test-support.js';
import { launch, launchId, summary } from './topics.test-support.js';
import { createLiveViewsFixture } from './live-views.test-support.js';
import {
  appearanceKeys,
  motionStyle,
  slackCreateAppUrl,
  scratchFields,
  type ConfigRecordResponse,
  type Source,
} from '@accomplice/contract';
import type {
  NativeClient,
  ReleaseState,
  UpdateProgress,
} from '../connection/native.js';
import { aiScenarios, createAiFixture } from './ai.test-support.js';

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

const sampleSlack = (): Source => ({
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
});

export function createSettingsFixture(
  query = new URLSearchParams(),
  waitForSave: (key: string) => Promise<boolean> = async () => true,
) {
  const onboarding = fakeFirstRun(!query.has('firstRun'));
  const checklist = fakeChecklist();
  const firstRun = query.has('firstRun');
  let fixtureSlack: Source | undefined =
    query.get('ai') === 'mixed-stop'
      ? { ...sampleSlack(), status: 'disconnected' }
      : undefined;
  let syncRequests = 0;
  const profile = emptyProfile();
  const person = {
    participantId: '5bd2f92f-9853-4608-897b-24ad841cc31e',
    name: 'Morgan Example',
  };
  const viewFixture = createLiveViewsFixture(
    query.has('longAll') ? 32 : query.has('longTriage') ? 9 : 0,
    query.has('emptyTodo'),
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
    accent: query.get('accent') ?? 'teal',
    appIcon: query.get('appIcon') ?? 'check',
    typeface: query.get('font') ?? 'inter',
    density: query.get('density') ?? 'compact',
  };
  for (const key of appearanceKeys) set(key, choices[key]);
  set('timeZone', query.get('timeZone') ?? 'UTC');
  set('motion', {
    style: motionStyle.safeParse(query.get('motion')).data ?? 'slide',
    speeds: { slide: 'normal', lift: 'normal', crossfade: 'normal' },
  });

  const ai = createAiFixture(
    aiScenarios.find((name) => name === query.get('ai')) ??
      (firstRun ? 'empty' : 'connected'),
    waitForSave,
  );
  const menus = new Map<string, () => void>();
  let configReads = 0;
  let sourceReads = 0;
  let topicReads = 0;
  const unchangedFailure = (attempt = 1): ReleaseState => ({
    state: 'failed',
    id: 'invented-offer',
    attemptId: 'invented-failure-' + attempt,
    installedVersion: '1.0.0',
    reason: 'space',
    requiredFreeBytes: 4 * 1024 ** 3,
  });
  const updateMode = query.get('update');
  const updating = (
    step: UpdateProgress['step'],
    received = 85_400_000,
  ): UpdateProgress => ({
    state: 'preparing',
    step,
    received,
    version: '1.0.2',
    total: 85_400_000,
    notes: [
      { version: '1.0.2', date: '2000-01-03', bullets: ['An improvement.'] },
    ],
    missingHistory: false,
  });
  let savingUpdate = false;
  let update: ReleaseState =
    updateMode === 'preparing'
      ? updating('installing')
      : updateMode === 'downloading'
        ? updating('downloading', 34_000_000)
        : updateMode === 'failed'
          ? unchangedFailure()
          : query.has('update')
            ? {
                state: 'available',
                id: 'invented-offer',
                version: '1.0.2',
                installedVersion: '1.0.0',
                missingHistory: true,
                notes: [
                  {
                    version: '1.0.2',
                    date: '2000-01-03',
                    bullets: [
                      '<a href="https://example.invalid">Just text</a>',
                      ...Array.from(
                        { length: 25 },
                        (_, i) => 'An invented improvement ' + i,
                      ),
                    ],
                  },
                  ...(query.get('update') === 'single'
                    ? []
                    : [
                        {
                          version: '1.0.1',
                          date: '2000-01-02',
                          bullets: ['An earlier improvement.'],
                        },
                      ]),
                ],
              }
            : { state: 'none' };
  let updateAttempts = 0;
  let updateChecks = 0;
  const changelogCalls: unknown[][] = [];
  let finishRetry: (() => void) | undefined;
  const offered = update;
  let finishUpdate: ((result: ReleaseState) => void) | undefined;
  let cancels = 0;
  let installerHasIt = false;
  const native: NativeClient = {
    connectionInfo: async () => ({
      baseUrl: 'http://127.0.0.1:43127',
      secret: 'A'.repeat(43),
      ...(query.has('recovered') && { recoveredUpdate: true }),
    }),
    startService: async () => {},
    ...((updateMode === 'handoff' || updateMode === 'preparing') && {
      backgroundStatus: async () =>
        savingUpdate ? 'maintenance-hold' : 'enabled',
      replacementDisplay: async () => ({
        savingVersion: savingUpdate ? '1.0.2' : null,
        backupVerified: false,
      }),
    }),
    releaseUpdate: async (id) => {
      if (id === 'invented-offer') {
        updateAttempts++;
        if (update.state === 'failed') {
          await new Promise<void>((resolve) => {
            finishRetry = resolve;
          });
          update = { state: 'none' };
        } else if (updateMode === 'handoff') update = updating('installing');
        else if (updateMode === 'running') {
          update = updating('downloading', 0);
          update = await new Promise<ReleaseState>((resolve) => {
            finishUpdate = resolve;
          });
        } else update = unchangedFailure();
      } else if (id === undefined) updateChecks++;
      return update;
    },
    cancelUpdate: async () => {
      cancels++;
      if (installerHasIt || update.state !== 'preparing') return false;
      update = { ...update, step: 'canceling' };
      return true;
    },
    openReleaseChangelog: async (...args: unknown[]) => {
      changelogCalls.push(args);
    },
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
      return json({
        status: 'ready',
        database: 'ok',
        version: '0.0.0',
        contractVersion: 1,
      });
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
      fixtureSlack = sampleSlack();
      return json({ outcome: 'connected', source: fixtureSlack });
    }
    const aiReply = await ai.fetch(url, init);
    if (aiReply) return aiReply;
    return failure('not_found', 404);
  };

  return {
    native,
    ai,
    fetch: fetchFixture,
    openNativeSettings: () => menus.get('open-settings')?.(),
    openNativeShortcuts: () => menus.get('open-shortcuts')?.(),
    undoNativeChoice: () => menus.get('undo-choice')?.(),
    topicReads: () => topicReads,
    viewFixture,
    updateFixture: {
      checks: () => updateChecks,
      attempts: () => updateAttempts,
      changelogCalls: () => changelogCalls,
      cancels: () => cancels,
      progress: (step: UpdateProgress['step'], received?: number) => {
        installerHasIt = step === 'installing';
        update = updating(step, received);
      },
      /** The installer took over, but the window has not heard yet. */
      takeOver: () => {
        installerHasIt = true;
      },
      /** The running update ends: canceled, handed over or failed. */
      settle: (how: 'canceled' | 'installing' | 'failed') => {
        const result =
          how === 'canceled'
            ? offered
            : how === 'installing'
              ? updating('installing')
              : unchangedFailure();
        update = result;
        finishUpdate?.(result);
      },
      failure: (attempt?: number) => {
        update = unchangedFailure(attempt);
      },
      saving: () => {
        savingUpdate = true;
      },
      newer: () => {
        update = {
          state: 'available',
          id: 'invented-newer-offer',
          version: '1.0.3',
          installedVersion: '1.0.0',
          missingHistory: false,
          notes: [
            {
              version: '1.0.3',
              date: '2000-01-04',
              bullets: ['A newer improvement.'],
            },
          ],
        };
      },
      finishRetry: () => finishRetry?.(),
    },
    fixtureReads: () => ({ config: configReads, sources: sourceReads }),
  };
}
