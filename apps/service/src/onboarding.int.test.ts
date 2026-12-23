import { CoveredHttp } from './covered-http.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import {
  onboardingStep,
  type OnboardingAction,
  type OnboardingStep,
  type SlackIdentity,
} from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import {
  ApplicationDatabase,
  MemorySecretStore,
  openCommittedReader,
} from '@accomplice/store';
import { buildApp } from './app.js';
import { PublicationPermit } from './live/permit.js';
import { ManagedSecrets } from './managed-secrets.js';
import { SourceCoordinator } from './sources/coordinator.js';
import { ProfileHttp } from './profile-http.js';
import { TopicsHttp } from './topics-http.js';
import { AttentionHttp } from './attention-http.js';
import type { CoveredOffer } from './database-protocol.js';
import {
  initialHealth,
  lockSourceIdentity,
  registerSourceChanges,
  slackHistoryRuns,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { waitFor } from './wait-for.test-support.js';
import { AiHttp } from './ai-http.js';
import { broker } from './ai-broker.js';
import { modelNames, profileModel } from './profile-model.test-support.js';
import { readSettings } from './settings.js';

const entry = new URL('../dist/database-client.js', import.meta.url).href;
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ entry
)) as typeof import('./database-client.js');
const dispose: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of dispose.splice(0).reverse()) await close();
});
const workspace: SlackIdentity = {
  workspaceId: 'TEXAMPLE',
  workspaceName: 'Example',
  workspaceDomain: 'example',
  slackUserId: 'UPRIYA',
  slackUserDisplayName: 'Priya',
  appId: 'AFIXTURE',
  grantedScopes: [],
};
const sourceId = 'slack-fixture';
const pair = {
  userToken: 'xoxp-synthetic-test',
  appToken: 'xapp-synthetic-test',
};

function installation() {
  const dir = mkdtempSync(join(tmpdir(), 'accomplice-first-run-'));
  dispose.push(() => rmSync(dir, { force: true, recursive: true }));
  const filename = join(dir, 'workspace.sqlite');
  const bearer = randomBytes(32);
  const keychain = new MemorySecretStore();
  let identity = workspace;
  return {
    filename,
    changeSlackIdentity(next: SlackIdentity) {
      identity = next;
    },
    async start(withAi = false) {
      const permit = new PublicationPermit();
      const worker = new DatabaseWorker(
        {
          filename,
          composition: 'development',
          publicationGate: permit.buffer,
          conversationFixture: true,
        },
        () => {},
      );
      let stopped = false;
      dispose.push(async () => {
        if (!stopped) await worker.close();
      });
      expect(await worker.ready).toBeUndefined();
      const reader = openCommittedReader(filename);
      const secrets = new ManagedSecrets(
        worker,
        new MemorySecretStore(),
        keychain,
        () => {},
      );
      const sources = new SourceCoordinator(
        worker,
        secrets,
        async () => ({ outcome: 'verified', identity }),
        Date.now,
        () => {},
      );
      const settings = readSettings({});
      const ai = withAi && new AiHttp(worker, secrets, reader, profileModel);
      if (ai) worker.attachBroker(broker(worker, secrets, profileModel));
      type ProfileRead =
        'getProfile' | 'getProfileSuggestions' | 'listParticipants';
      let boundary:
        | { route: ProfileRead; run: (offer: CoveredOffer) => Promise<void> }
        | undefined;
      const covered = new CoveredHttp(
        permit,
        {
          covered(...args) {
            const result = worker.covered(...args);
            const [input, reservation] = args;
            return {
              ...result,
              offer: result.offer.then(async (offer) => {
                if (
                  offer &&
                  input.family === 'profile' &&
                  boundary?.route === input.request.route
                ) {
                  const { run } = boundary;
                  boundary = undefined;
                  reservation.cancel();
                  await run(offer);
                }
                return offer;
              }),
            };
          },
        },
        { debug() {}, warn() {} },
      );
      const app = buildApp({
        settings,
        accessSecret: bearer,
        database: worker,
        secrets,
        sources,
        ...(ai && { ai }),
        topics: new TopicsHttp(covered, bearer),
        profile: new ProfileHttp(covered),
        attention: new AttentionHttp(covered),
        now: Date.now,
        version: 'fixture',
        lifecycle: { status: 'ready' },
      });
      const close = async () => {
        if (stopped) return;
        await app.close();
        await sources.close();
        await secrets.close();
        await worker.close();
        reader.close();
        stopped = true;
      };
      dispose.push(close);
      const host = '127.0.0.1:' + settings.port;
      const client = createClient({
        baseUrl: 'http://' + host,
        secret: bearer.toString('base64url'),
        fetch: async (input, init) => {
          const url = new URL(String(input));
          const response = await app.inject({
            method: init?.method as 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH',
            url: url.pathname + url.search,
            headers: {
              ...Object.fromEntries(new Headers(init?.headers)),
              host,
            },
            ...(typeof init?.body === 'string' && { payload: init.body }),
          });
          return new Response(
            response.statusCode === 204 ? null : response.body,
            {
              status: response.statusCode,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        },
      });
      const act = (
        step: OnboardingStep,
        body: OnboardingAction,
        key?: string,
      ) =>
        client.actOnboardingStep({
          params: { step },
          body,
          ...(key && { identity: key }),
        });
      return {
        worker,
        app,
        client,
        close,
        act,
        withdrawAtOffer(
          route: ProfileRead,
          run: (offer: CoveredOffer) => Promise<void>,
        ) {
          expect(boundary).toBeUndefined();
          boundary = { route, run };
        },
        requestRaw: (url: string) =>
          app.inject({
            url,
            headers: {
              host,
              authorization: 'Bearer ' + bearer.toString('base64url'),
            },
          }),
      };
    },
  };
}

test('an authenticated installation resumes before tokens and keeps checklist revisions across reconnect and Forget', async () => {
  const disk = installation();
  let env = await disk.start();
  const { client, act } = env;
  const anonymous = await env.app.inject({
    url: '/v1/onboarding',
    headers: { host: '127.0.0.1:' + readSettings({}).port },
  });
  expect(anonymous.statusCode).toBe(401);
  const fresh = await client.getOnboarding();
  expect(fresh).toMatchObject({
    selectedSource: null,
    nextStep: 'welcome',
    finishedAt: null,
  });
  expect(fresh.steps.map(({ id }) => id)).toEqual(onboardingStep.options);
  expect(
    fresh.steps.filter(({ applicable }) => !applicable).map(({ id }) => id),
  ).toEqual(['connect-slack', 'important-channels']);
  await expect(
    act('connect-slack', { action: 'select-source', source: 'slack' }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    act('choose-source', { action: 'complete' }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    act('important-channels', { action: 'skip' }),
  ).rejects.toMatchObject({ status: 409 });
  await act('welcome', { action: 'complete' });
  expect(await act('choose-source', { action: 'skip' })).toMatchObject({
    nextStep: 'ai-setup',
    selectedSource: null,
  });
  const selected = await act(
    'choose-source',
    { action: 'select-source', source: 'slack' },
    'chooser',
  );
  expect(selected.nextStep).toBe('connect-slack');
  expect(
    await act(
      'choose-source',
      { action: 'select-source', source: 'slack' },
      'chooser',
    ),
  ).toEqual(selected);
  await expect(
    act('welcome', { action: 'skip' }, 'chooser'),
  ).rejects.toMatchObject({ code: 'idempotency_key_reused' });
  const installed = {
    body: { action: 'visit', step: 'enter-tokens', revision: 0 },
    identity: 'visit-tokens',
  } as const;
  expect(await client.putSlackSetupProgress(installed)).toEqual({
    revision: 1,
    currentStep: 'enter-tokens',
    appCreated: false,
    appInstalled: false,
  });
  await env.close();
  env = await disk.start();
  expect(await env.client.getOnboarding()).toEqual(selected);
  expect(await env.client.getSlackSetupProgress()).toMatchObject({
    revision: 1,
    currentStep: 'enter-tokens',
  });
  const first = await env.client.submitSlackTokens({ body: pair });
  expect(first.outcome).toBe('connected');
  if (first.outcome !== 'connected')
    throw new Error('Expected fixture connection');
  const params = { id: first.source.id };
  expect((await env.client.getOnboarding()).nextStep).toBe('connect-slack');
  await env.worker.conversationFixture({ kind: 'topic-gate', held: true });
  expect((await env.client.getOnboarding()).nextStep).toBe('connect-slack');
  await env.worker.conversationFixture({ kind: 'topic-gate', held: false });
  expect((await env.client.getOnboarding()).nextStep).toBe(
    'important-channels',
  );
  expect(
    (await env.client.listSources()).sources[0]?.health.history.status,
  ).toBe('not-started');
  await env.client.disconnectSource({ params });
  disk.changeSlackIdentity({ ...workspace, slackUserId: 'UOTHER' });
  expect(
    await env.client.submitSlackTokens({
      body: { ...pair, sourceId: params.id },
    }),
  ).toMatchObject({
    outcome: 'needs-attention',
    issue: { code: 'workspace-mismatch' },
  });
  expect(await env.client.getSlackSetupProgress()).toMatchObject({
    revision: 1,
  });
  disk.changeSlackIdentity(workspace);
  expect(
    await env.client.submitSlackTokens({
      body: { ...pair, sourceId: params.id },
    }),
  ).toMatchObject({ outcome: 'connected' });
  await env.client.disconnectSource({ params });
  await env.client.forgetSlackSetup({ params });
  expect(await env.client.putSlackSetupProgress(installed)).toEqual({
    revision: 2,
    currentStep: 'create-app',
    appCreated: false,
    appInstalled: false,
  });
  await expect(
    env.client.putSlackSetupProgress({ ...installed, identity: 'stale' }),
  ).rejects.toMatchObject({ status: 409 });
  expect(await env.client.getOnboarding()).toMatchObject({
    nextStep: 'important-channels',
    selectedSource: 'slack',
  });
  disk.changeSlackIdentity({ ...workspace, slackUserId: 'UOTHER' });
  expect(await env.client.submitSlackTokens({ body: pair })).toMatchObject({
    outcome: 'connected',
    source: { slackUserId: 'UOTHER' },
  });
  expect(await env.client.getSlackSetupProgress()).toMatchObject({
    revision: 2,
    currentStep: 'create-app',
  });
});

test('Finish is separate from Skip, remains atomic and does not reopen after a revisit', async () => {
  const { client, act } = await installation().start();
  await expect(
    act('owned-topics', { action: 'finish' }, 'finish'),
  ).rejects.toMatchObject({ status: 409 });
  expect((await client.getOnboarding()).steps.at(-1)?.status).toBe('pending');
  expect((await client.getOnboarding()).finishedAt).toBeNull();
  await expect(act('ai-setup', { action: 'complete' })).rejects.toMatchObject({
    status: 409,
  });
  expect(await client.getProfile()).toEqual({
    manager: null,
    vips: [],
    team: [],
    importantChannels: [],
    topicsByRelationship: { owner: [], contributor: [], following: [] },
  });
  const topic = await client.createTopic({
    body: { name: 'Launch', relationship: ['owner'] },
  });
  expect((await client.getProfile()).topicsByRelationship.owner).toMatchObject([
    { topicId: topic.id, origin: 'user' },
  ]);
  for (const step of [
    'welcome',
    'choose-source',
    'manager',
    'vips',
    'ai-setup',
    'owned-topics',
  ] as const)
    await act(step, { action: 'skip' });
  expect(await client.getOnboarding()).toMatchObject({
    nextStep: null,
    finishedAt: null,
  });
  const finished = await act('owned-topics', { action: 'finish' }, 'finish');
  expect(finished.finishedAt).toBeGreaterThan(0);
  expect(finished.steps.at(-1)?.status).toBe('skipped');
  const revisit = await act('choose-source', {
    action: 'select-source',
    source: 'slack',
  });
  expect(revisit.nextStep).toBe('connect-slack');
  expect(revisit.finishedAt).toBe(finished.finishedAt);
  expect(await act('owned-topics', { action: 'finish' }, 'finish')).toEqual(
    finished,
  );
  expect((await client.getOnboarding()).finishedAt).toBe(finished.finishedAt);
});

test('authorized profile choices and rankings use committed history, retain removals and rejudge channels and ownership', async () => {
  const disk = installation();
  const time = Date.now() - 120_000;
  const store = new ApplicationDatabase(disk.filename);
  try {
    store.migrate();
    registerSourceChanges(store);
    store.transaction((tx) => {
      writeSlackConnection(tx, sourceId, workspace, time, false);
      lockSourceIdentity(tx, sourceId);
      writeSourceHealth(
        tx,
        sourceId,
        {
          ...initialHealth(time),
          live: { status: 'current', since: time },
          history: {
            status: 'complete',
            period: { from: time, to: time + 100_000 },
          },
        },
        time,
      );
      tx.db
        .insert(slackHistoryRuns)
        .values({
          id: 'fixture-history',
          sourceId,
          from: time,
          to: time + 100_000,
          phase: 'done',
          depth: 1,
          window: time,
          windowTo: time + 100_000,
          discoveryComplete: true,
        })
        .run();
    });
  } finally {
    store.close();
  }
  const env = await disk.start(true);
  const { client, worker } = env;
  for (const [i, id] of ['fast', 'stronger'].entries())
    await client.updateAiProfile({
      params: { id },
      body: {
        name: id,
        model: modelNames[i]!,
        kind: 'language',
        settings: {},
        expectedRevisionId: id + ':1',
        target: { kind: 'remote', endpointId: 'anthropic-default' },
      },
    });
  const credential = await client.createAiCredential({
    body: { name: 'Fixture key', secret: 'not-a-real-provider-key' },
  });
  const endpoint = (await client.listAiEndpoints({})).items[0]!;
  await client.updateAiEndpoint({
    params: { id: endpoint.id },
    body: {
      name: endpoint.name,
      protocol: endpoint.protocol,
      baseAddress: endpoint.baseAddress,
      credentialId: credential.id,
      expectedVersion: endpoint.version,
    },
  });
  await client.testAiEndpoint({ params: { id: endpoint.id } });
  expect(
    (await client.getOnboarding()).steps.find(({ id }) => id === 'ai-setup')
      ?.status,
  ).toBe('completed');
  const ref = (identifier: string) => ({ sourceId, identifier });
  const version = (sequence: number) => ({
    kind: 'snapshot' as const,
    sequence,
  });
  const access = (place: string, visible: boolean, sequence: number) => ({
    place: ref(place),
    viewer: workspace.slackUserId,
    visible,
    sourceVersion: version(sequence),
  });
  const vip = (sequence: number) => ({
    sourceId,
    subject: ref('UALLY'),
    subjectKind: 'account' as const,
    factKey: 'participant-vip',
    sourceVersion: version(sequence),
    visibility: { viewer: workspace.slackUserId },
    assertion: {
      state: 'asserted' as const,
      value: { kind: 'slack-vip' as const, at: time + sequence },
    },
  });
  const message = (
    place: string,
    offset: number,
    author: string,
    mentions: string[],
    parent?: string,
    text = 'Synthetic planning discussion',
  ) => {
    const timestamp = ((time + offset) / 1000).toFixed(6);
    return {
      ...ref(place + '/' + timestamp),
      place: ref(place),
      author: ref(author),
      timestamp,
      link: null,
      sourceTime: time + offset,
      sourceVersion: { kind: 'original' as const },
      ...(parent === undefined ? {} : { parent: ref(parent) }),
      normalizedMarkdown: text,
      markup: {
        text,
        mentions: mentions.map((identifier) => ({
          kind: 'user' as const,
          identifier,
          label: null,
        })),
        links: [],
        references: [],
      },
    };
  };
  const bossPost = message('CPLAN', 1000, 'UBOSS', []);
  const ids = (await worker.conversationFixture({
    kind: 'grouping-inputs',
    accounts: [
      ['UPRIYA', 'Priya'],
      ['UBOSS', 'Manager example'],
      ['UALLY', 'Imported VIP'],
      ['UBOT', 'Build bot'],
    ].map(([id, name]) => ({
      ...ref(id!),
      name: name!,
      link: null,
      sourceVersion: version(1),
      kind: id === 'UBOT' ? 'bot' : 'person',
    })),
    places: ['CPLAN', 'CPRIVATE', 'CSHIFT', 'DM'].map((id) => ({
      ...ref(id),
      type:
        id === 'CPRIVATE' ? 'private-channel' : id === 'DM' ? 'dm' : 'channel',
      name: id,
      link: null,
      sourceVersion: version(1),
    })),
    access: [
      access('CPLAN', true, 1),
      access('CPRIVATE', false, 1),
      access('CSHIFT', true, 1),
      access('DM', true, 1),
    ],
    messages: [
      bossPost,
      message(
        'CPLAN',
        2000,
        'UPRIYA',
        ['UBOSS', 'UBOSS', 'UBOT'],
        bossPost.identifier,
      ),
      message('CPRIVATE', 3000, 'UPRIYA', ['UALLY', 'UBOSS']),
      message(
        'CSHIFT',
        4000,
        'UALLY',
        [],
        undefined,
        'Request: Approve the rollout',
      ),
      message('DM', 5000, 'UBOSS', [], undefined, 'Request: Pick a date'),
    ],
    evidence: [vip(2)],
  })) as string[];
  const limits = {
    deadlineMs: 12_000,
    intervalMs: 70,
    description: 'profile projections',
  };
  const suggestions = await waitFor(async () => {
    const data = await client.getProfileSuggestions();
    return data.people.some(({ name }) => name === 'Manager example')
      ? data
      : undefined;
  }, limits);
  expect(suggestions.people).toEqual([
    {
      participantId: expect.any(String),
      name: 'Manager example',
      score: 1,
      importedVip: false,
    },
  ]);
  expect(suggestions.channels).toMatchObject([{ name: 'CPLAN', score: 1 }]);
  expect(suggestions.topicStarters).toMatchObject([{ name: 'CPLAN' }]);
  expect(suggestions.history).toEqual({
    from: time + 1000,
    to: time + 5000,
    messagesConsidered: 4,
    status: 'complete',
  });
  const manager = suggestions.people[0]!.participantId;
  const vipRow = await waitFor(async () => {
    const row = (await client.getProfile()).vips.find(
      ({ name }) => name === 'Imported VIP',
    );
    return row?.origin === 'source' ? row : undefined;
  }, limits);
  const bot = (await client.listParticipants()).participants.find(
    ({ kind }) => kind === 'bot',
  )!;
  await expect(
    client.putProfileManager({ body: { participantId: bot.id } }),
  ).rejects.toMatchObject({ status: 400 });
  const personSearch = await client.listParticipants({
    query: { picker: 'profile', search: 'manager' },
  });
  expect(personSearch.participants.map(({ id }) => id)).toEqual([manager]);
  const mappingSearch = await client.listTopicMappingOptions({
    query: { kind: 'slack-channel', search: 'cshift' },
  });
  const shift = mappingSearch.options[0]!.target;
  expect(
    await client.listTopicMappingOptions({
      query: { kind: 'slack-channel', search: 'private' },
    }),
  ).toEqual({ options: [], nextCursor: null });

  const row = await waitFor(
    async () => {
      const address = await worker.conversationFixture({
        kind: 'address',
        messageId: ids[3]!,
      });
      return typeof address === 'string' ? address : undefined;
    },
    { ...limits, description: 'the separate channel row' },
  );
  const itemId = 'r-' + row;
  async function judgment(match: (names: string[]) => boolean) {
    return waitFor(
      async (signal) => {
        const detail = await client.getItemAttention({
          params: { id: itemId },
          signal,
        });
        return detail.state === 'set' &&
          match(detail.why.matches.map(({ name }) => name))
          ? detail
          : undefined;
      },
      { ...limits, description: 'the refreshed channel judgment' },
    );
  }
  const initial = await judgment(() => true);
  await client.addImportantPlace({
    params: { placeId: shift.id },
    identity: 'add-channel',
  });
  const elevated = await judgment((names) => names.includes('Important place'));
  expect(elevated.importance).not.toBe(initial.importance);

  await env.act('choose-source', { action: 'select-source', source: 'slack' });
  expect((await client.getOnboarding()).nextStep).toBe('welcome');
  const dm = await waitFor(
    async () => {
      const address = await worker.conversationFixture({
        kind: 'address',
        messageId: ids[4]!,
      });
      return typeof address === 'string' ? 'r-' + address : undefined;
    },
    { ...limits, description: 'the manager DM row' },
  );
  const settledDm = (attention: 'watch' | 'input') =>
    waitFor(
      async (signal) => {
        const detail = await client.getItemAttention({
          params: { id: dm },
          signal,
        });
        return detail.state === 'set' &&
          detail.attention === attention &&
          detail.topAsk
          ? detail
          : undefined;
      },
      { ...limits, description: 'a ' + attention + ' manager DM judgment' },
    );
  expect(
    (await settledDm('watch')).why.matches.map(({ name }) => name),
  ).toContain('A message from a person');
  await client.putProfileManager({
    body: { participantId: manager },
    identity: 'set-boss',
  });
  expect(await settledDm('input')).toMatchObject({
    headline: 'Manager asks you',
    importance: 'high',
  });
  expect(
    (await client.getAttentionTodo()).items.map(({ itemId }) => itemId),
  ).toContain(dm);
  expect((await client.getProfile()).manager).toMatchObject({
    participantId: manager,
    origin: 'user',
  });
  await client.removeProfileVip({
    params: { participantId: vipRow.participantId },
  });
  await worker.conversationFixture({
    kind: 'grouping-inputs',
    evidence: [vip(3)],
    messages: [message('CPLAN', 6000, 'UPRIYA', ['UALLY'])],
  });
  const tied = (await client.getProfileSuggestions()).people;
  expect(tied.map(({ participantId }) => participantId)).toEqual(
    [manager, vipRow.participantId].sort(),
  );
  expect(
    tied.find(({ participantId }) => participantId === vipRow.participantId),
  ).toMatchObject({ score: 1, importedVip: true });
  expect((await client.getProfile()).vips).toMatchObject([
    { participantId: vipRow.participantId, origin: 'user', state: 'removed' },
  ]);

  const managerAccount = (await client.listParticipants()).participants.find(
    ({ id }) => id === manager,
  )!.accounts[0]!;
  await worker.conversationFixture({
    kind: 'grouping-inputs',
    accountAccess: [{ id: managerAccount.id, visible: true, sequence: 2 }],
  });
  const rawAccess = async (visible: boolean) => {
    for (const target of [
      { target: 'account', id: managerAccount.id },
      { target: 'place', id: 'CSHIFT' },
    ] as const) {
      const heads = await worker.conversationFixture({
        kind: 'quiet-profile-access',
        ...target,
        visible,
      });
      expect(heads).toEqual([heads?.[0], heads?.[0]]);
    }
  };
  env.withdrawAtOffer('getProfile', () => rawAccess(false));
  const withoutRawGrants = await env.requestRaw('/v1/profile');
  expect(withoutRawGrants.statusCode).toBe(200);
  expect(withoutRawGrants.json()).toMatchObject({
    manager: null,
    importantChannels: [],
  });
  for (const secret of [
    manager,
    managerAccount.id,
    'Manager example',
    shift.id,
    'CSHIFT',
  ])
    expect(withoutRawGrants.body).not.toContain(secret);
  await rawAccess(true);
  env.withdrawAtOffer('getProfileSuggestions', async ({ body }) => {
    expect(Buffer.from(body!).toString()).toContain(manager);
    await rawAccess(false);
  });
  const suggestionsAfterWithdrawal = await env.requestRaw(
    '/v1/profile/suggestions',
  );
  expect(suggestionsAfterWithdrawal.statusCode).toBe(200);
  for (const secret of [
    manager,
    managerAccount.id,
    'Manager example',
    shift.id,
    'CSHIFT',
  ])
    expect(suggestionsAfterWithdrawal.body).not.toContain(secret);
  await rawAccess(true);

  const ally = (await client.listParticipants()).participants.find(
    ({ id }) => id === vipRow.participantId,
  )!.accounts[0]!;
  await worker.conversationFixture({
    kind: 'grouping-inputs',
    accountAccess: [{ id: ally.id, visible: true, sequence: 2 }],
  });
  const { participants: candidates } = await client.listParticipants({
    query: { picker: 'profile', limit: '50' },
  });
  expect(candidates).toHaveLength(2);
  const [first, backfill] = candidates;
  const hiddenAccount = first!.accounts[0]!.id;
  const picker = '/v1/participants?picker=profile&limit=1';
  for (const raw of [true, false]) {
    const original = await env.requestRaw(picker);
    expect(original.statusCode).toBe(200);
    const { nextCursor } = original.json();
    expect(typeof nextCursor).toBe('string');
    expect(original.json().participants).toMatchObject([{ id: first!.id }]);
    let withdrew = false;
    const changeAccess = async (visible: boolean) => {
      if (raw) {
        const heads = await worker.conversationFixture({
          kind: 'quiet-profile-access',
          target: 'account',
          id: hiddenAccount,
          visible,
        });
        expect(heads).toEqual([heads![0], heads![0]]);
      } else {
        await worker.conversationFixture({
          kind: 'grouping-inputs',
          accountAccess: [
            { id: hiddenAccount, visible, sequence: visible ? 4 : 3 },
          ],
        });
      }
    };
    env.withdrawAtOffer('listParticipants', async ({ page }) => {
      expect(page?.nextCursor).toBe(first!.id);
      await changeAccess(false);
      withdrew = true;
    });
    const admitted = await env.requestRaw(picker);
    expect(withdrew).toBe(true);
    expect(admitted.statusCode).toBe(200);
    expect(admitted.json()).toMatchObject({
      participants: [{ id: backfill!.id }],
      nextCursor: null,
    });
    for (const secret of [nextCursor, first!.id, first!.name, hiddenAccount])
      expect(admitted.body).not.toContain(secret);
    await changeAccess(true);
  }
  env.withdrawAtOffer('getProfile', async () => {
    await worker.conversationFixture({
      kind: 'grouping-inputs',
      access: [access('CSHIFT', false, 3)],
      accountAccess: [{ id: ally.id, visible: false, sequence: 5 }],
    });
  });
  const hidden = await client.getProfile();
  expect(hidden.importantChannels).toEqual([]);
  expect(hidden.vips).toEqual([]);
  expect(
    (await client.getProfileSuggestions()).people.map(
      ({ participantId }) => participantId,
    ),
  ).toEqual([manager]);
  await expect(
    client.removeProfileVip({
      params: { participantId: vipRow.participantId },
    }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    client.removeImportantPlace({ params: { placeId: shift.id } }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    client.addImportantPlace({
      params: { placeId: shift.id },
      identity: 'add-channel',
    }),
  ).rejects.toMatchObject({ status: 404 });
  await worker.conversationFixture({
    kind: 'grouping-inputs',
    access: [access('CSHIFT', true, 4)],
    accountAccess: [{ id: ally.id, visible: true, sequence: 6 }],
  });
  expect((await client.getProfile()).importantChannels).toMatchObject([
    { placeId: shift.id, origin: 'user' },
  ]);
  expect((await client.getProfile()).vips).toMatchObject([
    { name: 'Imported VIP', state: 'removed' },
  ]);
  await client.removeImportantPlace({ params: { placeId: shift.id } });
  expect(
    (await judgment((names) => !names.includes('Important place'))).importance,
  ).toBe(initial.importance);
  const topic = await client.createTopic({
    body: {
      name: 'Launch',
      description: 'Launch decisions',
      relationship: ['owner'],
    },
  });
  const mapping = await client.addTopicMapping({
    params: { topicId: topic.id },
    body: { revision: topic.revision, target: shift },
  });
  expect(
    await judgment(
      (names) =>
        names.includes('Something you own') &&
        names.includes('Your decision on something you own'),
    ),
  ).toMatchObject({ attention: 'input', importance: 'high' });
  await client.updateTopic({
    params: { topicId: topic.id },
    body: { revision: mapping.revision, relationship: ['following'] },
  });
  await judgment((names) => !names.includes('Something you own'));
  const memberships = await client.listConversationTopics({
    params: { address: row },
  });
  expect(memberships.decisions).toMatchObject([
    { topicId: topic.id, belongs: true },
  ]);
  await client.disconnectSource({ params: { id: sourceId } });
  await expect(
    client.forgetSlackSetup({ params: { id: sourceId } }),
  ).rejects.toMatchObject({ status: 409 });
}, 50_000);
