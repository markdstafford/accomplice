import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { ApplicationDatabase } from '@accomplice/store';
import { prepareReplaySnapshot } from '@accomplice/conversations';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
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

test.each(['suffix', 'eligibility-prefix'] as const)(
  'SIGTERM resumes emitted %s replay inside a committed operation against the legacy oracle',
  async (phase) => {
    const f = await fixture(true);
    const sourceId = 'fixture-replay-source';
    const viewer = 'U1';
    const cutoff = 7;
    const eligibility = phase === 'eligibility-prefix';
    const seed = new ApplicationDatabase(f.filename);
    const reference = (place: string) => JSON.stringify([sourceId, place]);
    const draft = (placeId: string, index: number) => ({
      id: placeId + '-' + index,
      sourceId,
      placeId,
      identifier: placeId + '-' + index,
      timestamp: index + 1 + '.000000',
      parentId: null,
      part: null,
      deletion: 'none',
      version: 1,
    });
    const messages = ['open', 'revoked'].flatMap((place) =>
      Array.from({ length: 150 }, (_, i) => draft(place, i)),
    );
    const append = (sequence: number, kind: string, delta: object) => {
      seed.transaction((tx) =>
        tx.db.run(sql`INSERT INTO conversation_history
      (sequence,id,log_position,time,kind,reason,affected,support,delta)
      VALUES (${sequence},${'fixture-operation-' + sequence},${500_000 + sequence},${sequence},
        ${kind},'fixture','[]','[]',${JSON.stringify(delta)})`),
      );
    };
    let oracle;
    try {
      registerSourceChanges(seed);
      seed.transaction((tx) => {
        writeSlackConnection(
          tx,
          sourceId,
          {
            workspaceId: 'T1',
            workspaceName: 'Fixture',
            workspaceDomain: 'fixture',
            slackUserId: viewer,
            slackUserDisplayName: null,
            appId: 'A1',
            grantedScopes: [],
          },
          1,
          false,
        );
        writeSourceHealth(tx, sourceId, initialHealth(1), 1);
        tx.db.run(sql`INSERT INTO conversation_maintenance
        (key,revision,seed_started,seed_finished,cursor_source,cursor_place,complete,seeded)
        VALUES ('slack',0,1,1,'','',1,1)`);
        for (const place of ['open', 'revoked'])
          tx.db
            .run(sql`INSERT INTO source_place_access (source_id,place,viewer,visible,source_version)
          VALUES (${sourceId},${place},${viewer},${Number(place === 'open')},'{"kind":"snapshot","sequence":1}')`);
      });
      append(1, 'visibility', {
        access: ['open', 'revoked'].map((place) => ({
          key: reference(place),
          viewer,
          visible: true,
        })),
      });
      append(2, 'placement', { facts: messages });
      append(3, 'merge', {
        opened: [
          {
            id: 'fixture-edge',
            left: ['open-0'],
            right: ['revoked-0'],
            proof: [
              [{ materialRef: 'source-message:open-0', observedVersion: 1 }],
            ],
          },
        ],
      });
      append(4, 'split', { closed: ['fixture-edge'] });
      append(5, 'visibility', {
        access: [{ key: reference('revoked'), viewer, visible: false }],
      });
      append(6, 'visibility', {
        access: [{ key: reference('revoked'), viewer, visible: true }],
      });
      append(7, 'visibility', {
        access: [{ key: reference('revoked'), viewer, visible: false }],
      });
      const position = eligibility
        ? sql`OLD.phase='historical-prefix' AND OLD.historical_cutoff=5`
        : sql`OLD.phase='scan' AND OLD.operation=2`;
      // After the first page of the selected placement, the next writer turn
      // rolls back. The process owns the only writer until it releases its lock.
      seed.transaction((tx) =>
        tx.db.run(sql`CREATE TRIGGER hold_eligibility_step
      BEFORE UPDATE ON conversation_replay_build
      WHEN ${position}
        AND json_extract(nullif(OLD.after,''),'$.offset')>0 AND NEW.phase<>'abandon'
      BEGIN SELECT RAISE(ABORT, 'fixture holds committed eligibility placement'); END`),
      );
      oracle = seed.read((db) =>
        prepareReplaySnapshot(db, {
          viewer,
          sourceId,
          base: 0,
          authority: 0,
          through: cutoff,
          notify: true,
        }),
      );
    } finally {
      seed.close();
    }
    expect(oracle?.projection?.position).toBe(cutoff);
    expect(oracle?.rows).toHaveLength(150);
    expect(oracle?.freezes?.map(({ position }) => position)).toEqual(
      expect.arrayContaining([5, 7]),
    );
    const child = await launchHistory(f);
    const pending = () =>
      query<{
        id: number;
        completed: number;
        historicalCutoff: number;
        cursor: string;
      }>(
        f.filename,
        `SELECT id,completed,historical_cutoff AS historicalCutoff,after AS cursor
       FROM conversation_replay_build WHERE json_extract(nullif(after,''),'$.offset')>0 AND ${
         eligibility
           ? "phase='historical-prefix' AND historical_cutoff=5"
           : "phase='scan' AND operation=2"
       }`,
      )[0];
    const saved = await waitFor(
      pending,
      fixtureState('the historical placement subcursor'),
    );
    expect(saved).toMatchObject({
      completed: eligibility ? 4 : 1,
      historicalCutoff: eligibility ? 5 : null,
    });
    const cursor = JSON.parse(saved.cursor);
    expect(cursor).toMatchObject({
      through: eligibility ? 1 : 0,
      offset: expect.any(Number),
    });
    const identity = 'no-receipt-while-bootstrap-is-private';
    await expect(
      child.sdk.getViewSnapshot({ params: { viewId: 'local-all' } }),
    ).rejects.toMatchObject({ code: 'view_catching_up' });
    const item = 'r-' + oracle!.rows[0]!.id;
    const action = await child.request(
      '/v1/items/' + item + '/done',
      'POST',
      {
        scopeVersion: 'x'.repeat(43),
      },
      identity,
    );
    expect(action).toMatchObject({
      status: 409,
      body: { error: { code: 'attention_scope_changed' } },
    });
    expect(
      query(
        f.filename,
        'SELECT identity FROM action_requests WHERE identity=?',
        identity,
      ),
    ).toEqual([]);
    const started = performance.now();
    const done = child.stop('SIGTERM');
    await waitFor(() => done.then(() => true), {
      description: 'SIGTERM to release the data lock',
      deadlineMs: 5_000,
      intervalMs: 10,
    });
    const directory = dirname(f.filename);
    acquireLocks(directory, directory)();
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(pending()).toEqual(saved);
    const edit = new ApplicationDatabase(f.filename);
    try {
      edit.transaction((tx) =>
        tx.db.run(sql`DROP TRIGGER hold_eligibility_step`),
      );
    } finally {
      edit.close();
    }
    const restarted = await launchHistory(f);
    try {
      await waitFor(
        () =>
          query(
            f.filename,
            'SELECT serving FROM conversation_viewer_head WHERE serving=? AND position=? AND action_position=?',
            saved.id,
            cutoff,
            cutoff,
          )[0],
        fixtureState('the same eligibility build promotes and drains'),
      );
      const ordered = <T>(parts: T[]) =>
        parts.sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        );
      const members = query<{
        address: string;
        messageId: string;
        ordinal: number;
        origin: string | null;
      }>(
        f.filename,
        'SELECT address,message_id AS messageId,ordinal,merge_origin AS origin FROM conversation_serving_members',
      );
      expect(ordered(members)).toEqual(
        ordered(
          oracle!.rows.flatMap((row) =>
            row.members.map((messageId, ordinal) => ({
              address: row.id,
              messageId,
              ordinal,
              origin: row.mergeOrigins?.[messageId] ?? null,
            })),
          ),
        ),
      );
      const retired = query<{
        address: string;
        position: number;
        messageId: string;
      }>(
        f.filename,
        'SELECT address,position,message_id AS messageId FROM conversation_serving_retired_members',
      );
      expect(ordered(retired)).toEqual(
        ordered(
          oracle!.freezes!.flatMap(({ position, row }) =>
            row.members.map((messageId) => ({
              address: row.id,
              position,
              messageId,
            })),
          ),
        ),
      );
    } finally {
      await restarted.stop();
    }
  },
  30_000,
);

test.each(['restart', 'cancel'] as const)(
  'one accepted page fences the next private message page until %s',
  async (disposition) => {
    const f = await fixture(true);
    f.slack.history.workspace = syntheticHistory();
    const edit = (fn: Parameters<ApplicationDatabase['transaction']>[0]) => {
      const db = new ApplicationDatabase(f.filename);
      try {
        db.transaction(fn);
      } finally {
        db.close();
      }
    };
    edit((tx) =>
      tx.db.run(sql`CREATE TRIGGER hold_page_action_frontier
      BEFORE UPDATE OF action_position ON conversation_viewer_head
      WHEN NEW.action_position > OLD.action_position
      BEGIN SELECT RAISE(ABORT, 'fixture holds the accepted page frontier'); END`),
    );
    const process = await launchHistory(f);
    connected((await process.request(tokens, 'POST', pair)).body);
    const staged = () =>
      query<{
        pageId: string;
        checkpoint: string;
        observation: number;
        method: string;
        place: string;
        cursor: string;
      }>(
        f.filename,
        `SELECT s.page_id AS pageId,s.page_id || ':' || s.generation AS checkpoint,s.observation,s.cursor,
         json_extract(s.response,'$.method') AS method,p.place_id AS place
       FROM slack_history_staged_page s
       JOIN slack_history_page p ON p.id=s.page_id
       JOIN jobs j ON j.id=p.job_id AND j.state='blocked'
       WHERE j.blocked_reason GLOB 'conversation-history-frontier:*'`,
      )[0];
    const first = await waitFor(
      staged,
      fixtureState('second message page is parked on the owning frontier'),
    );
    const debt = query<{ pageId: string; through: number; frontier: number }>(
      f.filename,
      `SELECT d.page_id AS pageId,d.through,coalesce(h.action_position,0) AS frontier
       FROM conversation_history_page_debt d
       LEFT JOIN conversation_viewer_head h ON h.viewer=d.viewer AND h.source_id=d.source_id`,
    );
    expect(debt).toHaveLength(1);
    expect(debt[0]!.pageId).not.toBe(first.checkpoint);
    expect(debt[0]!.through).toBeGreaterThan(debt[0]!.frontier);
    const rows = () =>
      query<{ n: number }>(
        f.filename,
        'SELECT count(*) AS n FROM source_messages',
      )[0]!.n;
    const committed = rows();
    expect(committed).toBeGreaterThan(0);
    expect(
      query(
        f.filename,
        'SELECT state,cursor FROM slack_history_page WHERE id=?',
        first.pageId,
      ),
    ).toEqual([{ state: 'pending', cursor: first.cursor }]);
    if (disposition === 'cancel') {
      expect(await process.setHistoryAdmission('cancelled')).toBe(true);
      expect(
        query(f.filename, 'SELECT page_id FROM slack_history_staged_page'),
      ).toEqual([]);
      expect(rows()).toBe(committed);
      await process.stop();
      return;
    }
    const calls = () =>
      f.slack.historyCalls.filter(
        ({ method, params }) =>
          method === first.method &&
          params.channel === first.place &&
          (params.cursor ?? '') === first.cursor,
      ).length;
    const fetched = calls();
    expect(fetched).toBeGreaterThan(0);
    await process.stop('SIGTERM');
    expect(staged()).toEqual(first);
    expect(rows()).toBe(committed);
    edit((tx) => tx.db.run(sql`DROP TRIGGER hold_page_action_frontier`));
    const resumed = await launchHistory(f);
    try {
      await waitFor(() => {
        const page = query<{ state: string; cursor: string }>(
          f.filename,
          'SELECT state,cursor FROM slack_history_page WHERE id=?',
          first.pageId,
        )[0];
        return page &&
          (page.state !== 'pending' || page.cursor !== first.cursor)
          ? page
          : undefined;
      }, fixtureState('the persisted staged page is accepted after the frontier wake'));
      expect(rows()).toBeGreaterThan(committed);
      expect(calls()).toBe(fetched);
      expect(
        query(
          f.filename,
          'SELECT observation FROM slack_history_staged_page WHERE observation=?',
          first.observation,
        ),
      ).toEqual([]);
    } finally {
      await resumed.stop();
    }
  },
  30_000,
);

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
