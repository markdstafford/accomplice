import { isDeepStrictEqual } from 'node:util';
import Sqlite from 'better-sqlite3';
import { slackTime } from '@accomplice/source-slack';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  connected,
  query,
  settle,
  until,
  hello,
} from './sources.test-support.js';

// Restart from a synthetic older durable point; the new worker still uses its
// actual clock, job leases, dedicated access lane and bound user-token bridge.
async function liveGapFixture(includeReply = false) {
  const f = await fixture(true);
  const from = Date.now() - 60 * 60_000;
  const stamp = slackTime(from + 60_000);
  const reply = slackTime(from + 70_000);
  const root = slackTime(from - 60 * 86_400_000);
  const place = 'C0';
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.threads.clear();
  const candidate = {
    ts: stamp,
    user: 'UOTHER',
    text: 'Previously observed candidate',
  };
  const threadReply = {
    ts: reply,
    thread_ts: root,
    text: 'Reply not in ordinary history',
  };
  workspace.messages.set(
    place,
    includeReply ? [candidate, threadReply] : [candidate],
  );
  if (includeReply)
    workspace.threads.set(place + '/' + root, [
      { ts: root, text: 'Pre-window root' },
      threadReply,
    ]);
  f.slack.history.workspace = workspace;

  const initial = await f.restart({ live: true, history: true });
  const saved = connected((await initial.request(tokens, 'POST', pair)).body);
  await hello(initial);
  const rows = await waitFor(() => {
    const rows = query<{ id: string; identifier: string }>(
      f.filename,
      'SELECT id,identifier FROM source_messages WHERE place_id=? ORDER BY timestamp',
      place,
    );
    if (rows.length === (includeReply ? 3 : 1)) return rows;
  }, settle('the initial live import'));
  await until('initial thread discovery to complete', () =>
    isDeepStrictEqual(
      query(
        f.filename,
        "SELECT state FROM slack_catch_up_run WHERE kind='initial-thread-discovery'",
      ),
      [{ state: 'complete' }],
    ),
  );
  // Pairing also schedules one reconciliation read. Left waiting, it would run
  // after the restart and be counted with the gap recovery's own reads.
  await until('the first scheduled reconciliation read', () =>
    isDeepStrictEqual(
      query(
        f.filename,
        "SELECT state FROM slack_reconciliation_unit WHERE lane='recent'",
      ),
      [{ state: 'checked' }],
    ),
  );
  await initial.stop();
  const sqlite = new Sqlite(f.filename);
  try {
    sqlite
      .prepare('UPDATE slack_live_state SET confirmed_ms=?, gap_start_ms=NULL')
      .run(from);
  } finally {
    sqlite.close();
  }
  workspace.messages.set(place, []);
  workspace.threads.clear();
  return { ...f, from, stamp, reply, root, candidate, place, saved, rows };
}

function gapMessage(filename: string, place: string, ts: string) {
  return query<{
    id: string;
    text: string | null;
    deleted: number;
    original_missing: number;
    source_version: string;
    markdown: string | null;
    evidence: string | null;
  }>(
    filename,
    `SELECT m.id,m.text,m.deleted,m.original_missing,m.source_version,b.markdown,b.evidence
     FROM source_messages m LEFT JOIN source_message_bodies b ON b.message_id=m.id
     WHERE m.place_id=? AND m.timestamp=?`,
    place,
    ts,
  )[0];
}
function gapSteps(filename: string) {
  return query<{ kind: string; state: string; cursor: string; job_id: number }>(
    filename,
    `
    SELECT s.kind,s.state,s.cursor,s.job_id FROM slack_catch_up_step s
    JOIN slack_catch_up_run r ON r.id=s.run_id WHERE r.kind='gap' AND r.state='active'`,
  );
}

function sparseLocale(
  channel: string,
  original: { ts: string; user: string; text: string },
) {
  const message = {
    type: 'message',
    ts: original.ts,
    user: original.user,
    text: original.text,
  };
  return {
    type: 'message',
    subtype: 'message_changed',
    channel,
    hidden: true,
    event_ts: slackTime(Date.now()),
    message: { ...message, locale: 'en-US' },
    previous_message: { ...message },
  };
}

export { liveGapFixture, gapMessage, gapSteps, sparseLocale };
