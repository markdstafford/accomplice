import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { acquireLocks, LockContended } from '../lock.js';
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

test('SIGTERM preserves an emitted worker operation-part cursor inside a large legacy delta', async () => {
  const f = await fixture(true);
  const left = Array.from(
    { length: 10_000 },
    (_, index) => 'source-message-' + index,
  );
  const delta = JSON.stringify({
    opened: [{ id: 'legacy-edge', left, right: ['root'], proof: [] }],
  });
  const edit = (fn: Parameters<ApplicationDatabase['transaction']>[0]) => {
    const db = new ApplicationDatabase(f.filename);
    try {
      db.transaction(fn);
    } finally {
      db.close();
    }
  };
  edit((tx) => {
    tx.db.run(sql`INSERT INTO conversation_history
      (id, log_position, time, kind, reason, affected, support, delta)
      VALUES ('legacy-merge', 1, 1, 'merge', 'fixture', '[]', '[]', ${delta})`);
    // The insert is allowed; the next atomic step rolls back. Remove this
    // fixture fault only with the service no longer owning the data lock.
    tx.db
      .run(sql`CREATE TRIGGER hold_normalization BEFORE UPDATE ON conversation_operation_conversion
      BEGIN SELECT RAISE(ABORT, 'fixture holds operation conversion after one commit'); END`);
  });
  const process = await launchHistory(f);
  const checkpoint = () =>
    query<{ completed: number; operation: number | null; cursor: string }>(
      f.filename,
      'SELECT completed, operation, cursor FROM conversation_operation_conversion',
    )[0];
  const first = await waitFor(
    checkpoint,
    fixtureState('the committed normalization subcursor'),
  );
  expect(first).toMatchObject({ completed: 0, operation: 1 });
  expect(Number(JSON.parse(first.cursor).offset)).toBeGreaterThan(0);
  const parts = () =>
    query<{ offset: number; value: string }>(
      f.filename,
      "SELECT offset, value FROM conversation_operation_parts WHERE sequence=1 AND kind='opened' ORDER BY offset",
    );
  const prefix = parts();
  expect(prefix.length).toBeGreaterThan(0);
  expect(prefix.length).toBeLessThanOrEqual(100);
  const directory = dirname(f.filename);
  const started = performance.now();
  await process.stop('SIGTERM');
  acquireLocks(directory, directory)();
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(checkpoint()).toEqual(first);
  edit((tx) => tx.db.run(sql`DROP TRIGGER hold_normalization`));
  const restarted = await launchHistory(f);
  try {
    await waitFor(
      () => checkpoint()?.completed === 1 || undefined,
      fixtureState('normalization completes from the saved offset'),
    );
    const final = parts();
    expect(final.slice(0, prefix.length)).toEqual(prefix);
    const members = query<{ anchor: string }>(
      f.filename,
      "SELECT json_extract(value, '$.value') AS anchor FROM conversation_operation_parts WHERE sequence=1 AND kind='opened' AND json_extract(path, '$[1]')='left' AND json_array_length(path)=3 ORDER BY offset",
    );
    expect(members.map(({ anchor }) => anchor)).toEqual(left);
  } finally {
    await restarted.stop();
  }
});

test('emitted service imports the 12-place workspace newest first, resumes the exact held page, and retrieves originals', async () => {
  const f = await fixture(true, { unmigrated: true });
  const workspace = (f.slack.history.workspace = syntheticHistory());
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
  const preStop = [...f.slack.historyCalls];
  const directory = dirname(f.filename);
  expect(() => acquireLocks(directory, directory)).toThrow(LockContended);
  const stopStarted = performance.now();
  await client.stop('SIGTERM');
  acquireLocks(directory, directory)();
  expect(performance.now() - stopStarted).toBeLessThan(5_000);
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
    preStop.filter(({ method }) => method === 'users.conversations').length,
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
  const afterRestartRows = normalizedRows(f.filename);
  const afterRestartChanges = recordChanges(f.filename);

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
  expect(normalizedRows(baseline.filename)).toEqual(afterRestartRows);
  expect(recordChanges(baseline.filename)).toEqual(afterRestartChanges);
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
  console.log(
    '12-place uninterrupted import: ' +
      elapsedMs +
      ' ms; model jobs: ' +
      JSON.stringify(parkedModelWork),
  );
  expect(parkedModelWork).toEqual([]);
  // Wall clock varies on contended hosted runners; use the nightly arm64
  // run as a coarse guard, not a PR race with the scheduler.
  if (
    process.env.ACCOMPLICE_VERIFY_IMPORT_BUDGET === '1' &&
    process.arch === 'arm64'
  )
    expect(elapsedMs, '12-place import budget in ms').toBeLessThanOrEqual(
      45_000,
    );
}, 450_000);
