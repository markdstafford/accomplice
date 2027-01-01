import { ApiError } from '@accomplice/sdk';
import Sqlite from 'better-sqlite3';
import { ApplicationDatabase, openCommittedReader } from '@accomplice/store';
import {
  currentConversationBinding,
  currentConversationHistoryImport,
  currentConversationPage,
  currentConversationPublication,
} from '@accomplice/conversations';
import {
  readViewHandoff,
  viewOwner,
  viewsBuilt,
  viewSettled,
} from '@accomplice/views';
import { lockSourceIdentity } from '@accomplice/sources';
import { requiredUserScopes, slackTime } from '@accomplice/source-slack';
import { expect, onTestFailed, test, vi } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import { waitFor } from '../wait-for.test-support.js';
import { outcomeWalkthrough } from './source-outcome.test-support.js';
import {
  pair,
  fixture,
  tokens,
  route,
  connected,
  coordinatorWait,
  fixtureState,
  launchHistory,
  syntheticHistory,
} from './sources.test-support.js';

test('strict guarded routes, staged setup, safe receipt replay, and guarded forgetting', async () => {
  const f = await fixture();
  const client = await f.restart();
  expect(
    await client.request(
      '/v1/sources/slack/setup',
      'GET',
      undefined,
      '',
      false,
    ),
  ).toMatchObject({ status: 401 });
  expect(await client.request('/v1/sources/slack/setup')).toMatchObject({
    status: 200,
    body: { manifest: expect.stringContaining('socket_mode_enabled: true') },
  });
  expect(
    await client.request(tokens, 'POST', { ...pair, extra: pair.userToken }),
  ).toMatchObject({ status: 400 });
  expect(await client.request(tokens, 'POST', pair, '')).toMatchObject({
    status: 400,
  });
  expect(
    await client.request(tokens, 'POST', {
      userToken: pair.appToken,
      appToken: pair.userToken,
    }),
  ).toMatchObject({
    status: 200,
    body: { outcome: 'needs-attention', issue: { code: 'wrong-token-type' } },
  });
  expect(f.slack.calls).toEqual([]);
  f.slack.state.scopes = requiredUserScopes
    .filter((scope) => scope !== 'search:read')
    .join(',');
  expect(await client.request(tokens, 'POST', pair, 'missing')).toMatchObject({
    status: 200,
    body: {
      outcome: 'needs-attention',
      issue: { code: 'missing-scopes', missingScopes: ['search:read'] },
    },
  });
  expect(await client.list()).toEqual([]);
  expect(f.slots.writes).toBe(0);
  f.slack.state.scopes = requiredUserScopes.join(',');
  const created = await client.request(tokens, 'POST', pair, 'setup');
  const saved = connected(created.body);
  expect(saved).toMatchObject({
    lastValidatedAt: f.now(),
    workspaceName: 'Acme',
    slackUserDisplayName: 'Priya',
    health: {
      live: { status: 'not-started' },
      history: { status: 'not-started' },
    },
  });
  const calls = f.slack.calls.length;
  expect(await client.request(tokens, 'POST', pair, 'setup')).toEqual(created);
  expect(f.slack.calls).toHaveLength(calls);
  expect(f.slots.writes).toBe(2);
  expect(
    await client.request(tokens, 'POST', f.otherPair, 'setup'),
  ).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_key_reused' } },
  });
  expect(await client.request(tokens, 'POST', pair)).toMatchObject({
    status: 409,
    body: { error: { code: 'slack_source_exists' } },
  });
  expect(
    await client.request(route(saved.id, 'forget-setup'), 'POST'),
  ).toMatchObject({ status: 409 });
  const privateName = 'slack-private.' + saved.id + '.user';
  expect(await client.request('/v1/secrets/' + privateName)).toMatchObject({
    status: 403,
  });
  expect(
    await client.request('/v1/secrets/' + privateName, 'PUT', {
      value: pair.userToken,
    }),
  ).toMatchObject({ status: 403 });
  f.slots.failDelete = true;
  expect(
    await client.request(route(saved.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 204 });
  await client.secrets.collect();
  expect(f.slots.values.size).toBe(2);
  expect((await client.list())[0]).toMatchObject({
    id: saved.id,
    status: 'disconnected',
    canForgetSetup: true,
    lastValidatedAt: saved.lastValidatedAt,
  });
  f.slack.state.userId = 'UOTHER';
  expect(
    await client.request(tokens, 'POST', { ...pair, sourceId: saved.id }),
  ).toMatchObject({
    status: 200,
    body: { issue: { code: 'workspace-mismatch' } },
  });
  const forgotten = await client.request(
    route(saved.id, 'forget-setup'),
    'POST',
    undefined,
    'forget',
  );
  expect(forgotten.status).toBe(204);
  expect(await client.list()).toEqual([]);
  const second = connected(
    (await client.request(tokens, 'POST', f.otherPair)).body,
  );
  expect(second.id).not.toBe(saved.id);
  expect(second.slackUserId).toBe('UOTHER');
  expect(
    await client.request(
      route(saved.id, 'forget-setup'),
      'POST',
      undefined,
      'forget',
    ),
  ).toEqual(forgotten);
  expect(
    await client.request(route(saved.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 404 });
  expect(
    await client.request(tokens, 'POST', { ...pair, sourceId: saved.id }),
  ).toMatchObject({ status: 404 });
  expect((await client.list())[0]?.id).toBe(second.id);
  await client.stop();

  f.slots.failDelete = false;
  const resumed = await f.restart({ start: false });
  await resumed.secrets.collect();
  expect([...f.slots.values.values()].sort()).toEqual(
    Object.values(f.otherPair).sort(),
  );
  await f.inspect();
}, 20_000);

test('checks preserve coverage and distinguish rate delay, transient failures, revocation, and recovery across restart', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  const check = route(first.id, 'recheck');
  f.clock(600);
  f.slack.state.limited = true;
  const limited = await client.request(check, 'POST', undefined, 'rate');
  expect(limited).toMatchObject({
    body: {
      source: {
        health: {
          live: first.health.live,
          history: first.health.history,
          rateLimitDelay: { retryAt: f.now() + 30_000 },
        },
        lastValidatedAt: first.lastValidatedAt,
        canReplaceCredentials: false,
      },
    },
  });
  expect(
    await client.request(tokens, 'POST', {
      ...f.otherPair,
      sourceId: first.id,
    }),
  ).toMatchObject({ status: 409 });
  const callCount = f.slack.calls.length;
  await client.stop();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  client = await f.restart({ collect: false });
  expect(await client.request(check, 'POST', undefined, 'rate')).toEqual(
    limited,
  );
  expect(await client.request(check, 'POST', undefined, 'suppressed')).toEqual(
    limited,
  );
  expect(f.slack.calls).toHaveLength(callCount);

  f.slack.state.limited = false;
  f.slack.state.userError = 'invalid_auth';
  f.clock(30_000);
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"needs-attention"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  let saved = (await client.list())[0]!;
  expect(saved).toMatchObject({
    canReplaceCredentials: true,
    lastValidatedAt: f.now(),
    health: {
      accessIssue: { code: 'token-revoked' },
      live: { status: 'needs-attention', reason: 'access expired' },
      history: first.health.history,
      rateLimitDelay: null,
    },
  });
  f.clock(42);
  f.slack.state.down = true;
  const transient = await client.request(check, 'POST');
  expect(transient).toMatchObject({
    body: {
      source: {
        lastValidatedAt: saved.lastValidatedAt,
        health: {
          live: saved.health.live,
          history: saved.health.history,
          accessIssue: saved.health.accessIssue,
          validationNotice: { code: 'slack-unreachable' },
        },
      },
    },
  });
  f.slack.state.down = false;
  f.slack.state.userError = undefined;
  f.clock(15_000);
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"verified"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  saved = (await client.list())[0]!;
  expect(saved).toMatchObject({
    canReplaceCredentials: false,
    lastValidatedAt: f.now(),
    health: {
      live: first.health.live,
      history: first.health.history,
      accessIssue: null,
      validationNotice: null,
      rateLimitDelay: null,
    },
  });
  await f.inspect();
});

test('half-stage failure leaves the old pair active; an uncertain reply replays without staging again', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.userError = 'token_revoked';
  f.clock(100);
  await client.request(route(first.id, 'recheck'), 'POST');
  f.slack.state.userError = undefined;
  f.slack.state.appId = 'ANEWAPP';
  const before = await client.list();
  const refs = (await client.database.slackState(f.now()))!.version;
  f.slots.failWrite = 4;
  const replace = { ...f.otherPair, sourceId: first.id };
  expect(
    await client.request(tokens, 'POST', replace, 'replace'),
  ).toMatchObject({ status: 503 });
  expect(await client.list()).toEqual(before);
  expect((await client.database.slackState(f.now()))!.version).toEqual(refs);
  await client.secrets.collect();
  expect(f.slots.values.size).toBe(2);
  f.clock(100);
  const result = await client.request(tokens, 'POST', replace, 'replace');
  expect(connected(result.body)).toMatchObject({
    id: first.id,
    createdAt: first.createdAt,
    workspaceId: first.workspaceId,
    slackUserId: first.slackUserId,
    appId: 'ANEWAPP',
    lastValidatedAt: f.now(),
    canReplaceCredentials: false,
  });
  const writes = f.slots.writes;
  const calls = f.slack.calls.length;
  await client.stop();
  const resumed = await f.restart({ start: false });
  expect(await resumed.request(tokens, 'POST', replace, 'replace')).toEqual(
    result,
  );
  expect(f.slots.writes).toBe(writes);
  expect(f.slack.calls).toHaveLength(calls);
  await f.inspect();
});

test('offline boot retries with no timestamp change; Keychain read errors are not access issues', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  await client.stop();
  f.clock(1000);
  f.slack.state.down = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  client = await f.restart({ collect: false });
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"startup"') &&
            event.includes('"outcome":"check-deferred"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  expect((await client.list())[0]).toMatchObject({
    lastValidatedAt: first.lastValidatedAt,
    health: {
      accessIssue: null,
      validationNotice: { code: 'slack-unreachable' },
    },
  });
  f.slack.state.down = false;
  f.clock(15_000);
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(
    () =>
      expect(
        f.events.some(
          (event) =>
            event.includes('"trigger":"retry"') &&
            event.includes('"outcome":"verified"'),
        ),
      ).toBe(true),
    coordinatorWait,
  );
  const [recovered] = await client.list();
  expect(recovered?.health.validationNotice).toBeNull();
  f.slots.failRead = true;
  const check = route(first.id, 'recheck');
  expect(await client.request(check, 'POST', undefined, 'read')).toMatchObject({
    status: 503,
  });
  expect((await client.list())[0]).toEqual(recovered);
  f.slots.failRead = false;
  f.clock(100);
  expect(await client.request(check, 'POST', undefined, 'read')).toMatchObject({
    status: 200,
    body: { source: { lastValidatedAt: f.now() } },
  });
  await f.inspect();
});

test('reservations serialize conflicting retries and disconnect discards stale checks; ingestion lock is permanent', async () => {
  const f = await fixture();
  let client = await f.restart({ start: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  let begin!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    begin = resolve;
  });
  f.slack.state.beforeAuth = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      begin();
    });
  const check = route(first.id, 'recheck');
  const slow = client.request(check, 'POST', undefined, 'same');
  await entered;
  expect(await client.request(check, 'POST', undefined, 'same')).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_in_progress' } },
  });
  expect(
    await client.request(
      route(first.id, 'disconnect'),
      'POST',
      undefined,
      'same',
    ),
  ).toMatchObject({
    status: 409,
    body: { error: { code: 'idempotency_key_reused' } },
  });
  const disconnecting = client.request(route(first.id, 'disconnect'), 'POST');
  f.slack.state.beforeAuth = undefined;
  release();
  expect((await slow).status).toBe(200);
  expect((await disconnecting).status).toBe(204);
  expect((await client.list())[0]?.status).toBe('disconnected');
  await client.stop();
  client = await f.restart({ start: false });
  connected(
    (await client.request(tokens, 'POST', { ...pair, sourceId: first.id }))
      .body,
  );
  await client.stop();

  const store = new ApplicationDatabase(f.filename);
  try {
    expect(store.transaction((tx) => lockSourceIdentity(tx, first.id))).toBe(
      true,
    );
    expect(store.transaction((tx) => lockSourceIdentity(tx, 'stale'))).toBe(
      false,
    );
  } finally {
    store.close();
  }
  client = await f.restart({ start: false });
  expect(
    await client.request(route(first.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 204 });
  expect((await client.list())[0]?.canForgetSetup).toBe(false);
  expect(
    await client.request(route(first.id, 'forget-setup'), 'POST'),
  ).toMatchObject({ status: 409 });
  const db = new Sqlite(f.filename, { readonly: true });
  try {
    expect(db.prepare('SELECT identity_locked FROM sources').get()).toEqual({
      identity_locked: 1,
    });
  } finally {
    db.close();
  }
  await f.inspect();
});

test('candidate rate limits suppress new attempts, never schedule unsaved work, and honor fallback deadlines', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  f.slack.state.limited = true;
  f.slack.state.retryAfter = 'invalid';
  const deferred = await client.request(tokens, 'POST', pair, 'slow');
  expect(deferred).toMatchObject({
    status: 200,
    body: {
      outcome: 'check-deferred',
      notice: { code: 'slack-unreachable', retryAt: f.now() + 15_000 },
    },
  });
  expect(await client.request(tokens, 'POST', pair)).toEqual(deferred);
  expect(f.slack.calls).toHaveLength(1);
  expect(f.slots.writes).toBe(0);
  expect(await client.list()).toEqual([]);
  f.clock(15_000);
  expect(await client.request(tokens, 'POST', pair, 'slow')).toEqual(deferred);
  expect(f.slack.calls).toHaveLength(1);
  f.slack.state.limited = false;
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.limited = true;
  const saved = await client.request(route(first.id, 'recheck'), 'POST');
  expect(saved).toMatchObject({
    status: 200,
    body: {
      source: {
        lastValidatedAt: first.lastValidatedAt,
        health: { rateLimitDelay: { retryAt: f.now() + 15_000 } },
      },
    },
  });
});

test('draining cancels the network and publishes neither stale health nor a receipt', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  let begin!: () => void;
  const entered = new Promise<void>((resolve) => {
    begin = resolve;
  });
  f.slack.state.beforeAuth = (signal) =>
    new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
      begin();
    });
  const check = route(first.id, 'recheck');
  const pending = client.request(check, 'POST', undefined, 'draining');
  await entered;
  client.sources.beginDrain();
  expect(await pending).toMatchObject({ status: 503 });
  expect((await client.list())[0]).toEqual(first);
  const store = new Sqlite(f.filename, { readonly: true });
  try {
    expect(
      store
        .prepare('SELECT 1 FROM action_requests WHERE identity = ?')
        .get('draining'),
    ).toBeUndefined();
  } finally {
    store.close();
  }
});

test('an invalid second activation rolls the writer back even after binding the first slot', async () => {
  const f = await fixture();
  const client = await f.restart({ start: false, collect: false });
  const first = connected((await client.request(tokens, 'POST', pair)).body);
  f.slack.state.userError = 'token_revoked';
  await client.request(route(first.id, 'recheck'), 'POST');
  const prior = await client.database.slackState(f.now());
  const [stage] = await client.database.reserveSecretPair();
  await f.slots.set(stage, f.otherPair.userToken);
  await expect(
    client.database.commitSource({
      action: {
        identity: 'failed-activation',
        route: 'submitSlackTokens',
        requestHash: 'fixture',
      },
      now: f.now() + 100,
      effect: {
        kind: 'candidate',
        target: first.id,
        id: first.id,
        slots: [stage, 'keychain-unreserved-fixture'],
        check: {
          outcome: 'verified',
          identity: {
            appId: 'ANEWAPP',
            grantedScopes: first.grantedScopes,
            slackUserDisplayName: first.slackUserDisplayName,
            slackUserId: first.slackUserId,
            workspaceDomain: first.workspaceDomain,
            workspaceId: first.workspaceId,
            workspaceName: first.workspaceName,
          },
        },
      },
    }),
  ).rejects.toThrow('Invalid worker result');
  expect(await client.database.slackState(f.now())).toEqual(prior);
  expect(
    await client.database.lookupSourceAction({
      identity: 'failed-activation',
      route: 'submitSlackTokens',
      requestHash: 'fixture',
    }),
  ).toEqual({ state: 'new' });
  await client.secrets.collect();
  expect([...f.slots.values.values()].sort()).toEqual(
    Object.values(pair).sort(),
  );
  await f.inspect();
});

test('browse and setup stay usable during a held history import page', async () => {
  const f = await fixture(true);
  f.slack.history.workspace = syntheticHistory();
  const client = await launchHistory(f, true);
  connected((await client.request(tokens, 'POST', pair)).body);
  await waitFor(() => client.held, fixtureState('the held history page'));
  expect((await client.list())[0]?.health.history).toMatchObject({
    status: 'loading',
    total: 12,
    completed: 0,
  });
  // Probe the real browse snapshot and setup routes while background
  // history work still owns a live page and its durable checkpoint.
  const snapshot = await waitFor(
    async () => {
      try {
        return await client.sdk.getViewSnapshot({
          params: { viewId: 'local-all' },
          signal: AbortSignal.timeout(5_000),
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'view_catching_up')
          return;
        throw error;
      }
    },
    {
      ...fixtureState('authorized Browse prefix during a held history page'),
      deadlineMs: 5_000,
    },
  );
  expect(snapshot.items.length).toBeGreaterThan(0);
  expect(snapshot.catchingUp).toBe(true);
  const boundedRead = () => ({ signal: AbortSignal.timeout(5_000) });
  const [health, onboarding, directory, configuration] = await Promise.all([
    client.sdk.health(boundedRead()),
    client.sdk.getOnboarding(boundedRead()),
    client.sdk.listViews(boundedRead()),
    client.sdk.getAiConfiguration(boundedRead()),
  ]);
  expect(health).toMatchObject({ status: 'ready', database: 'ok' });
  expect(onboarding.steps.length).toBeGreaterThan(0);
  expect(directory.views.some(({ key }) => key === 'all')).toBe(true);
  expect(
    await client.sdk.updateAiConfiguration({
      ...boundedRead(),
      body: { enabled: false, expectedVersion: configuration.version },
    }),
  ).toMatchObject({ enabled: false, version: configuration.version + 1 });
  expect((await client.list())[0]?.health.history.status).toBe('loading');
  await client.stop();
});

test.each([false, true])(
  'directory waits after a saved attention judgment (importing=%s)',
  async (importing) => {
    const f = await fixture(true);
    const placeId = 'CWAIT';
    const sourceTime = f.now() - 60_000;
    const timestamp = slackTime(sourceTime);
    const text = 'Check the draft';
    f.slack.history.override = (method, form) => {
      if (method === 'users.conversations')
        return {
          body: {
            ok: true,
            channels: form.get('types')?.includes('public_channel')
              ? [
                  {
                    id: placeId,
                    name: 'fixture-room',
                    is_channel: true,
                    is_member: true,
                  },
                ]
              : [],
            response_metadata: { next_cursor: '' },
          },
        };
      if (method === 'conversations.history')
        return {
          body: {
            ok: true,
            messages:
              form.get('cursor') === 'P2'
                ? []
                : [{ ts: timestamp, text, user: 'UWRITER' }],
            has_more: form.get('cursor') !== 'P2',
            response_metadata: {
              next_cursor:
                form.get('cursor') === 'P2'
                  ? ''
                  : form.get('cursor') === 'P1'
                    ? 'P2'
                    : 'P1',
            },
          },
        };
    };
    const historyHeld = Promise.withResolvers<void>();
    const releaseHistory = Promise.withResolvers<void>();
    const pageSaved = Promise.withResolvers<void>();
    const judgment = Promise.withResolvers<void>();
    const parked = Promise.withResolvers<void>();
    const capacity = importing ? 16 : 1;
    const waiting = new Set<object>();
    const admissions: string[] = [];
    const jobOutcomes: string[] = [];
    let historyRequests = 0;
    let historyCommits = 0;
    let phase = 'source setup';
    onTestFailed(() => {
      console.error('Judgment wait fixture:', phase, {
        jobs: jobOutcomes,
        history: f.slack.historyCalls.map(({ method }) => method),
      });
    });
    let requests: Promise<unknown>[] = [];
    const client = await f.restart({
      views: true,
      history: importing,
      afterRead: async (request) => {
        if (request.method !== 'conversations.history') return;
        if (++historyRequests < 3) return;
        historyHeld.resolve();
        await releaseHistory.promise;
      },
      onHistoryCommit(event) {
        if (
          event.code === 'page-committed' &&
          event.method === 'conversations.history' &&
          ++historyCommits === 3
        ) {
          admissions.push('page');
          pageSaved.resolve();
        }
      },
      onJobEvent(event) {
        if (event.type?.startsWith('attention.'))
          jobOutcomes.push(event.outcome);
        if (
          event.type === 'attention.judge' &&
          event.outcome === 'formal-setup'
        )
          judgment.resolve();
      },
      rest: {
        // Drive progress with the history and reconciliation gates, not wall
        // time. The transport's unit tests exercise expiry separately.
        clock: {
          now: () => 0,
          schedule: () => () => {},
        },
        trace(event, reply) {
          if (event.kind === 'waiting') {
            expect(reply.raw.headersSent).toBe(false);
            waiting.add(reply);
            if (waiting.size === capacity) parked.resolve();
          } else admissions.push('read');
        },
      },
    });
    const reader = openCommittedReader(f.filename);
    try {
      const source = connected(
        (await client.request(tokens, 'POST', pair)).body,
      );
      phase = 'held history page';
      if (importing)
        await waitFor(
          () => historyHeld.promise.then(() => true),
          fixtureState(phase),
        );
      phase = 'initial settlement';
      const prefix = importing
        ? await waitFor(
            () =>
              reader.readCommitted((db) => {
                const binding = currentConversationBinding(db);
                return (
                  binding &&
                  currentConversationPage(db, binding, '', 1)[0]?.address
                );
              }),
            fixtureState('a published history prefix'),
          )
        : undefined;
      await waitFor(
        () =>
          reader.readCommitted((db) => viewSettled(db, viewOwner)) || undefined,
        fixtureState('built views settled before the judgment'),
      );
      await client.database.conversationFixture({
        kind: 'view-reconcile',
        held: true,
      });
      if (prefix) {
        await client.database.conversationFixture({
          kind: 'judge-attention',
          address: prefix,
        });
      } else {
        const place = { sourceId: source.id, identifier: placeId };
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        await client.database.conversationFixture({
          kind: 'grouping-inputs',
          places: [
            {
              ...place,
              name: 'fixture-room',
              type: 'channel',
              link: null,
              sourceVersion,
            },
          ],
          access: [
            { place, viewer: source.slackUserId, visible: true, sourceVersion },
          ],
          messages: [
            {
              sourceId: source.id,
              identifier: placeId + '/' + timestamp,
              place,
              timestamp,
              sourceTime,
              author: { sourceId: source.id, identifier: 'UWRITER' },
              link: null,
              normalizedMarkdown: text,
              markup: { text, mentions: [], links: [], references: [] },
              sourceVersion: { kind: 'original', observation: 1 },
            },
          ],
        });
      }
      phase = 'saved formal judgment';
      await waitFor(
        () => judgment.promise.then(() => true),
        fixtureState(phase),
      );
      expect(
        reader.readCommitted((db) => ({
          built: viewsBuilt(db, viewOwner),
          settled: viewSettled(db, viewOwner),
          handoff: readViewHandoff(db, currentConversationPublication),
          importing: currentConversationHistoryImport(db),
        })),
      ).toEqual({ built: true, settled: false, handoff: undefined, importing });

      const turns = vi.spyOn(client.permit!, 'run');
      phase = 'parked reads';
      const reads = Array.from({ length: capacity }, () =>
        client.request('/v1/views'),
      );
      requests = reads;
      const early = await Promise.race([
        parked.promise,
        ...reads.map((read) =>
          read.then(({ status, body }) => ({
            status,
            ...(status !== 200 && { body }),
          })),
        ),
      ]);
      expect(early).toBeUndefined(); // A base-service 503 wins this race instead.
      expect(turns).toHaveBeenCalledTimes(capacity);
      if (importing) {
        phase = 'import commit';
        releaseHistory.resolve();
        await waitFor(
          () => pageSaved.promise.then(() => true),
          fixtureState(phase),
        );
        expect(turns).toHaveBeenCalledTimes(capacity);
        expect(admissions).toEqual(['page']);
      }
      phase = 'reconciled reads';
      await client.database.conversationFixture({
        kind: 'view-reconcile',
        held: false,
      });
      for (const response of await Promise.all(reads))
        expect(response).toMatchObject({
          status: 200,
          body: {
            views: expect.arrayContaining([
              expect.objectContaining({
                key: 'all',
                counts: expect.objectContaining({ total: 1 }),
              }),
            ]),
          },
        });
      expect(admissions).toEqual([
        ...(importing ? ['page'] : []),
        ...Array.from({ length: capacity }, () => 'read'),
      ]);
    } finally {
      releaseHistory.resolve();
      reader.close();
      await client.stop();
      await Promise.allSettled(requests);
    }
  },
);

test('configured lifecycle and asks park during a source hold and each resume once', async () => {
  let evidenceCalls = 0;
  let askCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Rollout',
              },
            ],
          },
    undefined,
    () => {
      evidenceCalls++;
      return { verdict: 'unsettled', witnesses: [], reason: 'Still open' };
    },
    undefined,
    undefined,
    [],
    () => {
      askCalls++;
      return { outstanding: [], handled: [] };
    },
  );
  await w.places([['CPARK', 'channel']]);
  const root = w.post('CPARK', 0, 'Can we limit the rollout?');
  await w.send({ messages: [root] });
  await w.advanceWork(61_100);
  await w.wait(
    'the configured model evaluated both recipes',
    () => (evidenceCalls > 0 && askCalls > 0) || undefined,
  );
  const modelCalls = [evidenceCalls, askCalls];

  await w.holdTopics(true);
  await w.send({
    messages: [
      w.post('CPARK', 200, 'What about five customers?', { parent: root }),
    ],
  });
  await w.advanceWork(20_000);
  const parked = () =>
    w.rows<{ key: string; blocker: string; claims: number; state: string }>(`
    SELECT j.key, j.blocked_reason AS blocker, j.state, count(a.id) AS claims
    FROM jobs j LEFT JOIN job_attempts a ON a.job_id = j.id
    WHERE j.type IN ('lifecycle.evidence', 'attention.asks.generate')
    GROUP BY j.id ORDER BY j.id
  `);
  await w.wait(
    'both jobs parked on the source',
    () =>
      parked().filter(({ state }) => state === 'blocked').length === 2 ||
      undefined,
  );
  const before = parked();
  expect(before.filter(({ state }) => state === 'blocked')).toEqual([
    expect.objectContaining({
      blocker: expect.stringContaining('held:'),
      claims: 1,
    }),
    expect.objectContaining({
      blocker: expect.stringContaining('held:'),
      claims: 1,
    }),
  ]);
  await w.advanceWork(30_000);
  expect(parked()).toEqual(before);
  expect([evidenceCalls, askCalls]).toEqual(modelCalls);
  await w.holdTopics(false);
  await w.advanceWork(15_000);
  await w.wait(
    'both model recipes resumed once',
    () =>
      (evidenceCalls === modelCalls[0]! + 1 &&
        askCalls === modelCalls[1]! + 1) ||
      undefined,
  );
  await w.advanceWork(30_000);
  expect([evidenceCalls, askCalls]).toEqual(
    modelCalls.map((count) => count + 1),
  );
});
