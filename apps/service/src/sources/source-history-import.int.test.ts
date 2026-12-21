import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  connected,
  query,
  largeImportSettleTimeoutMs,
  fixtureState,
  waitForHistory,
  launchHistory,
} from './sources.test-support.js';

test('imports both bodies and evidence through the common writer', async () => {
  const f = await fixture(true, { unmigrated: true });
  const workspace = (f.slack.history.workspace = syntheticHistory());
  Object.assign(workspace.places[0]!, { is_ext_shared: false });
  let throttled = false;
  let historyRetriedAt: number | undefined;
  f.slack.history.override = (method) => {
    if (method === 'conversations.history' && !throttled) {
      throttled = true;
      return {
        status: 429,
        retryAfter: '1',
        body: { ok: false, error: 'ratelimited' },
      };
    }
    if (method === 'conversations.history') historyRetriedAt ??= Date.now();
  };
  const client = await launchHistory(f, true);
  const saved = connected((await client.request(tokens, 'POST', pair)).body);
  expect(saved.health.history).toMatchObject({
    status: 'loading',
    completed: 0,
    unit: 'places',
  });
  // Observe the committed pacing event rather than sampling a transient one-
  // second health delay. Pacing's controlled-clock test covers the health field.
  const rateLimit = await waitFor(
    () => client.historyEvents.find(({ code }) => code === 'rate-limited'),
    fixtureState('the committed Slack history rate limit'),
  );
  const request = await waitFor(
    () => client.held,
    fixtureState('the held history page'),
  );
  expect(rateLimit).toMatchObject({ method: 'conversations.history' });
  if (!('retryAt' in rateLimit))
    throw new Error('Rate limit has no retry time');
  expect(historyRetriedAt).toBeGreaterThanOrEqual(rateLimit.retryAt!);
  expect((await client.list())[0]?.health.history).toMatchObject({
    status: 'loading',
    total: 12,
    completed: 0,
  });
  const interrupted = f.slack.historyCalls.find(
    ({ method, params }) =>
      method === request.method &&
      params.channel === request.channel &&
      params.cursor === request.cursor,
  )!;
  expect(
    query(
      f.filename,
      'SELECT count(*) AS count FROM source_messages WHERE place_id=?',
      interrupted.params.channel,
    )[0],
  ).toMatchObject({ count: 3 });
  expect(
    query(
      f.filename,
      "SELECT id FROM slack_history_page WHERE cursor = 'P3' AND state='pending' AND place_id=?",
      interrupted.params.channel,
    ),
  ).toHaveLength(1);
  const preCrash = [...f.slack.historyCalls];
  await client.stop(true);
  workspace.places.push({ ...workspace.places[0]!, id: 'CJOINEDLATER' });
  const restarted = await launchHistory(f);
  const finished = await waitForHistory(
    restarted.list,
    saved.id,
    largeImportSettleTimeoutMs,
  );
  expect(finished.health).toMatchObject({
    history: { status: 'complete' },
    live: { status: 'not-started' },
    rateLimitDelay: null,
  });
  expect(finished).toMatchObject({
    id: saved.id,
    canForgetSetup: false,
  });
  const calls = f.slack.historyCalls;
  expect(
    calls.filter(({ method }) => method === 'users.conversations'),
  ).toHaveLength(
    preCrash.filter(({ method }) => method === 'users.conversations').length,
  );
  expect(
    calls.filter(
      ({ params }) =>
        JSON.stringify(params) === JSON.stringify(interrupted.params),
    ),
  ).toHaveLength(2);
  expect(
    calls.some(
      ({ params }) =>
        params.channel === 'CJOINEDLATER' || params.channel === 'CUNJOINED',
    ),
  ).toBe(false);
  const firstHistory = calls.find(
    ({ method }) => method === 'conversations.history',
  )!;
  const older = calls.findIndex(
    ({ method, params }) =>
      method === 'conversations.history' &&
      params.oldest !== firstHistory.params.oldest,
  );
  expect(older).toBeGreaterThan(0);
  expect(
    new Set(
      calls
        .slice(0, older)
        .filter(({ method }) => method === 'conversations.history')
        .map(({ params }) => params.channel),
    ).size,
  ).toBe(12);
  expect(
    calls
      .slice(0, older)
      .filter(({ method }) => method === 'conversations.replies'),
  ).toHaveLength(2);
  const ordered = calls
    .filter(({ method }) => method === 'conversations.history')
    .map(({ params }) => Number(params.oldest));
  expect(ordered).toEqual([...ordered].sort((a, b) => b - a));
  expect(
    query<{ count: number }>(
      f.filename,
      'SELECT count(*) AS count FROM source_messages',
    )[0]!.count,
  ).toBeGreaterThan(1900);
  expect(
    query(f.filename, 'SELECT count(*) AS count FROM source_places'),
  ).toEqual([{ count: 12 }]);
  expect(
    query(
      f.filename,
      'SELECT id FROM source_messages WHERE identifier = ?',
      'C0/' + workspace.root,
    ),
  ).toHaveLength(1);
  const [reply] = query<{ id: string; parent_id: string }>(
    f.filename,
    'SELECT id,parent_id FROM source_messages WHERE identifier = ?',
    'C0/' + workspace.reply,
  );
  expect(reply?.parent_id).toBe('C0/' + workspace.root);
  const [stored] = query<{
    original: string;
    markdown: string;
    evidence: string;
    revision: string;
  }>(
    f.filename,
    `SELECT m.text AS original, b.markdown, b.evidence, m.source_version AS revision
      FROM source_messages m JOIN source_message_bodies b ON b.message_id=m.id WHERE m.id=?`,
    reply!.id,
  );
  expect(stored?.original).toBe(
    '<https://ampcode.com/threads/T-synthetic|Finished>',
  );
  expect(stored!.markdown.trim()).toBe(
    '[Finished](https://ampcode.com/threads/T-synthetic)',
  );
  const evidence = JSON.parse(stored!.evidence);
  expect(evidence).toMatchObject({
    original: { text: stored!.original },
    revision: { kind: 'original', observation: expect.any(Number) },
    context: {
      sourceId: saved.id,
      workspaceId: 'TACME',
      place: { is_ext_shared: false },
    },
    translation: { representation: 'text', occurrences: [], blocks: [] },
  });
  // The thread page can advance the observation without changing the body.
  expect(evidence.revision.observation).toBeLessThanOrEqual(
    JSON.parse(stored!.revision).observation,
  );
  const [deleted] = query<{ id: string }>(
    f.filename,
    'SELECT id FROM source_messages WHERE identifier = ? AND deleted=1 AND text IS NULL',
    'C0/' + workspace.deleted,
  );
  expect(deleted).toBeDefined();
  expect(
    query(
      f.filename,
      "SELECT identifier,kind FROM source_accounts WHERE identifier = 'BTEST'",
    ),
  ).toEqual([{ identifier: 'BTEST', kind: 'app' }]);
  expect(
    query(
      f.filename,
      "SELECT count(*) AS count FROM source_evidence WHERE current=1 AND fact_key NOT LIKE 'participant-%'",
    ),
  ).toEqual([{ count: 13 }]);

  const normalizedRows = (filename: string) =>
    query(
      filename,
      `SELECT identifier,place_id,parent_id,timestamp,text,
    attachment_names,deleted FROM source_messages ORDER BY identifier`,
    );
  const recordChanges = (filename: string) =>
    query(
      filename,
      `SELECT kind,count(*) AS count
    FROM change_log WHERE kind LIKE 'source-message.%' GROUP BY kind ORDER BY kind`,
    );
  const afterCrashRows = normalizedRows(f.filename);
  const afterCrashChanges = recordChanges(f.filename);

  const missing = randomUUID();
  const recovered = await restarted.database.fetchSlackOriginals({
    messageIds: [reply!.id, deleted!.id, missing],
  });
  expect(recovered).toMatchObject({
    status: 'partial',
    originals: [
      {
        status: 'recovered',
        message: {
          id: reply!.id,
          parent: { identifier: 'C0/' + workspace.root },
        },
      },
      { status: 'deleted', id: deleted!.id },
      { status: 'unavailable', id: missing },
    ],
  });
  const time = Date.now();
  const range = await restarted.database.fetchSlackOriginals({
    place: { sourceId: saved.id, identifier: 'C0' },
    from: time - 600_000,
    to: time,
  });
  expect(range).toMatchObject({ status: 'complete', limits: [] });
  if (range.status === 'retryable')
    throw new Error('Expected a recovered range');
  expect(
    range.originals.some(
      (original) =>
        original.status === 'recovered' && original.message.id === reply!.id,
    ),
  ).toBe(true);
  expect(
    range.originals.some(
      (original) =>
        original.status === 'recovered' &&
        original.message.timestamp === workspace.root,
    ),
  ).toBe(false);
  await f.inspect();
  await restarted.stop();

  // The uninterrupted import sees the same provider data and no late join.
  vi.restoreAllMocks();
  workspace.places.pop();
  const baseline = await fixture(true);
  baseline.slack.history.workspace = workspace;
  const fresh = await baseline.restart({ history: true });
  const started = performance.now();
  const baselineSource = connected(
    (await fresh.request(tokens, 'POST', pair)).body,
  );
  const baselineFinished = await waitForHistory(
    fresh.list,
    baselineSource.id,
    largeImportSettleTimeoutMs,
  );
  const elapsedMs = Math.round(performance.now() - started);
  expect(baselineFinished.health.history.status).toBe('complete');
  expect(normalizedRows(baseline.filename)).toEqual(afterCrashRows);
  expect(recordChanges(baseline.filename)).toEqual(afterCrashChanges);
  await fresh.stop();
  const parkedModelWork = query<{ type: string; count: number }>(
    baseline.filename,
    `SELECT type, count(*) AS count FROM jobs WHERE type IN (
      'lifecycle.evidence', 'attention.asks.generate', 'attention.unstructured',
      'attention.unstructured.background', 'conversations.conversation-properties',
      'conversations.conversation-summary', 'embed'
    ) OR blocked_reason LIKE 'needs-setup:route:%'
      OR blocked_reason = 'embedding-storage-starting'
    GROUP BY type ORDER BY type`,
  );
  // Recorded for comparison with main, not asserted: it tracks runner speed.
  console.log(
    '12-place uninterrupted import: ' +
      elapsedMs +
      ' ms; model jobs: ' +
      JSON.stringify(parkedModelWork),
  );
  expect(parkedModelWork).toEqual([]);
}, 450_000);
