// Split from source-reconciliation.int.test.ts (#182) so the hosted shards can
// balance it: this one case was about half of that file's time.
import { randomUUID } from 'node:crypto';
import Sqlite from 'better-sqlite3';
import { waitFor } from '../wait-for.test-support.js';
import { expect, test } from 'vitest';
import { slackTime } from '@accomplice/source-slack';
import {
  connected,
  fixture,
  hello,
  pair,
  query,
  syntheticHistory,
  tokens,
} from './sources.test-support.js';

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
  const setup = new Sqlite(f.filename);
  try {
    // The daily case needs each place's messages and thread hints, not 3,600
    // reads of days that hold none. Import every day that has a message and
    // record the empty ones as read, with the proof reconciliation continues from.
    setup.exec(`CREATE TRIGGER test_skip_empty_days AFTER INSERT ON slack_history_page
      WHEN NEW.phase='history' AND NOT EXISTS (
        SELECT 1 FROM slack_history_run r
        JOIN json_each('${JSON.stringify(rows.map((row) => Number(row.ts) * 1000))}') m
          ON m.value>=r.window_ms AND m.value<r.window_to_ms
        WHERE r.id=NEW.run_id
      ) BEGIN
        UPDATE slack_history_page SET state='covered', history_proof=(
          SELECT json_object('binding', l.binding, 'epoch', a.epoch,
            'from', r.window_ms, 'to', r.window_to_ms, 'admitted', NEW.created_at_ms)
          FROM slack_history_run r
          JOIN slack_live_state l ON l.source_id=r.source_id
          JOIN source_place_access a ON a.source_id=r.source_id AND a.place=NEW.place_id
          WHERE r.id=NEW.run_id
        ) WHERE id=NEW.id;
      END;`);
  } finally {
    setup.close();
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
  // Every selected thread is still read. Saving a reply is what takes time, so
  // only every third place has new ones, across the reused and sampled places.
  const replied = workspace.places.filter((_, i) => i % 3 === 0);
  const newReplies = replied.length * 2;
  expect(newReplies).toBe(80);
  for (const place of replied) {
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
  expect(status.recovered.count).toBe(recoveredBefore + newReplies);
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
      `SELECT m.text, b.markdown FROM source_messages m
        JOIN source_message_bodies b ON b.message_id=m.id WHERE m.identifier=?`,
      'C0/' + edited.ts,
    ),
  ).toEqual([
    { text: 'Edited by the provider', markdown: 'Edited by the provider' },
  ]);
  expect(
    query(
      f.filename,
      `SELECT count(*) AS n FROM source_messages m
        JOIN source_message_bodies b ON b.message_id=m.id
        WHERE m.text='Older reply' AND b.markdown='Older reply'`,
    ),
  ).toEqual([{ n: newReplies }]);
}, 720_000);
