import { slackTime } from '@accomplice/source-slack';
import { expect, test } from 'vitest';
import {
  query,
  liveTestTimeoutMs,
  until,
  acked,
  hello,
  liveAgain,
  pause,
} from './sources.test-support.js';
import { liveGapFixture, gapMessage } from './source-live-gap.test-support.js';

test.each(['partial', 'permission-denied', 'rate-limited'] as const)(
  'a %s history traversal cannot prove absence',
  async (mode) => {
    const f = await liveGapFixture();
    const before = gapMessage(f.filename, f.place, f.stamp);
    expect(before).toMatchObject({ markdown: f.candidate.text });
    let attempts = 0;
    f.slack.history.override = (method, form) => {
      if (method !== 'conversations.history') return;
      attempts++;
      if (mode === 'partial')
        return form.get('cursor')
          ? { body: { ok: true, messages: [] } }
          : {
              body: {
                ok: true,
                is_limited: true,
                messages: [],
                response_metadata: { next_cursor: 'P1' },
              },
            };
      if (mode === 'rate-limited' && attempts === 1)
        return {
          status: 429,
          retryAfter: '2',
          body: { ok: false, error: 'ratelimited' },
        };
      return { body: { ok: false, error: 'not_in_channel' } };
    };
    const client = await f.restart({ live: true, history: true });
    await hello(client);
    if (mode === 'rate-limited') {
      await until('the rate-limit delay to be reported', async () => {
        const health = (await client.list())[0]!.health;
        return (
          health.live.status === 'behind' &&
          typeof health.rateLimitDelay?.retryAt === 'number'
        );
      });
      expect(attempts).toBe(1);
      expect(gapMessage(f.filename, f.place, f.stamp)?.deleted).toBe(0);
    }
    const health = await liveAgain(client);
    expect(attempts).toBe(mode === 'permission-denied' ? 1 : 2);
    expect(gapMessage(f.filename, f.place, f.stamp)).toEqual(before);
    expect(health.coverageLimits?.map((x) => x.kind)).toEqual(
      expect.arrayContaining(['gap-read-limited', 'gap-edits-deletions']),
    );
  },
  liveTestTimeoutMs,
);

test(
  'clears both bodies for tombstones and revives only inferred deletions',
  async () => {
    const f = await liveGapFixture(true);
    const before = gapMessage(f.filename, f.place, f.stamp)!;
    expect(before).toMatchObject({ markdown: f.candidate.text });
    const held = pause();
    let observed = false;
    const client = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'conversations.history' && !observed) {
          observed = true;
          await held.read(signal);
        }
      },
    });
    const socket = await hello(client);
    await until('the held history read', () => observed);
    const historyCandidates = query<{ native_id: string }>(
      f.filename,
      `
    SELECT e.native_id FROM slack_scan_evidence e
      JOIN slack_catch_up_step s ON s.id=e.step_id
      WHERE s.kind='history' AND s.place=? AND e.version IS NOT NULL`,
      f.place,
    );
    expect(historyCandidates).toEqual([{ native_id: f.place + '/' + f.stamp }]);
    expect(gapMessage(f.filename, f.place, f.reply)?.deleted).toBe(0);
    held.release();

    await liveAgain(client);
    const inferred = gapMessage(f.filename, f.place, f.stamp)!;
    expect(inferred).toMatchObject({
      id: before.id,
      deleted: 1,
      original_missing: 0,
      text: null,
      markdown: null,
      evidence: null,
    });
    expect(JSON.parse(inferred.source_version)).toMatchObject({
      kind: 'inferred-deleted',
    });
    expect(gapMessage(f.filename, f.place, f.reply)?.deleted).toBe(0);
    const explicit = slackTime(f.from + 80_000);
    socket.deliver('explicit', 'EvExplicit', {
      type: 'message',
      channel: f.place,
      subtype: 'message_deleted',
      deleted_ts: explicit,
      event_ts: slackTime(Date.now()),
    });
    await acked(socket, 'explicit');
    socket.deliver('old', 'EvOldOriginal', {
      type: 'message',
      channel: f.place,
      ts: f.stamp,
      text: 'Old delivery cannot repair inference',
    });
    await acked(socket, 'old');
    expect(gapMessage(f.filename, f.place, f.stamp)).toEqual(inferred);

    f.slack.history.workspace!.messages.set(f.place, [
      { ts: f.stamp, text: 'Later proof of existence' },
      { ts: explicit, text: 'Provider copy of explicitly deleted message' },
    ]);
    await client.database.fetchSlackOriginals({
      place: { sourceId: f.saved.id, identifier: f.place },
      from: f.from,
      to: f.from + 120_000,
    });
    const repaired = gapMessage(f.filename, f.place, f.stamp)!;
    expect(repaired).toMatchObject({
      id: inferred.id,
      text: 'Later proof of existence',
      deleted: 0,
      original_missing: 0,
      markdown: 'Later proof of existence',
    });
    expect(JSON.parse(repaired.evidence!)).toMatchObject({
      revision: JSON.parse(repaired.source_version),
      original: { text: repaired.text },
    });
    const terminal = gapMessage(f.filename, f.place, explicit)!;
    expect(terminal).toMatchObject({
      deleted: 1,
      text: null,
      markdown: null,
      evidence: null,
    });
    expect(JSON.parse(terminal.source_version)).toMatchObject({
      kind: 'deleted',
    });
  },
  liveTestTimeoutMs,
);

test.each([
  'new live edit',
  'new observation of identical text',
  'revoked and regained access',
] as const)(
  'stale gap evidence cannot delete a record after %s',
  async (change) => {
    const f = await liveGapFixture();
    const held = pause();
    let observed = false;
    const client = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'conversations.history' && !observed) {
          observed = true;
          await held.read(signal);
        }
      },
    });
    const socket = await hello(client);
    await until('the held history read', () => observed);
    expect(
      query(
        f.filename,
        'SELECT native_id FROM slack_scan_evidence WHERE version IS NOT NULL',
      ),
    ).toEqual([{ native_id: f.place + '/' + f.stamp }]);
    const send = async (id: string, event: object) => {
      socket.deliver(id, id, event);
      await acked(socket, id);
    };
    const message = {
      type: 'message',
      channel: f.place,
      ts: f.stamp,
      text: f.candidate.text,
    };
    if (change === 'revoked and regained access') {
      const revision = slackTime(Date.now());
      await send('leave', {
        type: 'member_left_channel',
        channel: f.place,
        user: 'UPRIYA',
        event_ts: revision,
      });
      await send('join', {
        type: 'member_joined_channel',
        channel: f.place,
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          f.place,
        ),
      ).toEqual([{ visible: 1 }]);
    } else if (change === 'new live edit') {
      const edited = slackTime(Date.now());
      await send('edit', {
        ...message,
        subtype: 'message_changed',
        event_ts: edited,
        message: { ts: f.stamp, text: 'New live edit', edited: { ts: edited } },
      });
    } else await send('same', message);
    held.release();
    await liveAgain(client);
    const winner = gapMessage(f.filename, f.place, f.stamp)!;
    const text =
      change === 'new live edit' ? 'New live edit' : f.candidate.text;
    expect(winner).toMatchObject({
      id: f.rows.find((row) => row.identifier === f.place + '/' + f.stamp)!.id,
      deleted: 0,
      text,
      markdown: text,
    });
    expect(JSON.parse(winner.evidence!).original).toEqual({ text });
  },
  liveTestTimeoutMs,
);
