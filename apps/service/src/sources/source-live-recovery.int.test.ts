import Sqlite from 'better-sqlite3';
import { slackTime } from '@accomplice/source-slack';
import { expect, test } from 'vitest';
import {
  query,
  liveTestTimeoutMs,
  until,
  acked,
  hello,
  liveAgain,
  openGate,
  pause,
} from './sources.test-support.js';
import {
  liveGapFixture,
  gapMessage,
  gapSteps,
} from './source-live-gap.test-support.js';

test(
  'only gap-held intake blocks promotion; an incomplete access traversal never releases the gate',
  async () => {
    const f = await liveGapFixture();
    const scoped = pause();
    let membershipPhase: 'incomplete' | 'complete' | 'scoped' = 'incomplete';
    let partialReads = 0;
    let scopeDispatched = false;
    f.slack.history.override = (method) => {
      if (
        method === 'users.conversations' &&
        membershipPhase === 'incomplete'
      ) {
        partialReads++;
        return { body: { ok: true, channels: [], is_limited: true } };
      }
      return;
    };
    const client = await f.restart({
      live: true,
      history: true,
      liveFaults: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'users.conversations' &&
          membershipPhase === 'scoped'
        ) {
          scopeDispatched = true;
          await scoped.read(signal);
        }
      },
    });
    const socket = await hello(client);
    const blocked = 'EvGapStage';
    const independent = 'EvScopedStage';
    const staged = () =>
      query<{ event_id: string; gap_run_id: string | null }>(
        f.filename,
        'SELECT event_id,gap_run_id FROM slack_live_pending_event ORDER BY event_id',
      );
    try {
      await until(
        'the incomplete access traversal to hold the gate',
        async () => {
          if (partialReads === 0) return false;
          const health = (await client.list())[0]!.health;
          return (
            health.live.status === 'behind' &&
            health.accessCheckPending === true
          );
        },
      );
      expect(gapSteps(f.filename)).toHaveLength(0);
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          f.place,
        ),
      ).toEqual([{ visible: 1 }]);
      expect(
        await client.database.fetchSlackOriginals({
          messageIds: [f.rows[0]!.id],
        }),
      ).toMatchObject({
        originals: [{ id: f.rows[0]!.id, status: 'unavailable' }],
      });

      // Fail just the receipt transaction, not staging or the recovery jobs. This
      // leaves a real gap-held event for the finish job to account for.
      await client.database.setSlackTestFault('gap-disposition', true);
      socket.deliver('gap-held', blocked, {
        type: 'message',
        channel: f.place,
        ts: slackTime(Date.now()),
        text: 'Wait for gap disposition',
      });
      await until('the gap-held event to be staged', () => {
        const rows = staged();
        return (
          rows.length === 1 &&
          rows[0]!.event_id === blocked &&
          typeof rows[0]!.gap_run_id === 'string'
        );
      });
      expect(socket.acks).not.toContain('gap-held');

      membershipPhase = 'complete';
      await openGate(client);
      membershipPhase = 'scoped';
      socket.deliver('scoped', independent, {
        type: 'message',
        channel: 'DWAIT',
        ts: slackTime(Date.now()),
        text: 'Scoped only',
      });
      await until(
        'the independent scoped event to wait behind the gap',
        async () => {
          const rows = staged();
          const steps = gapSteps(f.filename);
          if (
            rows.length !== 2 ||
            rows[0]!.event_id !== blocked ||
            typeof rows[0]!.gap_run_id !== 'string' ||
            rows[1]!.event_id !== independent ||
            rows[1]!.gap_run_id !== null ||
            !steps.some((x) => x.kind === 'search' && x.state === 'complete') ||
            !steps.some((x) => x.kind === 'finish' && x.state === 'pending')
          )
            return false;
          const health = (await client.list())[0]!.health;
          return (
            health.live.status === 'behind' &&
            health.conversationCheckPending === true
          );
        },
      );

      const opening = query<{ opening_ms: number }>(
        f.filename,
        'SELECT opening_ms FROM slack_live_state',
      )[0]!.opening_ms;
      await client.database.setSlackTestFault('gap-disposition', false);
      await until('the scoped membership read', () => scopeDispatched);
      expect(await liveAgain(client)).toMatchObject({
        live: { status: 'current', since: opening },
        conversationCheckPending: true,
      });
      expect(staged()).toEqual([{ event_id: independent, gap_run_id: null }]);
      await acked(socket, 'gap-held');
      expect(socket.acks).not.toContain('scoped');
      scoped.release();
      await until(
        'the scoped event to be acked and its check to clear',
        async () =>
          (await client.list())[0]!.health.conversationCheckPending ===
            undefined && socket.acks.includes('scoped'),
      );
      expect(
        query(
          f.filename,
          'SELECT id FROM source_messages WHERE place_id=?',
          'DWAIT',
        ),
      ).toEqual([]);
    } finally {
      scoped.release();
      await client.database.setSlackTestFault('gap-disposition', false);
    }
  },
  liveTestTimeoutMs,
);

test(
  'restart during a paged gap protects the committed page and preserves older search and provisional limits',
  async () => {
    const f = await liveGapFixture();
    const early = slackTime(f.from + 120_000);
    const later = slackTime(f.from + 180_000);
    {
      const sql = new Sqlite(f.filename);
      try {
        const write = sql.prepare(
          'INSERT INTO slack_coverage_limit (source_id,kind,from_ms,to_ms) VALUES (?,?,?,?)',
        );
        write.run(
          f.saved.id,
          'gap-history-scan-only',
          f.from - 60_000,
          f.from + 60_000,
        );
        write.run(
          f.saved.id,
          'older-thread-replies',
          f.from - 30_000,
          f.from + 60_000,
        );
      } finally {
        sql.close();
      }
    }
    f.slack.history.override = (method, form) =>
      method === 'conversations.history'
        ? form.get('cursor') === 'P1'
          ? {
              body: {
                ok: true,
                messages: [
                  { ts: later, text: 'Recovered on page two' },
                  f.candidate,
                ],
              },
            }
          : {
              body: {
                ok: true,
                messages: [{ ts: early, text: 'Committed before restart' }],
                response_metadata: { next_cursor: 'P1' },
              },
            }
        : undefined;
    const held = pause();
    let pageTwoStarted = false;
    const interrupted = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' &&
          request.cursor === 'P1'
        ) {
          pageTwoStarted = true;
          await held.read(signal);
        }
      },
    });
    await hello(interrupted);
    await until('page two of the gap history', () => pageTwoStarted);
    const checkpoint = gapSteps(f.filename).find(
      (step) => step.kind === 'history',
    );
    expect(checkpoint).toMatchObject({
      state: 'pending',
      cursor: 'P1',
      job_id: expect.any(Number),
    });
    const earlyId = gapMessage(f.filename, f.place, early)?.id;
    expect(earlyId).toBeDefined();
    expect(gapMessage(f.filename, f.place, later)).toBeUndefined();
    await interrupted.stop();

    const readAgain = pause();
    const resumed = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method === 'users.conversations')
          await readAgain.read(signal);
      },
    });
    await hello(resumed);
    await until('the resumed access check to hold the gap', async () => {
      const health = (await resumed.list())[0]!.health;
      return (
        health.live.status === 'behind' && health.accessCheckPending === true
      );
    });
    // Evidence tied to a prior boot is obsolete, but its accepted page effects and
    // the old checkpoint remain. Re-reading under new access must not duplicate them.
    expect(
      query(
        f.filename,
        `SELECT r.state,s.cursor FROM slack_catch_up_step s
    JOIN slack_catch_up_run r ON r.id=s.run_id WHERE s.job_id=?`,
        checkpoint!.job_id,
      ),
    ).toEqual([{ state: 'obsolete', cursor: 'P1' }]);
    expect(gapMessage(f.filename, f.place, early)?.id).toBe(earlyId);
    readAgain.release();
    const health = await liveAgain(resumed);
    expect(gapMessage(f.filename, f.place, early)).toMatchObject({
      id: earlyId,
      text: 'Committed before restart',
    });
    expect(gapMessage(f.filename, f.place, later)?.text).toBe(
      'Recovered on page two',
    );
    expect(
      query(
        f.filename,
        "SELECT position FROM change_log WHERE kind='source-message.new' AND subject_id=?",
        earlyId,
      ),
    ).toHaveLength(1);
    expect(health.coverageLimits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'gap-history-scan-only',
          period: { from: f.from - 60_000, to: f.from + 60_000 },
        }),
        expect.objectContaining({
          kind: 'older-thread-replies',
          period: { from: f.from - 30_000, to: expect.any(Number) },
        }),
      ]),
    );
    expect(
      f.slack.historyCalls.filter((call) => call.method === 'search.messages')
        .length,
    ).toBeGreaterThan(1);
  },
  liveTestTimeoutMs,
);
