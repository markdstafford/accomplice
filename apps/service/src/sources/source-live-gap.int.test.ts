import { slackTime } from '@accomplice/source-slack';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  groupingTransport,
  installGroupingRoute,
} from '../grouping.test-support.js';
import {
  query,
  waitForPlacement,
  liveTestTimeoutMs,
  until,
  acked,
  hello,
  liveAgain,
  pause,
} from './sources.test-support.js';
import { liveGapFixture, gapMessage } from './source-live-gap.test-support.js';

test.each([false, true])(
  'an actual access barrier owns the model wait (membership withdrawn: %s)',
  async (withdrawn) => {
    const f = await liveGapFixture();
    await waitForPlacement(f.filename);
    const id = f.rows[0]!.id;
    const address = query<{ address: string }>(
      f.filename,
      'SELECT address FROM conversation_serving_members WHERE message_id=?',
      id,
    )[0]!.address;
    const store = new ApplicationDatabase(f.filename);
    try {
      store.transaction((tx) => installGroupingRoute(tx));
    } finally {
      store.close();
    }
    const workspace = f.slack.history.workspace!;
    workspace.messages.set(f.place, [f.candidate]);
    if (withdrawn) workspace.places.splice(0);
    const barrier = pause();
    let captured = false;
    let calls = 0;
    const fake = groupingTransport(() => {
      throw new Error('No grouping candidates');
    });
    const client = await f.restart({
      live: true,
      history: true,
      conversations: true,
      async generatedProvider(input, init) {
        const data = String(init?.body);
        if (data.includes('Evaluate the latest evidence')) calls++;
        if (data.includes('Conversation task conversation-summary'))
          return Response.json({
            choices: [
              {
                finish_reason: 'stop',
                message: { content: '{"summary":"Fixture summary"}' },
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 4 },
          });
        return fake(input, init);
      },
      async afterRead(request, _slot, signal) {
        if (request.method !== 'users.conversations' || captured) return;
        captured = true;
        await barrier.read(signal);
      },
    });
    try {
      await hello(client);
      await until('the real gap access scan is held', () => captured);
      const identity = (identifier: string) => ({
        sourceId: f.saved.id,
        identifier,
      });
      const edited = slackTime(Date.now());
      const text = 'Current model input while the gap is held';
      await client.database.conversationFixture({
        kind: 'grouping-inputs',
        messages: [
          {
            ...identity(f.rows[0]!.identifier),
            place: identity(f.place),
            author: identity('UCOLLEAGUE'),
            timestamp: f.stamp,
            sourceTime: Math.trunc(Number(f.stamp) * 1_000),
            link: null,
            markup: { text, mentions: [], links: [], references: [] },
            sourceVersion: { kind: 'edited', edited },
          },
        ],
      });
      workspace.messages.set(f.place, [{ ts: f.stamp, text }]);
      const readJobs = () =>
        query<{
          id: number;
          state: string;
          blocker: string | null;
          claims: number;
        }>(
          f.filename,
          `SELECT j.id, j.state, j.blocked_reason AS blocker, count(a.id) AS claims
      FROM jobs j LEFT JOIN job_attempts a ON a.job_id=j.id
      WHERE j.key=? GROUP BY j.id ORDER BY j.id`,
          'lifecycle.evidence:' + address,
        );
      await client.database.advanceConversationFixtureClock(8_000);
      const parked = await waitFor(
        () =>
          readJobs().find(
            ({ state, blocker }) =>
              state === 'blocked' &&
              blocker === 'lifecycle-source-held:' + f.saved.id,
          ),
        {
          description: 'one evidence job parks for the committed source hold',
          deadlineMs: 5_000,
          intervalMs: 20,
        },
      );
      await client.database.advanceConversationFixtureClock(8_000);
      expect(readJobs().find(({ id }) => id === parked.id)).toEqual(parked);
      expect(calls).toBe(0);
      barrier.release();
      await liveAgain(client);
      await client.database.advanceConversationFixtureClock(20_000);
      await until('the exact parked job settles after the access barrier', () =>
        readJobs().some(
          ({ id, state }) => id === parked.id && state === 'done',
        ),
      );
      if (withdrawn) {
        expect(
          (await client.request('/v1/conversations/' + address)).status,
        ).toBe(404);
        expect(calls).toBe(0);
      } else {
        expect(readJobs().find(({ id }) => id === parked.id)?.claims).toBe(
          parked.claims + 1,
        );
        expect(calls).toBe(1);
      }
      await client.database.advanceConversationFixtureClock(60_000);
      expect(readJobs().some(({ state }) => state === 'blocked')).toBe(false);
      expect(calls).toBe(withdrawn ? 0 : 1);
    } finally {
      barrier.release();
    }
  },
  liveTestTimeoutMs,
);

test.each(['partial', 'permission-denied', 'rate-limited'] as const)(
  'a %s history traversal cannot prove absence',
  async (mode) => {
    const f = await liveGapFixture();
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
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      text: f.candidate.text,
      deleted: 0,
    });
    expect(health.coverageLimits?.map((x) => x.kind)).toEqual(
      expect.arrayContaining(['gap-read-limited', 'gap-edits-deletions']),
    );
  },
  liveTestTimeoutMs,
);

test(
  'ordinary history excludes replies from its absence proof; later positive evidence repairs only the inferred tombstone',
  async () => {
    const f = await liveGapFixture(true);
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
    expect(inferred).toMatchObject({ deleted: 1, text: null });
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
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      id: inferred.id,
      text: 'Later proof of existence',
      deleted: 0,
    });
    const terminal = gapMessage(f.filename, f.place, explicit)!;
    expect(terminal).toMatchObject({ deleted: 1, text: null });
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
    expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
      id: f.rows.find((row) => row.identifier === f.place + '/' + f.stamp)!.id,
      deleted: 0,
      text: change === 'new live edit' ? 'New live edit' : f.candidate.text,
    });
  },
  liveTestTimeoutMs,
);
