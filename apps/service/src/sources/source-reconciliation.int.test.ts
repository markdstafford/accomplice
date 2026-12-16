import { randomUUID } from 'node:crypto';
import Sqlite from 'better-sqlite3';
import { waitFor } from '../wait-for.test-support.js';
import { expect, test } from 'vitest';
import { slackTime, type SlackReadTransport } from '@accomplice/source-slack';
import {
  acked,
  cleanups,
  connected,
  fixture,
  hello,
  pair,
  pause,
  query,
  route,
  syntheticHistory,
  tokens,
  until,
} from './sources.test-support.js';

const open = '/v1/sources/slack/client-open';

test('sync_now_burst_keeps_one_successor', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  const placeCount = 101;
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  for (let i = 0; i < placeCount; i++) {
    const id = 'C' + i;
    if (i) workspace.places.push({ ...workspace.places[0]!, id });
    workspace.messages.set(id, []);
  }
  f.slack.history.workspace = workspace;
  const now = Date.now() + 600_000;
  const target = now - 120_000;
  const hour = 3_600_000;
  // Record seed admissions by the persisted seek key, since polling could
  // miss entire writer turns. These places are all confirmed by first import.
  const sqlite = new Sqlite(f.filename);
  try {
    sqlite.exec(`CREATE TABLE test_seed_turns (
      cycle INTEGER, seek TEXT, n INTEGER, PRIMARY KEY (cycle, seek)
    );`);
    const admissions = [
      ['INSERT', 'place', 'NEW.recent_id', '1'],
      [
        'UPDATE OF recent_id',
        'place',
        'NEW.recent_id',
        'OLD.recent_id<>NEW.recent_id',
      ],
      ['INSERT', 'unit', 'NEW.cycle', "NEW.lane='discovery'"],
    ];
    for (const [i, [event, table, cycle, when]] of admissions.entries())
      sqlite.exec(`CREATE TRIGGER test_seed_${i} AFTER ${event} ON slack_reconciliation_${table}
        WHEN ${when} BEGIN
          INSERT INTO test_seed_turns
          SELECT ${cycle}, seed_after, 1 FROM slack_reconciliation WHERE source_id=NEW.source_id
          ON CONFLICT (cycle, seek) DO UPDATE SET n=n+1;
        END;`);
  } finally {
    sqlite.close();
  }
  const barrier = pause();
  const resumedRead = pause();
  const handoffRead = pause();
  const startupAuth = pause();
  cleanups.push(async () => {
    barrier.release();
    resumedRead.release();
    handoffRead.release();
    startupAuth.release();
  });
  let initialWindow: string | undefined;
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: async (request, _slot, signal) => {
      if (
        request.method === 'conversations.history' &&
        request.reconciliation
      ) {
        initialWindow = [request.channel, request.oldest, request.latest].join(
          '/',
        );
        await barrier.read(signal);
      }
    },
  });
  expect(
    await client.request(open, 'POST', undefined, 'open-before-setup'),
  ).toEqual({ status: 204, body: undefined });
  expect(await client.request(open, 'POST', { source: 'C0' })).toMatchObject({
    status: 400,
  });
  expect(
    await client.request(open, 'POST', undefined, 'unauth', false),
  ).toMatchObject({ status: 401 });
  const source = connected((await client.request(tokens, 'POST', pair)).body);
  await hello(client);
  // Reconciliation is gated on first import. Give its 101 places × 30
  // daily windows a separate guard from the first reconciliation dispatch.
  await waitFor(
    () =>
      query<{ phase: string }>(
        f.filename,
        'SELECT phase FROM slack_history_run',
      )[0]?.phase === 'done'
        ? true
        : undefined,
    {
      description: 'the 101-place first import to finish',
      deadlineMs: 120_000,
      intervalMs: 100,
    },
  );
  await until(
    'the first frozen history page held outside SQLite',
    () => !!initialWindow,
  );
  const sync = route(source.id, 'sync');
  const press = (service: typeof client, receipt: string) =>
    service.request(sync, 'POST', undefined, receipt);
  const queued = { status: 202, body: { outcome: 'queued' } };
  const joined = { status: 202, body: { outcome: 'joined' } };
  const state = () =>
    query<{
      target_ms: number | null;
      successor_ms: number | null;
      frozen: number;
      recent_id: number;
    }>(
      f.filename,
      'SELECT target_ms,successor_ms,frozen,recent_id FROM slack_reconciliation',
    )[0]!;
  expect(state()).toEqual({
    target_ms: target,
    successor_ms: null,
    frozen: 1,
    recent_id: 1,
  });
  const checkGate = pause();
  cleanups.push(async () => checkGate.release());
  let checking = false;
  f.slack.state.beforeAuth = async (signal) => {
    checking = true;
    await checkGate.read(signal);
  };
  const recheck = client.request(route(source.id, 'recheck'), 'POST');
  await until('saved validation held in Slack', () => checking);
  expect(await press(client, 'same')).toEqual(joined);
  expect(
    await client.request(open, 'POST', undefined, 'client-open'),
  ).toMatchObject({ status: 204 });
  await client.database.advanceConversationFixtureClock(6000, true);
  expect(await press(client, 'newer')).toEqual(queued);
  await client.database.advanceConversationFixtureClock(6000, true);
  expect(await press(client, 'higher')).toEqual(joined);
  await client.database.advanceConversationFixtureClock(6000, true);
  expect(await press(client, 'newer')).toEqual(queued);
  expect(
    await client.request(open, 'POST', undefined, 'client-open'),
  ).toMatchObject({ status: 204 });
  expect(await press(client, 'client-open')).toMatchObject({ status: 409 });
  expect(state()).toEqual({
    target_ms: target,
    successor_ms: target + 12_000,
    frozen: 1,
    recent_id: 1,
  });
  expect(
    (await client.list())[0]!.health.reconciliation?.recent.successorPending,
  ).toBe(true);
  checkGate.release();
  expect(await recheck).toMatchObject({ status: 200 });
  await client.stop(); // Interrupt one attempt; do not release its result.
  expect(state()).toMatchObject({
    target_ms: target,
    successor_ms: target + 12_000,
  });

  type Attempt = {
    slice_attempts: number;
    deadline_ms: number;
    attempts: number;
    cycle: number;
    floor: number;
  };
  const attempt = (lane: 'discovery' | 'recent', key: string) =>
    query<Attempt>(
      f.filename,
      `SELECT u.slice_attempts,u.deadline_ms,u.attempts,u.cycle,
              s.${lane === 'discovery' ? 'discovery_floor' : 'history_floor'} AS floor
       FROM slack_reconciliation_unit u JOIN slack_reconciliation s USING(source_id)
       WHERE u.lane=? AND u.${lane === 'discovery' ? 'root' : 'place'}=?
         AND u.cycle=s.recent_id AND u.owner IS NOT NULL`,
      lane,
      key,
    )[0]!;
  const publicPages: { cursor: string; attempt: Attempt }[] = [];
  const history: {
    place: string;
    from: string;
    to: string;
    attempt: Attempt;
  }[] = [];
  const successor = target + hour + 6000;
  let pendingAuth = false;
  f.slack.state.beforeAuth = async (signal) => {
    pendingAuth = true;
    await startupAuth.read(signal);
  };
  const restarted = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now + hour - 6000,
    afterRead: async (request, _slot, signal) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (
        request.method === 'users.conversations' &&
        request.memberType === 'public_channel'
      )
        publicPages.push({
          cursor: request.cursor,
          attempt: attempt('discovery', request.memberType),
        });
      if (request.method === 'conversations.history') {
        history.push({
          place: request.channel,
          from: request.oldest,
          to: request.latest,
          attempt: attempt('recent', request.channel),
        });
        if (history.length === 1) await resumedRead.read(signal);
        if (request.latest === slackTime(successor))
          await handoffRead.read(signal);
      }
      await restarted.database.advanceConversationFixtureClock(6000);
    },
  });
  await until('startup access revalidation held in Slack', () => pendingAuth);
  expect(state()).toMatchObject({
    target_ms: target,
    successor_ms: target + hour - 6000,
    frozen: 1,
    recent_id: 1,
  });
  await restarted.database.advanceConversationFixtureClock(6000);
  await until(
    'the hourly tick raises the existing successor',
    () =>
      query<{ hourly_ms: number }>(
        f.filename,
        'SELECT hourly_ms FROM slack_reconciliation',
      )[0]?.hourly_ms ===
      now + 2 * hour,
  );
  expect(state()).toMatchObject({
    target_ms: target,
    successor_ms: target + hour,
    frozen: 1,
    recent_id: 1,
  });
  await restarted.database.advanceConversationFixtureClock(6000);
  expect(await press(restarted, 'newer')).toEqual(queued);
  expect(await press(restarted, 'higher')).toEqual(joined);
  expect(state().successor_ms).toBe(target + hour);
  expect(await press(restarted, 'after-hourly')).toEqual(joined);
  expect(state().successor_ms).toBe(successor);

  startupAuth.release();
  await hello(restarted);
  await until(
    'the old target resumes and five public discovery pages dispatch',
    () => history.length === 1 && publicPages.length >= 5,
  );
  expect(state()).toMatchObject({
    target_ms: target,
    successor_ms: successor,
    frozen: 1,
    recent_id: 1,
  });
  const firstSlice = publicPages.slice(0, 5);
  expect(firstSlice.map(({ cursor }) => cursor)).toEqual([
    '',
    'P4',
    'P8',
    'P12',
    'P16',
  ]);
  expect(firstSlice.map(({ attempt }) => attempt.slice_attempts)).toEqual([
    1, 2, 3, 4, 1,
  ]);
  expect(firstSlice.map(({ attempt }) => attempt.attempts)).toEqual([
    1, 2, 3, 4, 5,
  ]);
  const [one, two, three, four, five] = firstSlice.map(
    ({ attempt }) => attempt,
  );
  expect([
    one!.deadline_ms,
    two!.deadline_ms,
    three!.deadline_ms,
    four!.deadline_ms,
  ]).toEqual(Array(4).fill(one!.floor - 6000 + 90_000));
  expect(five!.floor - 6000).toBeLessThan(one!.deadline_ms);
  expect(five!.deadline_ms).toBe(five!.floor - 6000 + 90_000);

  resumedRead.release();
  await until('the first successor history request is held', () =>
    history.some((row) => row.to === slackTime(successor)),
  );
  const original = history.filter((row) => row.to === slackTime(target));
  expect(original).toHaveLength(placeCount);
  expect(new Set(original.map((row) => row.place)).size).toBe(placeCount);
  const interrupted = original.find(
    (row) => [row.place, row.from, row.to].join('/') === initialWindow,
  );
  expect(interrupted?.attempt).toMatchObject({
    attempts: 2,
    slice_attempts: 1,
  });
  expect(original.filter((row) => row.attempt.attempts !== 1)).toEqual([
    interrupted,
  ]);
  expect(state()).toMatchObject({
    target_ms: successor,
    successor_ms: null,
    frozen: 1,
    recent_id: 2,
  });
  expect(
    (await restarted.list())[0]!.health.reconciliation?.recent.checked,
  ).toMatchObject({
    to: target,
    scope: 'all-known-eligible',
    places: placeCount,
  });
  for (const { n } of query<{ n: number }>(
    f.filename,
    'SELECT n FROM test_seed_turns',
  ))
    expect(n).toBeLessThanOrEqual(100);
  expect(
    query(
      f.filename,
      'SELECT cycle,sum(n) AS n FROM test_seed_turns GROUP BY cycle ORDER BY cycle',
    ),
  ).toEqual([
    { cycle: 1, n: placeCount + 4 },
    { cycle: 2, n: placeCount + 4 },
  ]);

  handoffRead.release();
  await until(
    'the single successor finishes from committed coverage',
    async () =>
      (await restarted.list())[0]!.health.reconciliation?.recent.checked?.to ===
      successor,
  );
  const continuation = history.slice(placeCount);
  expect(continuation).toHaveLength(placeCount);
  expect(new Set(continuation.map((row) => row.place)).size).toBe(placeCount);
  for (const row of continuation) {
    expect(row).toMatchObject({
      from: slackTime(target - 120_000),
      to: slackTime(successor),
      attempt: { cycle: 2, attempts: 1, slice_attempts: 1 },
    });
    expect(row.attempt.deadline_ms).toBe(row.attempt.floor - 6000 + 90_000);
  }
  expect(state()).toMatchObject({
    target_ms: null,
    successor_ms: null,
    recent_id: 2,
  });
  const publicCursors = Array.from(
    { length: Math.ceil(placeCount / 4) },
    (_, i) => (i ? 'P' + i * 4 : ''),
  );
  for (const cycle of [1, 2]) {
    expect(
      publicPages
        .filter((page) => page.attempt.cycle === cycle)
        .map((page) => page.cursor),
    ).toEqual(publicCursors);
  }
  for (const calls of [
    history.map((row) => row.attempt),
    publicPages.map((row) => row.attempt),
  ]) {
    for (let i = 1; i < calls.length; i++)
      expect(calls[i]!.floor - calls[i - 1]!.floor).toBeGreaterThanOrEqual(
        6000,
      );
  }
}, 420_000);

test('healthy_socket_and_exact_replay_do_not_duplicate_work', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.messages.set('C0', []);
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const now = Date.now() + 5000;
  const stamp = slackTime(now - 180_000);
  const stalePage = pause();
  let holdStale = false;
  let staleHeld = false;
  // This self-DM becomes visible only in single-type discovery, after import.
  f.slack.history.override = (method, form) => {
    if (method === 'users.conversations' && form.get('types') === 'im') {
      if (!workspace.messages.has('DSELF'))
        workspace.messages.set('DSELF', [
          { ts: stamp, text: 'Invented missed message', user: 'UPRIYA' },
        ]);
      return {
        body: {
          ok: true,
          channels: [{ id: 'DSELF', is_im: true, user: 'UPRIYA' }],
        },
      };
    }
    return undefined;
  };
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: async (request, _slot, signal) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (
        holdStale &&
        request.method === 'conversations.history' &&
        request.channel === 'DSELF'
      ) {
        staleHeld = true;
        holdStale = false;
        await stalePage.read(signal);
      }
      await client.database.advanceConversationFixtureClock(6000);
    },
  });
  const source = connected((await client.request(tokens, 'POST', pair)).body);
  const socket = await hello(client);
  const message = () =>
    query<{ material_version: number; id: string; text: string }>(
      f.filename,
      'SELECT material_version,id,text FROM source_messages WHERE identifier=?',
      'DSELF/' + stamp,
    )[0];
  await until('the missed DM to reach the common writer', () => !!message());
  const first = message()!;
  expect(first.text).toBe('Invented missed message');
  const status = (await client.list())[0]!.health.reconciliation!;
  expect(status.socket).toBe('connected');
  expect(status.gap).toBeNull();
  expect(status.lastAcceptedEvent).toBeNull();
  expect(status.recovered.count).toBe(1);
  socket.deliver('api-first', 'EvApiFirst', {
    type: 'message',
    channel: 'DSELF',
    ts: stamp,
    text: 'Invented missed message',
    user: 'UPRIYA',
  });
  await acked(socket, 'api-first');
  expect(message()).toEqual(first);
  const received = (await client.list())[0]!.health.reconciliation!
    .lastAcceptedEvent;
  expect(received).not.toBeNull();
  socket.deliver('replay', 'EvApiFirst', {
    type: 'message',
    channel: 'DSELF',
    ts: stamp,
    text: 'Invented missed message',
    user: 'UPRIYA',
  });
  await acked(socket, 'replay');
  expect(
    (await client.list())[0]!.health.reconciliation!.lastAcceptedEvent,
  ).toBe(received);
  expect(
    query(
      f.filename,
      `SELECT kind FROM change_log WHERE subject_id=? AND kind LIKE 'source-message.%'`,
      first.id,
    ),
  ).toEqual([{ kind: 'source-message.new' }]);
  await until(
    'the first target has clean coverage',
    async () =>
      (await client.list())[0]!.health.reconciliation?.recent.checked?.scope ===
      'all-known-eligible',
  );
  const deleted = slackTime(now - 145_000),
    liveFirst = slackTime(now - 144_000);
  const untouched = slackTime(now - 143_000);
  workspace.messages
    .get('DSELF')!
    .push(
      { ts: deleted, text: 'Stale copy', user: 'UPRIYA' },
      { ts: liveFirst, text: 'Live first', user: 'UPRIYA' },
      { ts: untouched, subtype: 'tombstone', text: 'Not positive evidence' },
    );
  holdStale = true;
  await client.request(route(source.id, 'sync'), 'POST');
  await until('the stale provider page is held', () => staleHeld);
  socket.deliver('live-first', 'EvLiveFirst', {
    type: 'message',
    channel: 'DSELF',
    ts: liveFirst,
    text: 'Live first',
    user: 'UPRIYA',
  });
  await acked(socket, 'live-first');
  socket.deliver('about-to-delete', 'EvBeforeDelete', {
    type: 'message',
    channel: 'DSELF',
    ts: deleted,
    text: 'Live original',
    user: 'UPRIYA',
  });
  await acked(socket, 'about-to-delete');
  socket.deliver('deleted', 'EvDeleted', {
    type: 'message',
    subtype: 'message_deleted',
    channel: 'DSELF',
    deleted_ts: deleted,
    previous_message: {
      type: 'message',
      ts: deleted,
      text: 'Live original',
      user: 'UPRIYA',
    },
    event_ts: slackTime(Date.now()),
  });
  await acked(socket, 'deleted');
  const outcome = () =>
    query(
      f.filename,
      'SELECT identifier,material_version,deleted,text FROM source_messages WHERE identifier IN (?,?,?) ORDER BY identifier',
      'DSELF/' + deleted,
      'DSELF/' + liveFirst,
      'DSELF/' + untouched,
    );
  const before = outcome();
  expect(before).toMatchObject([
    { identifier: 'DSELF/' + deleted, deleted: 1, text: null },
    { identifier: 'DSELF/' + liveFirst, deleted: 0, text: 'Live first' },
  ]);
  stalePage.release();
  await until(
    'the deletion-shaped API page is limited',
    async () =>
      (await client.list())[0]!.health.reconciliation?.recent.intervals.some(
        (interval) => interval.reason === 'provider-limit',
      ) === true,
  );
  expect(outcome()).toEqual(before);
  expect((await client.list())[0]!.health.reconciliation!.recovered.count).toBe(
    1,
  );
}, 45_000);

test('upgrade_bootstrap_has_budgeted_history_call_count', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.messages.set('C0', []);
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const first = await f.restart({ history: true, live: true });
  const source = connected((await first.request(tokens, 'POST', pair)).body);
  await hello(first);
  await until(
    'terminal first import',
    () =>
      query<{ phase: string }>(
        f.filename,
        'SELECT phase FROM slack_history_run',
      )[0]?.phase === 'done',
  );
  await first.stop();
  // Model an upgraded import: the terminal lifecycle is real, but there is no
  // binding/epoch proof on its pages and there was no reconciliation ledger.
  const sqlite = new Sqlite(f.filename);
  try {
    sqlite.exec(
      'DELETE FROM slack_reconciliation; UPDATE slack_history_page SET history_proof=NULL;',
    );
  } finally {
    sqlite.close();
  }
  const confirmed = workspace.places[0]!;
  for (let i = 1; i < 120; i++) {
    const id = 'C' + i;
    workspace.places.push({ ...confirmed, id, name: 'Invented channel ' + i });
    workspace.messages.set(id, []);
  }
  const now = Date.now() + 10_000;
  const target = now - 120_000;
  const calls = new Map<string, number>();
  const fence = pause();
  cleanups.push(async () => fence.release());
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: async (request, _slot, signal) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (request.method === 'conversations.history') {
        if (Number(request.latest) * 1000 > target) return fence.read(signal);
        const key = [request.channel, request.oldest, request.latest].join('/');
        calls.set(key, (calls.get(key) ?? 0) + 1);
      }
      await client.database.advanceConversationFixtureClock(6000);
    },
  });
  await hello(client);
  const recent = await waitFor(
    async () => {
      const recent = (await client.list())[0]!.health.reconciliation?.recent;
      return recent?.checked?.to === target &&
        recent.checked.scope === 'all-known-eligible'
        ? recent
        : undefined;
    },
    {
      description: 'the frozen 120-place bootstrap',
      deadlineMs: 240_000,
      intervalMs: 100,
    },
  );
  expect(recent.checked).toEqual({
    from: target - 7 * 86_400_000,
    to: target,
    scope: 'all-known-eligible',
    places: 120,
  });
  expect(recent.olderHistoryUnknown).toBe(true);
  const pumps = query<{ key: string }>(
    f.filename,
    "SELECT DISTINCT key FROM jobs WHERE type='slack.reconcile'",
  );
  expect(pumps.length).toBeLessThanOrEqual(4);
  expect(calls.size).toBe(3360);
  expect(new Set(calls.values())).toEqual(new Set([1]));
  expect(new Set([...calls.keys()].map((key) => key.split('/')[0])).size).toBe(
    120,
  );
  expect((await client.request(route(source.id, 'sync'), 'POST')).status).toBe(
    202,
  );
  fence.release();
}, 300_000);

test('multi_day_catch_up_coalesces_triggers_across_restart', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.messages.set('C0', []);
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const placeCount = 120;
  for (let i = 1; i < placeCount; i++) {
    const id = 'C' + i;
    workspace.places.push({
      ...workspace.places[0]!,
      id,
      name: 'Invented channel ' + i,
    });
    workspace.messages.set(id, []);
  }
  // Leave room to prove the real first import, then check a short interval
  // extending beyond that proof before starting the multi-day scenario.
  const base = Date.now() + 10 * 60_000;
  const frontier = base - 120_000;
  const initial = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: base,
    afterRead: async (request) => {
      if ('reconciliation' in request && request.reconciliation)
        await initial.database.advanceConversationFixtureClock(6000);
    },
  });
  const saved = connected((await initial.request(tokens, 'POST', pair)).body);
  await hello(initial);
  await waitFor(
    async () => {
      const checked = (await initial.list())[0]!.health.reconciliation?.recent
        .checked;
      return checked?.scope === 'all-known-eligible' && checked.to === frontier
        ? checked
        : undefined;
    },
    {
      description: 'the completed established checkpoint',
      deadlineMs: 240_000,
      intervalMs: 80,
    },
  );
  await initial.stop();
  const now = base + 72 * 3_600_000;
  const target = now - 120_000;
  const calls = new Map<string, { from: string; to: string }[]>();
  let count = 0;
  let client: Awaited<ReturnType<typeof f.restart>>;
  const cut = pause();
  const successor = pause();
  let elapsed = 0;
  const afterRead = async (
    cutSecond: boolean,
    ...args: Parameters<SlackReadTransport>
  ) => {
    const [request, , signal] = args;
    if (!('reconciliation' in request && request.reconciliation)) return;
    if (request.method === 'conversations.history') {
      if (Number(request.latest) * 1000 > target + 0.01)
        return successor.read(signal);
      if (Number(request.oldest) * 1000 >= frontier - 120_000 - 0.01) {
        count++;
        if (cutSecond && count === 2) return cut.read(signal);
        const history = calls.get(request.channel) ?? [];
        history.push({ from: request.oldest, to: request.latest });
        calls.set(request.channel, history);
      }
    }
    elapsed += 6000;
    await client.database.advanceConversationFixtureClock(6000);
  };
  client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: (...args) => afterRead(true, ...args),
  });
  await hello(client);
  await until('a committed window and a held page', () => count >= 2);
  expect(
    await client.request(open, 'POST', undefined, 'catchup-open'),
  ).toMatchObject({ status: 204 });
  expect(await client.request(route(saved.id, 'sync'), 'POST')).toMatchObject({
    status: 202,
  });
  await client.stop();
  cut.release();
  client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now + elapsed + 6000,
    afterRead: (...args) => afterRead(false, ...args),
  });
  await hello(client);
  await waitFor(
    async () => {
      const checked = (await client.list())[0]!.health.reconciliation?.recent
        .checked;
      return checked?.to === target && checked.scope === 'all-known-eligible'
        ? checked
        : undefined;
    },
    {
      description: 'the original 120-place target after restart',
      deadlineMs: 240_000,
      intervalMs: 80,
    },
  );
  expect(count).toBe(1561); // 1,560 successful windows plus the interrupted attempt.
  expect(calls.size).toBe(placeCount);
  const windows = Array.from({ length: 13 }, (_, i) => ({
    from: slackTime(frontier - 120_000 + i * 6 * 3_600_000),
    to: slackTime(
      Math.min(target, frontier - 120_000 + (i + 1) * 6 * 3_600_000),
    ),
  }));
  for (const history of calls.values()) expect(history).toEqual(windows);
  successor.release();
}, 520_000);

test('deep_targets_older_threads_and_reuses_recent_history', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const bucket = 6 * 3_600_000,
    day = 86_400_000;
  const start = Math.ceil((Date.now() + 5000) / bucket) * bucket + 3_600_000;
  const due = start + day,
    target = due - 120_000,
    from = target - 7 * day;
  const to = (Math.floor(from / bucket) + 1) * bucket;
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ts: slackTime(from + 600_000 + i * 60_000 - (i > 2 ? 3 * day : 0)),
    text: 'Invented root ' + i,
    user: 'UPRIYA',
    reply_count: i < 2 ? 1 : 0,
  }));
  for (let i = 1; i < 120; i++)
    workspace.places.push({
      ...workspace.places[0]!,
      id: 'C' + i,
      name: 'Invented channel ' + i,
    });
  for (const place of workspace.places) {
    workspace.messages.set(place.id, rows);
    for (const root of rows.slice(0, 2))
      workspace.threads.set(place.id + '/' + root.ts, [root]);
  }
  const initial = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: start,
    afterRead: async (request) => {
      if ('reconciliation' in request && request.reconciliation)
        await initial.database.advanceConversationFixtureClock(6000);
    },
  });
  const source = connected((await initial.request(tokens, 'POST', pair)).body);
  await hello(initial);
  await waitFor(
    async () => {
      const recent = (await initial.list())[0]!.health.reconciliation?.recent
        .checked;
      return recent?.scope === 'all-known-eligible' && recent.places === 120
        ? recent
        : undefined;
    },
    {
      description: 'the daily case import and established coverage',
      deadlineMs: 240_000,
      intervalMs: 120,
    },
  );
  await initial.stop();
  // Inject only the fixture's 30 already-proven edit buckets. The associated
  // source, places, roots, hints and checkpoints came through the normal import.
  // The boot hold below confirms this same place epoch for the captured lineage.
  const sql = new Sqlite(f.filename);
  try {
    const daily = sql
      .prepare('SELECT recent_id,daily_ms FROM slack_reconciliation')
      .get() as { recent_id: number; daily_ms: number };
    const live = sql
      .prepare(
        'SELECT access_generation,membership_fence FROM slack_live_state',
      )
      .get() as {
      access_generation: number;
      membership_fence: number;
    };
    expect(daily.daily_ms).toBe(due);
    const epoch = sql.prepare(
      'SELECT epoch FROM source_place_access WHERE place=?',
    );
    const proof = sql.prepare(`INSERT INTO slack_reconciliation_unit
      (id,source_id,place,lane,cycle,state,epoch,from_ms,to_ms,observed_ms,access_generation,membership_fence)
      VALUES (?,?,?,'recent',?,'checked',?,?,?,?,?,?)`);
    sql.transaction(() => {
      for (let i = 1; i <= 30; i++) {
        const place = 'C' + i;
        const basis = epoch.get(place) as { epoch: number };
        proof.run(
          randomUUID(),
          source.id,
          place,
          daily.recent_id,
          basis.epoch,
          from,
          to,
          due - 900_000,
          live.access_generation + 1,
          live.membership_fence,
        );
      }
    })();
  } finally {
    sql.close();
  }
  const sampled = new Map<string, number>();
  const replies: string[] = [];
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: due - 6000,
    afterRead: async (request) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (request.method === 'conversations.replies')
        replies.push(request.channel + '/' + request.ts);
      const edit =
        request.method === 'conversations.history' &&
        request.oldest === slackTime(from) &&
        request.latest === slackTime(to);
      if (edit) {
        sampled.set(request.channel, (sampled.get(request.channel) ?? 0) + 1);
      }
    },
  });
  await hello(client);
  // Open and drain the real restart gap before making the older changes
  // visible. Neither gap recovery nor legacy thread discovery should get
  // credit for recovering the daily fixture's edit and replies.
  await waitFor(
    () =>
      query<{ n: number }>(
        f.filename,
        "SELECT count(*) AS n FROM slack_catch_up_run WHERE state IN ('waiting','active')",
      )[0]?.n === 0
        ? true
        : undefined,
    {
      description: 'the restart gap and initial thread discovery to drain',
      deadlineMs: 90_000,
      intervalMs: 80,
    },
  );
  expect(replies).toHaveLength(0);
  expect(sampled.size).toBe(0);
  const edited = {
    ...rows[0]!,
    text: 'Edited by the provider',
    edited: { ts: slackTime(start) },
  };
  workspace.messages.set('C0', [edited, ...rows.slice(1)]);
  for (const place of workspace.places) {
    for (const [i, root] of rows.slice(0, 2).entries()) {
      workspace.threads.set(place.id + '/' + root.ts, [
        place.id === 'C0' && i === 0 ? edited : root,
        {
          ts: slackTime(from + 3_600_000 + i),
          thread_ts: root.ts,
          text: 'Older reply',
        },
      ]);
    }
  }
  const recoveredBefore = (await client.list())[0]!.health.reconciliation!
    .recovered.count;
  await client.database.advanceConversationFixtureClock(6000);
  await waitFor(
    async (signal) => {
      const cycle = query<{
        deep_id: number;
        deep_target_ms: number | null;
        running: number;
      }>(
        f.filename,
        `SELECT deep_id, deep_target_ms, EXISTS (
           SELECT 1 FROM jobs WHERE type='slack.reconcile' AND state='running'
         ) AS running FROM slack_reconciliation`,
      )[0]!;
      if (!cycle.deep_id) return;
      expect(cycle.deep_id).toBe(1);
      if (cycle.deep_target_ms === null) return true;
      expect(cycle.deep_target_ms).toBe(target);
      // Drive pacing from the committed ledger, without queueing a Sources
      // projection read on the writer for every clock step. A pump can own a
      // Jobs claim before it assigns an owner to a provider unit.
      signal.throwIfAborted();
      if (!cycle.running)
        await client.database.advanceConversationFixtureClock(6000);
    },
    {
      description: 'daily 120-place selection',
      deadlineMs: 300_000,
      intervalMs: 20,
    },
  );
  const status = (await client.list())[0]!.health.reconciliation!;
  const older = status.older;
  expect(older.edits.phase).toBe('complete');
  expect(older.replies.phase).toBe('complete');
  expect(status.recovered.count).toBe(recoveredBefore + 240);
  expect(older.edits.selected).toBe(120);
  expect(older.replies.selected).toBe(240);
  expect(sampled.size).toBe(90);
  expect(new Set(sampled.values())).toEqual(new Set([1]));
  expect(
    [...sampled.keys()].some(
      (id) => Number(id.slice(1)) > 0 && Number(id.slice(1)) <= 30,
    ),
  ).toBe(false);
  expect(replies).toHaveLength(240);
  expect(new Set(replies).size).toBe(240);
  expect(
    replies.every((key) =>
      rows.slice(0, 2).some((row) => key.endsWith('/' + row.ts)),
    ),
  ).toBe(true);
  expect(
    query(
      f.filename,
      'SELECT text FROM source_messages WHERE identifier=?',
      'C0/' + edited.ts,
    ),
  ).toEqual([{ text: 'Edited by the provider' }]);
  expect(
    query(
      f.filename,
      "SELECT count(*) AS n FROM source_messages WHERE text='Older reply'",
    ),
  ).toEqual([{ n: 240 }]);
}, 720_000);

test('limits_rate_floors_and_permission_changes_preserve_coverage', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  const now = Date.now() - 30_000;
  const upper = now - 120_000;
  const stamp = slackTime(upper - 60_000);
  const existing = { ts: stamp, text: 'Already imported', user: 'UPRIYA' };
  for (let i = 0; i < 5; i++) {
    const id = 'C' + i;
    if (i) workspace.places.push({ ...workspace.places[0]!, id });
    workspace.messages.set(id, i === 2 ? [existing] : []);
  }
  f.slack.history.workspace = workspace;
  const expiredPage = pause();
  const revokedPage = pause();
  cleanups.push(async () => {
    expiredPage.release();
    revokedPage.release();
  });
  const cursors: string[] = [];
  const rate = () =>
    query<{ retry_at_ms: number }>(
      f.filename,
      "SELECT retry_at_ms FROM slack_method_delay WHERE method='conversations.history'",
    )[0]?.retry_at_ms;
  let rateSentAt: number | undefined;
  let rateReceivedAt: number | undefined;
  let limitedHistory = 0;
  let publicPage = 0;
  let publicFinishedDuringDelay = false;
  const readUnits = () =>
    query<{
      place: string;
      from_ms: number;
      to_ms: number;
      state: string;
      reason: string | null;
      attempts: number;
      slice_attempts: number;
      deadline_ms: number;
      due_ms: number;
      failures: number;
      owner: string | null;
    }>(
      f.filename,
      `SELECT place,from_ms,to_ms,state,reason,attempts,slice_attempts,
                            deadline_ms,due_ms,failures,owner
                     FROM slack_reconciliation_unit WHERE lane='recent' AND to_ms=?
                     ORDER BY place,from_ms`,
      upper,
    );
  const unit = (place: string) =>
    readUnits().find((row) => row.place === place);
  const historyReads: { place: string; floor: number }[] = [];
  f.slack.history.override = (method, form) => {
    if (method === 'users.conversations' && form.get('types') === 'im') {
      const cursor = form.get('cursor')!;
      cursors.push(cursor);
      return cursor
        ? { body: { ok: false, error: 'invalid_cursor' } }
        : {
            body: {
              ok: true,
              channels: [],
              has_more: true,
              response_metadata: { next_cursor: 'P1' },
            },
          };
    }
    if (
      method === 'users.conversations' &&
      form.get('types') === 'public_channel'
    ) {
      // Keep this traversal runnable until history actually commits a rate floor.
      const floor = rate();
      if (!floor)
        return {
          body: {
            ok: true,
            channels: [],
            has_more: true,
            response_metadata: { next_cursor: 'P' + ++publicPage },
          },
        };
      publicFinishedDuringDelay = Date.now() < floor;
      return { body: { ok: true, channels: workspace.places } };
    }
    if (
      method === 'conversations.history' &&
      form.get('latest') === slackTime(upper)
    ) {
      const channel = form.get('channel');
      if (channel === 'C0' || channel === 'C3')
        return {
          body: {
            ok: true,
            messages: [{ ...existing, text: 'Must not publish' }],
          },
        };
      if (channel === 'C1')
        return {
          body: { ok: true, messages: [], has_more: true }, // No continuation.
        };
      if (channel === 'C2')
        return { body: { ok: false, error: 'retention_policy' } };
      if (channel === 'C4') {
        rateSentAt = Date.now();
        limitedHistory++;
        return {
          status: 429,
          retryAfter: '120',
          body: { ok: false, error: 'ratelimited' },
        };
      }
    }
    return undefined;
  };
  const first = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: async (request, _slot, signal) => {
      if (request.method !== 'conversations.history' || !request.reconciliation)
        return;
      const { channel: place } = request;
      const floor = query<{ history_floor: number }>(
        f.filename,
        'SELECT history_floor FROM slack_reconciliation',
      )[0]!.history_floor;
      historyReads.push({ place, floor });
      if (place === 'C0') await expiredPage.read(signal);
      if (place === 'C3') await revokedPage.read(signal);
      if (place === 'C4') rateReceivedAt = Date.now();
    },
  });
  const source = connected((await first.request(tokens, 'POST', pair)).body);
  const socket = await hello(first);
  const discoveryUnit = (root: string) =>
    query<{
      cursor: string;
      state: string;
      attempts: number;
      owner: string | null;
    }>(
      f.filename,
      `SELECT cursor,state,attempts,owner FROM slack_reconciliation_unit
                 WHERE lane='discovery' AND root=?`,
      root,
    )[0];
  const message = (place: string) =>
    query(
      f.filename,
      'SELECT deleted,text FROM source_messages WHERE identifier=?',
      place + '/' + stamp,
    );
  await until(
    'the positive history result is held and an empty page saves its cursor',
    () =>
      historyReads.at(-1)?.place === 'C0' &&
      discoveryUnit('im')?.cursor === 'P1',
  );
  expect(discoveryUnit('im')).toMatchObject({
    state: 'pending',
    cursor: 'P1',
    attempts: 1,
  });
  expect(message('C2')).toEqual([{ deleted: 0, text: existing.text }]);
  const held = unit('C0')!;
  const deadline = now + 90_000;
  expect(held).toMatchObject({
    to_ms: upper,
    deadline_ms: deadline,
    attempts: 1,
    slice_attempts: 1,
  });
  expect(held.from_ms).toBeLessThan(upper - 60_000);
  await first.database.advanceConversationFixtureClock(90_000, true);
  expiredPage.release();
  await until(
    'the expired positive is deferred and the malformed terminal page is limited',
    () => unit('C0')?.failures === 1 && unit('C1')?.state === 'limited',
  );
  expect(unit('C0')).toMatchObject({
    state: 'pending',
    reason: 'retry',
    failures: 1,
    due_ms: deadline + 15_000,
    attempts: 1,
    owner: null,
    deadline_ms: 0,
    slice_attempts: 0,
  });
  expect(message('C0')).toEqual([]);

  await first.database.advanceConversationFixtureClock(6000);
  await until(
    'retention marks the exact span limited',
    () => unit('C2')?.state === 'limited',
  );
  for (const place of ['C1', 'C2'])
    expect(unit(place)).toMatchObject({
      from_ms: held.from_ms,
      to_ms: upper,
      state: 'limited',
      reason: 'provider-limit',
      attempts: 1,
      owner: null,
    });
  await first.database.advanceConversationFixtureClock(6000);
  await until(
    'a second valid history result is held',
    () => historyReads.at(-1)?.place === 'C3',
  );
  const access = () =>
    query<{ visible: number; epoch: number }>(
      f.filename,
      'SELECT visible,epoch FROM source_place_access WHERE place=?',
      'C3',
    )[0]!;
  const previousAccess = access();
  expect(previousAccess.visible).toBe(1);
  workspace.places.splice(
    workspace.places.findIndex(({ id }) => id === 'C3'),
    1,
  );
  socket.deliver('reconciliation-access-loss', 'EvReconciliationAccessLoss', {
    type: 'member_left_channel',
    channel: 'C3',
    user: 'UPRIYA',
    event_ts: slackTime(Date.now()),
  });
  await acked(socket, 'reconciliation-access-loss');
  expect(access().visible).toBe(0);
  expect(access().epoch).toBeGreaterThan(previousAccess.epoch);
  revokedPage.release();
  await first.database.advanceConversationFixtureClock(6000);
  await until(
    'a later history attempt commits Retry-After',
    () => rate() !== undefined && unit('C4')?.due_ms === rate(),
  );
  expect(message('C3')).toEqual([]);
  expect(unit('C3')).toMatchObject({
    from_ms: held.from_ms,
    to_ms: upper,
    state: 'pending',
    attempts: 1,
  });
  const floor = rate()!;
  expect(unit('C4')).toMatchObject({
    state: 'pending',
    reason: 'retry',
    due_ms: floor,
    attempts: 1,
    slice_attempts: 0,
  });
  expect(floor).toBeGreaterThanOrEqual(rateSentAt! + 120_000);
  expect(floor).toBeLessThanOrEqual(rateReceivedAt! + 120_000);
  const providerHistoryCalls = () =>
    f.slack.historyCalls.filter(
      ({ method }) => method === 'conversations.history',
    ).length;
  const callsAtRateLimit = providerHistoryCalls();
  expect(historyReads).toEqual([
    { place: 'C0', floor: now + 6000 },
    ...['C1', 'C2', 'C3', 'C4'].map((place, i) => ({
      place,
      floor: deadline + (i + 1) * 6000,
    })),
  ]);
  // Advance just the admission clock; the real Slack Retry-After is still in
  // the future. Discovery must commit while history cannot spend another call.
  const discoverySettled = () =>
    discoveryUnit('public_channel')?.state === 'checked' &&
    discoveryUnit('im')?.state === 'limited';
  const settledDiscoveryAttempts = () =>
    query<{ n: number }>(
      f.filename,
      "SELECT sum(attempts) AS n FROM slack_reconciliation_unit WHERE lane='discovery' AND owner IS NULL",
    )[0]!.n;
  let restartAt = deadline + 18_000;
  for (let i = 0; i < 6 && !discoverySettled(); i++) {
    const before = settledDiscoveryAttempts();
    await first.database.advanceConversationFixtureClock(6000);
    restartAt += 6000;
    await until(
      'discovery commits independently of history',
      () => settledDiscoveryAttempts() > before || discoverySettled(),
    );
  }
  expect(discoverySettled()).toBe(true);
  expect(publicFinishedDuringDelay).toBe(true);
  // The membership event can invalidate an earlier cursor generation. The
  // final generation must still follow its empty page and use only one reset.
  expect(cursors.slice(-4)).toEqual(['', 'P1', '', 'P1']);
  expect(limitedHistory).toBe(1);
  expect(historyReads).toHaveLength(5);
  const status = (await first.list())[0]!.health.reconciliation!;
  expect(status.recovered.count).toBe(0);
  expect(status.recent).toMatchObject({
    phase: 'delayed',
    checked: null,
    discovery: 'partial',
    retryAt: floor,
  });
  expect(status.recent.intervals).toContainEqual({
    from: held.from_ms,
    to: upper,
    reason: 'provider-limit',
    retryAt: unit('C2')!.due_ms,
  });
  const partial = readUnits().filter((row) => row.state === 'limited');
  expect(partial.map(({ place }) => place)).toEqual(['C1', 'C2']);
  await first.stop();
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: restartAt,
  });
  await hello(client);
  expect(rate()).toBe(floor);
  expect(readUnits().filter((row) => row.state === 'limited')).toEqual(partial);
  expect((await client.request(route(source.id, 'sync'), 'POST')).status).toBe(
    202,
  );
  expect(
    (await client.list())[0]!.health.reconciliation?.recent.checked,
  ).toBeNull();
  expect(message('C0')).toEqual([]);
  expect(message('C3')).toEqual([]);
  expect(message('C2')).toEqual([{ deleted: 0, text: existing.text }]);
  expect(providerHistoryCalls()).toBe(callsAtRateLimit);
  expect(limitedHistory).toBe(1);
  expect(
    await client.request(route(source.id, 'disconnect'), 'POST'),
  ).toMatchObject({ status: 204 });
  expect(await client.request(route(source.id, 'sync'), 'POST')).toMatchObject({
    status: 409,
  });
  expect(
    query(f.filename, 'SELECT source_id FROM slack_reconciliation'),
  ).toEqual([]);
}, 120_000);

test('a newer limited span preserves checked coverage and does not replay later windows', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(2);
  workspace.messages.clear();
  workspace.threads.clear();
  for (const place of workspace.places) workspace.messages.set(place.id, []);
  f.slack.history.workspace = workspace;
  const start = Date.now() + 6000;
  const frontier = start - 120_000;
  const hole = frontier - 120_000;
  const blocked = workspace.places[0]!.id;
  const calls: string[] = [];
  let elapsed = 0;
  let restrict = false;
  f.slack.history.override = (method, form) =>
    restrict &&
    method === 'conversations.history' &&
    form.get('channel') === blocked &&
    form.get('oldest') === slackTime(hole)
      ? { body: { ok: true, is_limited: true, messages: [] } }
      : undefined;
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: start,
    afterRead: async (request) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (
        request.method === 'conversations.history' &&
        request.channel === blocked
      )
        calls.push(request.oldest);
      elapsed += 6000;
      await client.database.advanceConversationFixtureClock(6000);
    },
  });
  const source = connected((await client.request(tokens, 'POST', pair)).body);
  await hello(client);
  const recent = async () =>
    (await client.list())[0]!.health.reconciliation!.recent;
  const complete = await waitFor(
    async () => {
      const { checked } = await recent();
      return checked?.scope === 'all-known-eligible' && checked.to === frontier
        ? checked
        : undefined;
    },
    {
      description: 'clean coverage of both places',
      deadlineMs: 5000,
      intervalMs: 50,
    },
  );
  restrict = true;
  calls.length = 0;
  const later = start + 12 * 3_600_000;
  await client.database.advanceConversationFixtureClock(
    later - start - elapsed,
  );
  const partial = await waitFor(
    async () => {
      const status = await recent();
      return status.phase === 'partial' &&
        status.intervals.some((span) => span.from === hole)
        ? status
        : undefined;
    },
    {
      description: 'the newer target to settle with a limit',
      deadlineMs: 5000,
      intervalMs: 50,
    },
  );
  expect(partial.checked).toEqual(complete);
  expect(partial.oldestPendingAt).toBe(hole);
  expect(calls).toEqual(
    [0, 1, 2].map((i) => slackTime(hole + i * 6 * 3_600_000)),
  );
  const sync = await client.request(route(source.id, 'sync'), 'POST');
  expect(sync).toMatchObject({ status: 202, body: { outcome: 'queued' } });
  await until(
    'only the newly extended history to be requested',
    () => calls.length > 3,
  );
  expect(calls.slice(3)).toEqual([slackTime(later - 120_000)]);
  expect((await recent()).checked).toEqual(complete);
}, 45_000);

test('large_workspace_resumes_discovery_and_rotates_busy_places', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  const ordinary = workspace.places[0]!,
    dm = workspace.places[2]!;
  workspace.places.splice(0, workspace.places.length, ordinary, dm);
  workspace.messages.clear();
  workspace.threads.clear();
  workspace.messages.set(ordinary.id, []);
  workspace.messages.set(dm.id, []);
  f.slack.history.workspace = workspace;
  const now = Date.now() + 5000;
  const target = now - 120_000;
  const stamp = slackTime(now - 180_000);
  const other = Array.from({ length: 117 }, (_, i) => ({
    ...ordinary,
    id: 'C' + (i + 1),
  }));
  for (const place of other) workspace.messages.set(place.id, []);
  workspace.messages.set('DSELF', [{ ts: stamp, text: 'Late self-DM' }]);
  const content: string[] = [];
  const discovery: string[] = [];
  f.slack.history.override = (method, form) => {
    const cursor = form.get('cursor')!;
    if (
      method === 'users.conversations' &&
      form.get('types') === 'public_channel'
    ) {
      discovery.push(cursor);
      const page = cursor ? Number(cursor.slice(1)) : 0;
      if (page < 6)
        return {
          body: {
            ok: true,
            channels: [],
            has_more: true,
            response_metadata: { next_cursor: 'P' + (page + 1) },
          },
        };
      return { body: { ok: true, channels: other } };
    }
    if (method === 'users.conversations' && form.get('types') === 'im')
      return {
        body: {
          ok: true,
          channels: [dm, { ...dm, id: 'DSELF', user: 'UPRIYA' }],
        },
      };
    if (
      method === 'conversations.history' &&
      form.get('latest') === slackTime(target) &&
      form.get('channel') === dm.id
    ) {
      const page = cursor ? Number(cursor.slice(1)) : 0;
      const lower = Math.round(Number(form.get('oldest')) * 1000);
      return {
        body: {
          ok: true,
          messages: [
            {
              ts: slackTime(lower + 1000 + page),
              text: 'Busy DM page ' + page,
            },
          ],
          has_more: page < 4,
          response_metadata: { next_cursor: page < 4 ? 'P' + (page + 1) : '' },
        },
      };
    }
    return undefined;
  };
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: async (request) => {
      if (!('reconciliation' in request && request.reconciliation)) return;
      if (request.method === 'conversations.history')
        content.push(request.channel);
      await client.database.advanceConversationFixtureClock(6000);
    },
  });
  await client.request(tokens, 'POST', pair);
  await hello(client);
  await until('independent member cursor and both history tiers', () => {
    const dms = content.filter((id) => id === dm.id);
    return (
      discovery.length >= 7 && dms.length >= 5 && content.includes(ordinary.id)
    );
  });
  expect(discovery.slice(0, 7)).toEqual([
    '',
    'P1',
    'P2',
    'P3',
    'P4',
    'P5',
    'P6',
  ]);
  expect(content.indexOf(ordinary.id)).toBeLessThan(10);
  await until(
    'late-discovered places to be scheduled',
    () =>
      query(f.filename, 'SELECT place FROM slack_reconciliation_place')
        .length === 120,
  );
  expect(
    query(
      f.filename,
      "SELECT visible FROM source_place_access WHERE place='C0'",
    ),
  ).toEqual([{ visible: 1 }]);
}, 45_000);

test('daily sampling restores an older reply and edit while the socket stays healthy', async () => {
  const f = await fixture(true),
    workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const bucket = 6 * 3_600_000,
    day = 86_400_000;
  const start = Math.ceil((Date.now() + 5000) / bucket) * bucket + 3_600_000;
  const root = slackTime(start - 6 * day + 900_000);
  const child = slackTime(start - 5 * day);
  const original = {
    ts: root,
    text: 'An older root',
    reply_count: 1,
    user: 'UPRIYA',
  };
  workspace.messages.set('C0', [original]);
  workspace.threads.set('C0/' + root, [original]);
  const client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: start,
    afterRead: async (request) => {
      if ('reconciliation' in request && request.reconciliation)
        await client.database.advanceConversationFixtureClock(6000);
    },
  });
  await client.request(tokens, 'POST', pair);
  await hello(client);
  await until('initial import and legacy thread discovery', () => {
    const gap = query<{ state: string }>(
      f.filename,
      "SELECT state FROM slack_catch_up_run WHERE kind='initial-thread-discovery'",
    )[0];
    return gap?.state === 'complete';
  });
  const changed = {
    ...original,
    text: 'Edited older root',
    edited: { ts: slackTime(start) },
  };
  workspace.messages.set('C0', [changed]);
  workspace.threads.set('C0/' + root, [
    changed,
    { ts: child, thread_ts: root, text: 'One older reply' },
  ]);
  await client.database.advanceConversationFixtureClock(day);
  const status = await waitFor(
    async () => {
      const state = (await client.list())[0]!.health.reconciliation!;
      return state.older.edits.phase === 'complete' &&
        state.older.replies.phase === 'complete'
        ? state
        : undefined;
    },
    {
      description: 'older reply and edit without a delivery gap',
      deadlineMs: 30_000,
      intervalMs: 50,
    },
  );
  expect(status.gap).toBeNull();
  expect(status.recovered.count).toBe(1);
  expect(
    query(
      f.filename,
      'SELECT text FROM source_messages WHERE identifier=?',
      'C0/' + root,
    ),
  ).toEqual([{ text: 'Edited older root' }]);
}, 45_000);
