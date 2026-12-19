import { slackTime } from '@accomplice/source-slack';
import { expect, test, vi } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  route,
  connected,
  query,
  historyTestTimeoutMs,
  fixtureState,
  waitForHistory,
} from './sources.test-support.js';

test('repeated invalid cursors exhaust the exact page; source restrictions and operational gaps persist across restart', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(2);
  let firstWindow: string | null = null;
  f.slack.history.override = (method, form) => {
    if (method !== 'conversations.history') return;
    firstWindow ??= form.get('oldest');
    if (form.get('oldest') !== firstWindow) return;
    if (form.get('channel') === 'C0')
      return { body: { ok: false, error: 'retention_policy' } };
    if (form.get('channel') === 'G1' && form.get('cursor') === 'P3')
      return { body: { ok: false, error: 'invalid_cursor' } };
  };
  const client = await f.restart({ history: true });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  const state = (await waitForHistory(client.list, saved.id, 20_000)).health
    .history;
  expect(state).toMatchObject({
    status: 'limited',
    limits: [
      {
        description:
          'Accomplice could not finish reading this history after retrying.',
      },
      { description: 'Slack does not provide this history.' },
    ],
  });
  const [failed] = query<{
    cursor: string;
    generation: number;
    resets: number;
    job_id: number;
    state: string;
  }>(
    f.filename,
    "SELECT p.cursor,p.generation,p.resets,p.job_id,j.state FROM slack_history_page p JOIN jobs j ON j.id=p.job_id WHERE p.phase='history' AND p.state='limited' AND p.place_id='G1'",
  );
  expect(failed).toMatchObject({ cursor: 'P3', resets: 1, state: 'dead' });
  expect(
    query(
      f.filename,
      'SELECT count(*) AS count FROM job_attempts WHERE job_id=?',
      failed!.job_id,
    ),
  ).toEqual([{ count: 5 }]);
  expect(
    query(
      f.filename,
      "SELECT count(*) AS count FROM slack_history_page WHERE phase='history' AND state='covered'",
    ),
  ).toEqual([{ count: 58 }]);
  await client.stop();
  const count = f.slack.historyCalls.length;
  const restarted = await f.restart({ history: true });
  expect((await restarted.list())[0]?.health.history).toEqual(state);
  expect(f.slack.historyCalls).toHaveLength(count);
}, 30_000);

test.each([false, true])(
  'discovery exhaustion freezes only successfully returned pages (partial=%s)',
  async (partial) => {
    const f = await fixture(true);
    const workspace = (f.slack.history.workspace = syntheticHistory());
    // With partial discovery the first four places are committed before a malformed page.
    f.slack.history.override = (method, form) =>
      method === 'users.conversations' && (!partial || !!form.get('cursor'))
        ? { body: { ok: true, channels: [{ id: 'not valid' }] } }
        : undefined;
    const client = await f.restart({ history: true });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    const finished = await waitForHistory(client.list, saved.id);
    expect(finished.health.history).toMatchObject({
      status: 'limited',
      limits: [
        {
          description:
            'Accomplice could not finish reading this history after retrying.',
        },
      ],
    });
    expect(
      query(f.filename, 'SELECT count(*) AS count FROM slack_history_place'),
    ).toEqual([{ count: partial ? 4 : 0 }]);
    expect(
      query(
        f.filename,
        'SELECT discovery_complete FROM slack_history_run WHERE source_id=?',
        saved.id,
      ),
    ).toEqual([{ discovery_complete: 0 }]);
    expect(workspace.places.length).toBeGreaterThan(4);
  },
  historyTestTimeoutMs,
);

test('aborts publication across disconnect and resumes the same checkpoint on reconnect', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  const gate = Promise.withResolvers<void>();
  let first = true;
  let entered = false;
  const client = await f.restart({
    history: true,
    async afterRead(request) {
      if (!first || request.method !== 'conversations.history') return;
      first = false;
      entered = true;
      await gate.promise;
    },
  });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  try {
    await waitFor(
      () => entered || undefined,
      fixtureState('a history request to enter the gate'),
    );
    await client.request(route(saved.id, 'disconnect'), 'POST');
  } finally {
    gate.resolve();
  }
  await vi.waitFor(
    () => {
      const states = query(
        f.filename,
        `SELECT j.state FROM jobs j JOIN slack_history_page p ON p.job_id=j.id WHERE p.phase='history'`,
      );
      expect(states).toEqual([{ state: 'blocked' }]);
    },
    { timeout: 5000, interval: 100 },
  );
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM source_messages'),
  ).toEqual([{ count: 0 }]);
  const [checkpoint] = query(
    f.filename,
    "SELECT id,cursor FROM slack_history_page WHERE phase='history'",
  );
  expect(checkpoint).toMatchObject({ cursor: '' });
  expect((await client.list())[0]).toMatchObject({
    status: 'disconnected',
    canForgetSetup: false,
  });
  const resumed = connected(
    (
      await client.request(tokens, 'POST', {
        ...f.otherPair,
        sourceId: saved.id,
      })
    ).body,
  );
  expect(resumed.id).toBe(saved.id);
  expect(
    (await waitForHistory(client.list, saved.id, 10_000)).health.history.status,
  ).toBe('complete');
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM slack_history_run'),
  ).toEqual([{ count: 1 }]);
  expect(
    f.slack.historyCalls.filter(
      ({ method }) => method === 'users.conversations',
    ),
  ).toHaveLength(1);
}, 35_000);

test('confirmed read credential errors block without spending the page retry budget', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  f.slack.history.override = (method) =>
    method === 'conversations.history'
      ? { body: { ok: false, error: 'token_revoked' } }
      : undefined;
  const client = await f.restart({ history: true });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  await vi.waitFor(
    async () => {
      expect((await client.list())[0]?.health.accessIssue).toMatchObject({
        code: 'token-revoked',
      });
      expect(
        query(
          f.filename,
          `SELECT j.state,j.attempts,p.cursor FROM jobs j JOIN slack_history_page p ON p.job_id=j.id WHERE p.phase='history'`,
        ),
      ).toEqual([{ state: 'blocked', attempts: 0, cursor: '' }]);
    },
    { timeout: 5000, interval: 100 },
  );
  f.slack.history.override = () => undefined;
  expect(
    await client.request(route(saved.id, 'recheck'), 'POST'),
  ).toMatchObject({ status: 200 });
  expect(
    (await waitForHistory(client.list, saved.id, 10_000)).health,
  ).toMatchObject({
    accessIssue: null,
    live: { status: 'not-started' },
    history: { status: 'complete' },
  });
}, 30_000);

test('a legacy connection gets one configured run and empty successful discovery is complete', async () => {
  const f = await fixture(true);
  const legacy = await f.restart();
  const original = connected((await legacy.request(tokens, 'POST', pair)).body);
  expect(original.health.history.status).toBe('not-started');
  expect(
    await legacy.request('/v1/config/slack/backfillDays', 'PUT', { value: 29 }),
  ).toMatchObject({ status: 400 });
  expect(
    await legacy.request('/v1/config/slack/backfillDays', 'PUT', { value: 45 }),
  ).toMatchObject({ status: 200 });
  await legacy.stop();
  const client = await f.restart({ history: true });
  const saved = await waitForHistory(client.list, original.id, 10_000);
  if (saved.health.history.status !== 'complete')
    throw new Error('Incomplete empty discovery');
  expect(saved.id).toBe(original.id);
  const { from, to } = saved.health.history.period;
  expect(to - from).toBe(45 * 86_400_000);
  expect(
    await client.request('/v1/config/slack/backfillDays', 'PUT', { value: 60 }),
  ).toMatchObject({ status: 200 });
  expect(
    await client.request(route(saved.id, 'recheck'), 'POST'),
  ).toMatchObject({ status: 200 });
  expect(
    query(f.filename, 'SELECT depth,discovery_complete FROM slack_history_run'),
  ).toEqual([{ depth: 45, discovery_complete: 1 }]);
  expect((await client.list())[0]?.health.history).toEqual(
    saved.health.history,
  );
}, 30_000);

test('history commits author and selection anchors when the directory read is unavailable', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  const root = {
    ts: slackTime(Date.now() - 90_000),
    text: 'New root',
    reply_count: 1,
  };
  const reply = {
    ts: slackTime(Date.now() - 60_000),
    thread_ts: root.ts,
    user: 'UIMPORTED',
    text: 'An invented reply <@USELECTED> <#CSELECTED>',
  };
  workspace.messages.set('C0', [root]);
  workspace.threads.set('C0/' + root.ts, [root, reply]);
  f.slack.history.override = (method) =>
    method === 'users.list'
      ? { body: { ok: false, error: 'missing_scope' } }
      : undefined;
  const client = await f.restart({ history: true });
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  const key = 'C0/' + reply.ts;
  await waitFor(
    () =>
      query<{ id: string }>(
        f.filename,
        'SELECT id FROM source_messages WHERE source_id=? AND identifier=? AND parent_id=?',
        saved.id,
        key,
        'C0/' + root.ts,
      )[0],
    fixtureState('the committed imported reply'),
  );
  const accounts = query(
    f.filename,
    "SELECT identifier, kind FROM source_accounts WHERE source_id=? AND identifier IN ('UIMPORTED','USELECTED') ORDER BY identifier",
    saved.id,
  );
  expect(accounts).toEqual([
    { identifier: 'UIMPORTED', kind: 'unknown' },
    { identifier: 'USELECTED', kind: 'unknown' },
  ]);
  expect(
    query(
      f.filename,
      "SELECT type, reference_only FROM source_places WHERE source_id=? AND identifier='CSELECTED'",
      saved.id,
    ),
  ).toEqual([{ type: 'unknown', reference_only: 1 }]);
});
