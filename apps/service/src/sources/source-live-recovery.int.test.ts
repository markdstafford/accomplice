import { ApiError } from '@accomplice/sdk';
import Sqlite from 'better-sqlite3';
import {
  slackTime,
  type LiveCommand,
  type LiveGapDiagnostic,
} from '@accomplice/source-slack';
import { expect, onTestFailed, test, vi } from 'vitest';
import type { StreamEvent, ViewSnapshot } from '@accomplice/contract';
import { openCommittedReader } from '@accomplice/store';
import { viewOwner, viewSettled } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { waitFor } from '../wait-for.test-support.js';
import { decodeMarker } from '../live/marker.js';
import {
  gapLogLines,
  gapLogRecords,
  gapRecord,
} from './history-log.test-support.js';
import {
  query,
  liveTestTimeoutMs,
  settle,
  until,
  acked,
  eventFrame,
  hello,
  liveAgain,
  openGate,
  pause,
  fixture,
  syntheticHistory,
  connected,
  pair,
  tokens,
  waitForHistory,
} from './sources.test-support.js';
import {
  liveGapFixture,
  gapMessage,
  gapSteps,
  sparseLocale,
} from './source-live-gap.test-support.js';

const receiptsFor = (filename: string, eventId: string) =>
  query(
    filename,
    'SELECT event_id FROM slack_event_receipt WHERE event_id=?',
    eventId,
  );
const gapRecords = (logs: string[]) => gapLogRecords(logs.join(''));

const expectNoGapLeaks = (logs: string[], ...sentinels: string[]) => {
  const serialized = gapLogLines(logs.join('')).join('\n');
  for (const value of [...Object.values(pair), ...sentinels])
    expect(serialized).not.toContain(value);
};

test.each([undefined, 'debug'] as const)(
  'counts malformed wire, transport loss, and a dropped queue (log level %s)',
  async (logLevel) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      live: true,
      history: true,
      ...(logLevel && { logLevel }),
    });
    c.onHistoryEvent({ code: 'scan-pending', pending: 123456789 });
    const sample = f.logs.filter((line) =>
      line.includes('"pending":123456789'),
    );
    expect(sample).toHaveLength(logLevel === 'debug' ? 1 : 0);
    if (logLevel === 'debug')
      expect(JSON.parse(sample[0]!)).toMatchObject({
        level: 20,
        stage: 'slack-history',
        msg: 'Slack history',
        code: 'scan-pending',
        pending: 123456789,
      });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    const first = await hello(c);
    await liveAgain(c);
    await waitForHistory(c.list, saved.id);
    first.emit('message', Buffer.from('{'), false);
    first.emit('message', Buffer.from('{'), false);
    const second = await hello(c, 1);
    await liveAgain(c);
    second.terminate();
    const third = await hello(c, 2);
    await liveAgain(c);
    const post = {
      type: 'message',
      channel: 'C0',
      ts: slackTime(Date.now()),
      text: 'Synthetic overflow',
    };
    // The coordinator receives the whole burst before its serialized writer
    // queue can run. One ID limits the committed work to a receipt plus retries.
    for (let i = 0; i < 130; i++) third.deliver('burst-' + i, 'EvBurst', post);
    await until(
      'three independent commits to have been diagnosed',
      () => gapRecords(f.logs).length >= 3,
    );
    expect(gapRecords(f.logs)).toEqual([
      gapRecord({ reason: 'malformed-envelope' }),
      gapRecord({ reason: 'transport-loss' }),
      gapRecord({ reason: 'queue-overflow' }),
    ]);
    expectNoGapLeaks(f.logs, post.ts, post.text, 'EvBurst', 'burst-129');
    expect(receiptsFor(f.filename, 'EvBurst')).toHaveLength(1);
    expect(third.acks).not.toContain('burst-129');
  },
  liveTestTimeoutMs,
);

test.each([
  'changed-message',
  'other-known-event',
  'future-time',
  'immediate-locale-corroboration',
] as const)(
  'logs a newly committed %s rejection from the synthetic wire',
  async (check) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({ live: true, history: true });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await waitForHistory(c.list, saved.id);

    const ts = '1796000100.012345';
    const user = 'ULOGSENTINEL';
    const text = 'Diagnostic test private text';
    const name = 'Diagnostic test Slack name';
    const post = { type: 'message', channel: 'C0', ts, user, text };
    if (check === 'changed-message') {
      const unattributed = eventFrame('unattributed', 'EvUnattributed', {
        ...post,
        subtype: 'message_changed',
        message: null,
      });
      unattributed.payload.authorizations = [];
      socket.message(unattributed);
      socket.deliver('ignored', 'EvIgnored', {
        type: 'ignored-slack-type',
        subtype: 'message_changed',
      });
      socket.deliver(
        'expired',
        'EvExpired',
        post,
        Date.now() - 31 * 86_400_000,
      );
      // Acks settle all three prior outcomes on the serialized intake queue.
      await acked(socket, 'expired');
      expect(socket.acks).toEqual(['unattributed', 'ignored', 'expired']);
      expect(receiptsFor(f.filename, 'EvExpired')).toEqual([]);
      expect(gapRecords(f.logs)).toEqual([]);
    }

    let expected: LiveGapDiagnostic;
    switch (check) {
      case 'changed-message':
        socket.deliver('rejected', 'EvLogSentinel', {
          ...post,
          subtype: 'message_changed',
          message: { ts, user, text: null },
          previous_message: post,
        });
        expected = {
          reason: 'rejected-known-event',
          rejectionSite: 'decoder',
          eventFamily: check,
        };
        break;
      case 'other-known-event':
        socket.deliver('rejected', 'EvLogSentinel', {
          type: 'member_joined_channel',
          channel: 'CLOGSENTINEL',
          event_ts: ts,
          name,
          text,
        });
        expected = {
          reason: 'rejected-known-event',
          rejectionSite: 'decoder',
          eventFamily: check,
        };
        break;
      case 'future-time':
        socket.deliver(
          'rejected',
          'EvLogSentinel',
          post,
          Date.now() + 6 * 60_000,
        );
        expected = { reason: 'rejected-known-event', rejectionSite: check };
        break;
      case 'immediate-locale-corroboration':
        socket.deliver('rejected', 'EvLogSentinel', sparseLocale('C0', post));
        expected = { reason: 'rejected-known-event', rejectionSite: check };
        break;
    }
    await until(
      'the committed hold to reach the local logger',
      () => gapRecords(f.logs).length > 0,
    );
    expect(await c.list()).toMatchObject([
      { health: { live: { status: 'behind' } } },
    ]);
    expect(gapRecords(f.logs)).toEqual([gapRecord(expected)]);
    expectNoGapLeaks(
      f.logs,
      ts,
      user,
      text,
      name,
      'CLOGSENTINEL',
      'EvLogSentinel',
    );
    // Only the decoder records a rejection, so that a resend is settled.
    expect(receiptsFor(f.filename, 'EvLogSentinel')).toHaveLength(
      expected.rejectionSite === 'decoder' ? 1 : 0,
    );
    expect(socket.acks).not.toContain('rejected');
  },
  liveTestTimeoutMs,
);

test(
  'normalized validation logs only after source, binding and connection pass the writer fences',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({ live: true, history: true });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    await hello(c);
    await liveAgain(c);
    const [generation] = query<{ binding: string; connection: number }>(
      f.filename,
      'SELECT binding, connection_generation AS connection FROM slack_live_state',
    );
    // Deliberately bypass the decoder: exercise the normalized writer boundary
    // through the same IPC as the coordinator.
    const malformed: Extract<LiveCommand, { kind: 'event' }> = {
      ...generation!,
      sourceId: saved.id,
      kind: 'event',
      event: {
        kind: 'account',
        eventId: 'EvInvalidNormalized',
        member: { real_name: 'Invalid synthetic member' },
      } as unknown as Extract<LiveCommand, { kind: 'event' }>['event'],
    };
    expect(
      await c.database.slackLive({ ...malformed, sourceId: 'obsolete-source' }),
    ).toEqual({ kind: 'obsolete' });
    expect(
      await c.database.slackLive({ ...malformed, binding: 'obsolete-binding' }),
    ).toEqual({ kind: 'obsolete' });
    expect(
      await c.database.slackLive({
        ...malformed,
        connection: generation!.connection - 1,
      }),
    ).toEqual({ kind: 'obsolete' });
    expect(gapRecords(f.logs)).toEqual([]);
    expect(await c.database.slackLive(malformed)).toEqual({ kind: 'gap' });
    expect(gapRecords(f.logs)).toEqual([
      gapRecord({
        reason: 'rejected-known-event',
        rejectionSite: 'normalized-validation',
      }),
    ]);
    expectNoGapLeaks(
      f.logs,
      generation!.binding,
      saved.id,
      'EvInvalidNormalized',
      'Invalid synthetic member',
    );
    expect(receiptsFor(f.filename, 'EvInvalidNormalized')).toEqual([]);
  },
  liveTestTimeoutMs,
);

test(
  'unordered edits only recover through authorized history and do not widen its range',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    const older = {
      type: 'message',
      ts: slackTime(Date.now() - 3 * 60 * 60_000),
      user: 'UPRIYA',
      text: 'Old original',
    };
    workspace.messages.set('C0', [older]);
    workspace.threads.clear();
    f.slack.history.workspace = workspace;
    const access = pause();
    let held = false;
    let awaitingAccess = false;
    const c = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (held && request.method === 'users.conversations') {
          awaitingAccess = true;
          await access.read(signal);
        }
      },
    });
    try {
      const saved = connected((await c.request(tokens, 'POST', pair)).body);
      const first = await hello(c);
      await liveAgain(c);
      await waitForHistory(c.list, saved.id);
      const recent = {
        type: 'message',
        ts: slackTime(Date.now()),
        user: 'UPRIYA',
        text: 'Recent original',
      };
      first.deliver('recent', 'EvRecent', { ...recent, channel: 'C0' });
      await acked(first, 'recent');
      const original = gapMessage(f.filename, 'C0', recent.ts)!;
      const edited = { ts: slackTime(Date.now() + 1_000) };
      workspace.messages.set('C0', [
        { ...recent, text: 'Authorized history edit', edited },
        { ...older, text: 'Unreachable history edit', edited },
      ]);
      const unordered = (prior: typeof recent) => {
        const event = sparseLocale('C0', prior);
        return {
          ...event,
          message: { ...event.message, text: 'Untrusted callback text' },
        };
      };
      held = true;
      first.deliver('unordered', 'EvUnordered', unordered(recent));
      const second = await hello(c, 1);
      await until(
        'authoritative membership to be pending',
        () => awaitingAccess,
      );
      expect(gapMessage(f.filename, 'C0', recent.ts)).toEqual(original);
      expect(
        await c.database.fetchSlackOriginals({ messageIds: [original.id] }),
      ).toMatchObject({
        originals: [{ id: original.id, status: 'unavailable' }],
      });
      expect(receiptsFor(f.filename, 'EvUnordered')).toHaveLength(1);
      expect(first.acks).not.toContain('unordered');
      expect(gapRecords(f.logs)).toEqual([
        gapRecord({
          reason: 'rejected-known-event',
          rejectionSite: 'decoder',
          eventFamily: 'changed-message',
        }),
      ]);
      access.release();
      await liveAgain(c);
      expect(gapMessage(f.filename, 'C0', recent.ts)).toMatchObject({
        id: original.id,
        text: 'Authorized history edit',
      });

      second.deliver('outside', 'EvUnorderedOlder', unordered(older));
      await hello(c, 2);
      expect(await liveAgain(c)).toMatchObject({
        coverageLimits: expect.arrayContaining([
          expect.objectContaining({ kind: 'gap-edits-deletions' }),
        ]),
      });
      expect(gapMessage(f.filename, 'C0', older.ts)).toMatchObject({
        text: older.text,
        deleted: 0,
      });
      expect(receiptsFor(f.filename, 'EvUnorderedOlder')).toHaveLength(1);
      expect(gapRecords(f.logs)).toEqual(
        Array.from({ length: 2 }, () =>
          gapRecord({
            reason: 'rejected-known-event',
            rejectionSite: 'decoder',
            eventFamily: 'changed-message',
          }),
        ),
      );
    } finally {
      access.release();
    }
  },
  liveTestTimeoutMs,
);

test(
  'scoped locale drain receipts authoritative denial but takes recovery on confirmed ambiguous content',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    let members = pause();
    let scoped = false;
    let read = false;
    const c = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (scoped && request.method === 'users.conversations') {
          read = true;
          await members.read(signal);
        }
      },
    });
    try {
      const saved = connected((await c.request(tokens, 'POST', pair)).body);
      const socket = await hello(c);
      await liveAgain(c);
      await waitForHistory(c.list, saved.id);
      const item = {
        ts: slackTime(Date.now()),
        user: 'UPRIYA',
        text: 'No committed original',
      };
      scoped = true;
      const heldReply = { type: 'message', ...item, thread_ts: item.ts };
      socket.deliver('rich-denied', 'EvRichDenied', {
        type: 'message',
        subtype: 'message_changed',
        channel: 'DDENIED',
        channel_type: 'im',
        hidden: true,
        previous_message: heldReply,
        message: { ...heldReply, attachments: [{ fallback: 'Private' }] },
      });
      socket.deliver('denied', 'EvLocaleDenied', sparseLocale('DDENIED', item));
      await until('the independent access read', () => read);
      expect(await c.list()).toMatchObject([
        {
          health: {
            conversationCheckPending: true,
            live: { status: 'current' },
          },
        },
      ]);
      expect(receiptsFor(f.filename, 'EvLocaleDenied')).toEqual([]);
      expect(socket.acks).not.toContain('denied');
      expect(socket.acks).not.toContain('rich-denied');
      expect(receiptsFor(f.filename, 'EvRichDenied')).toEqual([]);
      members.release();
      await acked(socket, 'denied');
      await acked(socket, 'rich-denied');
      expect(receiptsFor(f.filename, 'EvRichDenied')).toHaveLength(1);
      expect(
        query(
          f.filename,
          "SELECT 1 FROM slack_catch_up_run WHERE kind='live-thread' AND reason='EvRichDenied'",
        ),
      ).toEqual([]);
      expect(receiptsFor(f.filename, 'EvLocaleDenied')).toHaveLength(1);
      expect(gapRecords(f.logs)).toEqual([]);
      expect(gapMessage(f.filename, 'DDENIED', item.ts)).toBeUndefined();

      workspace.places.push({
        ...workspace.places[0]!,
        id: 'DGAIN',
        is_im: true,
        is_channel: false,
      });
      workspace.messages.set('DGAIN', []);
      members = pause();
      read = false;
      socket.deliver(
        'confirmed',
        'EvLocaleScoped',
        sparseLocale('DGAIN', item),
      );
      await until('scoped candidate to await confirmation', () => read);
      expect(gapRecords(f.logs)).toEqual([]);
      members.release();
      await until(
        'uncovered scoped proof failure to initiate recovery',
        () => gapRecords(f.logs).length === 1,
      );
      expect(gapRecords(f.logs)).toEqual([
        gapRecord({
          reason: 'rejected-known-event',
          rejectionSite: 'staged-locale-corroboration',
        }),
      ]);
      expectNoGapLeaks(f.logs, item.ts, item.text, 'DGAIN', 'EvLocaleScoped');
      expect(receiptsFor(f.filename, 'EvLocaleScoped')).toEqual([]);
      expect(socket.acks).not.toContain('confirmed');
      expect(gapMessage(f.filename, 'DGAIN', item.ts)).toBeUndefined();
      const replacement = await hello(c, 1);
      await liveAgain(c);
      expect(replacement.readyState).toBe(1);
      expect(gapRecords(f.logs)).toHaveLength(1);
    } finally {
      members.release();
    }
  },
  liveTestTimeoutMs,
);

test(
  'receipts the sparse #124 locale change without resetting All',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(2);
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.messages.set('C0', [
      {
        ts: slackTime(Date.now() - 3 * 60 * 60_000),
        user: 'UPRIYA',
        text: 'Already visible in All',
      },
    ]);
    const privateStamp = slackTime(Date.now() - 2 * 60 * 60_000);
    const privateText = 'Invented private Slack material';
    const warnings: object[] = [];
    workspace.messages.set('G1', [
      { ts: privateStamp, user: 'UPRIYA', text: privateText },
    ]);
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      views: true,
      conversations: true,
      history: true,
      live: true,
      liveFaults: true,
      onLiveWarning: (value) => warnings.push(value),
    });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await waitForHistory(c.list, saved.id);
    const sdk = c.sdk!;
    const viewId = 'local-all';
    const path = '/v1/views/local-all/snapshot';
    // Publication can move again between a readiness probe and the SDK read.
    // Count only the explicit startup conflicts before the first snapshot.
    let conflicts = 0;
    const snapshot = await waitFor(async (signal) => {
      try {
        return await sdk.getViewSnapshot({ params: { viewId }, signal });
      } catch (error) {
        if (!(
          error instanceof ApiError &&
          error.status === 409 &&
          error.code === 'view_catching_up'
        ))
          throw error;
        conflicts++;
        return undefined;
      }
    }, settle('the initial All snapshot after history import'));
    expect(snapshot.items).toHaveLength(2);
    const privateId = gapMessage(f.filename, 'G1', privateStamp)!.id;
    const address = await c.database.conversationFixture({
      kind: 'address',
      messageId: privateId,
    });
    const privateRef = snapshot.items.find(
      ({ itemRef }) => itemRef.id === 'r-' + address,
    )!.itemRef;
    const preview = () =>
      c.request('/v1/items/' + privateRef.id + '/preview?view=' + viewId);
    // Import can still be publishing private material after All is ready.
    // Establish the preview baseline before starting the continuity check.
    await until('the initial private preview to be publishable', async () => {
      const response = await preview();
      if (response.status === 503) {
        expect(response.body).toMatchObject({
          error: { code: 'storage_unavailable' },
        });
        return false;
      }
      expect(response).toMatchObject({
        status: 200,
        body: { messages: [expect.objectContaining({ text: privateText })] },
      });
      return true;
    });
    const frames: StreamEvent[] = [];
    const states: string[] = [];
    const replacements: ViewSnapshot[] = [];
    const baseline = decodeMarker(snapshot.marker)!.position;
    let changesAtRejection: unknown[] | undefined;
    onTestFailed(() => {
      console.error({
        warnings,
        baseline,
        changesAtRejection,
        frames: frames.map((frame) =>
          frame.type === 'snapshot-required' ? frame : frame.type,
        ),
        states,
        requests: c.viewRequests,
        diagnostics: f.events,
      });
    });
    const stream = sdk.openViewStream({
      views: [viewId],
      marker: snapshot.marker,
      onState: (state) => {
        states.push(state.status);
        if ('replacementSnapshot' in state && state.replacementSnapshot)
          replacements.push(state.replacementSnapshot);
      },
      onEvent: (frame) => {
        frames.push(frame);
        if (frame.type === 'snapshot-required' && !changesAtRejection) {
          changesAtRejection = query(
            f.filename,
            'SELECT position, kind, requires_resnapshot FROM change_log WHERE position > ? ORDER BY position LIMIT 40',
            baseline,
          );
        }
      },
    });
    let streamError: unknown;
    const finished = stream.completion.catch((error: unknown) => {
      streamError = error;
    });
    const isLive = () => {
      if (streamError !== undefined) throw streamError;
      return states.at(-1) === 'live';
    };
    try {
      await until('All live before append', isLive);
      const post = {
        type: 'message',
        channel: 'C0',
        ts: slackTime(Date.now()),
        user: 'UPRIYA',
        text: 'Original synthetic post',
      };
      socket.deliver('append', 'EvAppend', post);
      await acked(socket, 'append');
      await until('ordinary append joins All', () =>
        frames.some((frame) => frame.type === 'view-entered'),
      );
      const row = () =>
        query<{ id: string }>(
          f.filename,
          'SELECT * FROM source_messages WHERE identifier=?',
          'C0/' + post.ts,
        )[0]!;
      const material = () => ({
        message: row(),
        thread: query(
          f.filename,
          'SELECT * FROM source_message_thread WHERE identifier=?',
          'C0/' + post.ts,
        ),
        reactions: query(
          f.filename,
          'SELECT * FROM source_reaction_order WHERE identifier=?',
          'C0/' + post.ts,
        ),
        references: query(
          f.filename,
          'SELECT * FROM source_references WHERE message_id=?',
          row().id,
        ),
        changes: query(
          f.filename,
          'SELECT * FROM change_log WHERE subject_id=? ORDER BY position',
          row().id,
        ),
      });
      const before = material();
      const scans = () =>
        f.slack.historyCalls.filter(
          ({ method }) => method === 'users.conversations',
        ).length;
      const scanCount = scans();
      const event = sparseLocale('C0', post);
      const send = socket.send.bind(socket);
      const observed: unknown[][] = [];
      let swallowed = false;
      vi.spyOn(socket, 'send').mockImplementation((data, done) => {
        const { envelope_id: envelope } = JSON.parse(data) as {
          envelope_id: string;
        };
        if (envelope.startsWith('locale'))
          observed.push(receiptsFor(f.filename, 'EvLocale'));
        if (envelope === 'locale-lost') {
          swallowed = true;
          done();
        } else send(data, done);
      });
      socket.deliver('locale-lost', 'EvLocale', event);
      await until(
        'the committed locale ack to reach the fake peer',
        () => swallowed,
      );
      expect(
        socket.retry(
          'locale-lost',
          'locale-retry',
          'EvLocale',
          event,
          Date.now(),
        ),
      ).toBe(true);
      await acked(socket, 'locale-retry');
      expect(observed).toEqual([
        [{ event_id: 'EvLocale' }],
        [{ event_id: 'EvLocale' }],
      ]);
      expect(material()).toEqual(before);

      const beforeEdit = frames.length;
      socket.deliver('edit', 'EvEdit', {
        ...event,
        message: {
          ...post,
          text: 'A timestamped edit',
          edited: { ts: slackTime(Date.now() + 1000) },
        },
      });
      await acked(socket, 'edit');
      await until('edit invalidates the live preview', () =>
        frames
          .slice(beforeEdit)
          .some((frame) => frame.type === 'preview-invalidated'),
      );
      expect(row()).toMatchObject({ text: 'A timestamped edit' });

      const account = {
        type: 'user_change',
        event_ts: slackTime(Date.now()),
        user: {
          id: 'ULIVEPROFILE',
          deleted: true,
          is_bot: false,
          profile: {
            display_name: 'Updated account',
            fields: { XTEST: { value: ['unused custom value'] } },
          },
        },
      };
      socket.deliver('profile', 'EvProfile', account);
      await acked(socket, 'profile');
      socket.deliver('profile-again', 'EvProfile', account);
      await acked(socket, 'profile-again');
      expect(receiptsFor(f.filename, 'EvProfile')).toHaveLength(1);
      expect(
        query(
          f.filename,
          "SELECT name,deactivated FROM source_accounts WHERE identifier='ULIVEPROFILE'",
        ),
      ).toEqual([{ name: 'Updated account', deactivated: 1 }]);
      const reply = {
        type: 'message' as const,
        user: 'UOTHER',
        bot_id: 'BAPP',
        ts: slackTime(Date.now() + 100),
        thread_ts: post.ts,
        text: 'Untrusted wire text',
        blocks: [{ type: 'rich_text' }],
      };
      const rich = {
        type: 'message',
        subtype: 'message_changed',
        channel: 'C0',
        channel_type: 'channel',
        hidden: true,
        event_ts: slackTime(Date.now()),
        previous_message: reply,
        message: { ...reply, attachments: [{ fallback: 'Not authoritative' }] },
      };
      const unrelated = slackTime(Date.now() + 200);
      workspace.threads.set('C0/' + post.ts, [
        post,
        { ...post, subtype: 'tombstone' },
        { ...reply, ts: unrelated, channel: 'G1' },
        {
          ...post,
          thread_ts: unrelated,
          edited: { ts: slackTime(Date.now() + 2000) },
          text: 'Wrong thread',
        },
        { ...reply, text: 'Authoritative Web API reply' },
      ]);
      socket.deliver('rich', 'EvRich', rich);
      await acked(socket, 'rich');
      socket.deliver('rich-again', 'EvRich', rich);
      await acked(socket, 'rich-again');
      await until(
        'targeted thread read to publish the provider reply',
        () =>
          gapMessage(f.filename, 'C0', reply.ts)?.text ===
          'Authoritative Web API reply',
      );
      expect(gapMessage(f.filename, 'C0', unrelated)).toBeUndefined();
      expect(receiptsFor(f.filename, 'EvRich')).toHaveLength(1);
      expect(
        query(
          f.filename,
          "SELECT 1 FROM slack_catch_up_run WHERE kind='live-thread' AND reason='EvRich'",
        ),
      ).toHaveLength(1);
      // The reply commits with an author anchor, before Participants publishes
      // its singleton. That later commit dirties the views again. Observe the
      // singleton and settled views together before making the one preview read.
      const reader = openCommittedReader(f.filename);
      try {
        await until('the targeted reply author and views to be published', () =>
          reader.readCommitted(
            (db) =>
              !!db.get(sql`SELECT 1 FROM source_accounts AS account
                JOIN participant_view_accounts AS projected
                  ON projected.account_id = account.id
                WHERE account.source_id = ${saved.id}
                  AND account.identifier = ${reply.user}
                  AND projected.viewer = ${viewOwner}`) &&
              viewSettled(db, viewOwner),
          ),
        );
      } finally {
        reader.close();
      }
      // Deferred work for the reply (properties, embeddings) can commit after
      // that read and briefly unsettle the views again. The preview then
      // answers a temporary 503, which readers retry; so does this check.
      await until('the private preview after the reply settles', async () => {
        const response = await preview();
        if (response.status === 503) {
          expect(response.body).toMatchObject({
            error: { code: 'storage_unavailable' },
          });
          return false;
        }
        expect(response).toMatchObject({
          status: 200,
          body: { messages: [expect.objectContaining({ text: privateText })] },
        });
        return true;
      });

      // The positive read also returned the stale root. It cannot replace
      // the edit already observed on the stream.
      expect(row()).toMatchObject({ text: 'A timestamped edit' });
      expect(scans()).toBe(scanCount);
      expect(gapRecords(f.logs)).toEqual([]);
      expect(frames.some(({ type }) => type === 'snapshot-required')).toBe(
        false,
      );
      expect(c.viewRequests.filter((request) => request === path)).toHaveLength(
        conflicts + 1,
      );
      expect(states).toEqual(['connecting', 'reconciling', 'live']);

      const fresh = {
        ...post,
        ts: slackTime(Date.now() + 1_000),
        text: 'Another unedited original',
      };
      socket.deliver('append-fault-target', 'EvAppendFaultTarget', fresh);
      await acked(socket, 'append-fault-target');
      workspace.places.splice(1);
      await c.database.setSlackTestFault('locale-receipt', true);
      socket.deliver('failed', 'EvLocaleFault', sparseLocale('C0', fresh));
      await until(
        'the locale receipt rollback to open recovery',
        () => gapRecords(f.logs).length === 1,
      );
      expect(gapRecords(f.logs)).toEqual([
        gapRecord({ reason: 'writer-failure' }),
      ]);
      expectNoGapLeaks(
        f.logs,
        'synthetic locale receipt failure',
        fresh.ts,
        fresh.text,
        'EvLocaleFault',
      );
      expect(receiptsFor(f.filename, 'EvLocaleFault')).toEqual([]);
      expect(socket.acks).not.toContain('failed');
      expect(await preview()).toMatchObject({ status: 503 });
      expect(await c.request(path)).toMatchObject({ status: 503 });
      await hello(c, 1);
      await liveAgain(c);
      await until(
        'All to replace its view without the private material',
        () => isLive() && replacements.length > 0,
      );
      expect(
        replacements.flatMap(({ items }) =>
          items.map(({ itemRef }) => itemRef),
        ),
      ).not.toContainEqual(privateRef);
      expect(await preview()).toMatchObject({ status: 404 });
    } finally {
      stream.close();
      await finished;
    }
    expect(streamError).toBeUndefined();
  },
  liveTestTimeoutMs,
);

test(
  'stages locale duplicates through a paged access check and atomically receipts gap-owned ambiguity',
  async () => {
    const f = await liveGapFixture();
    const members = pause();
    const workspace = f.slack.history.workspace!;
    const original = gapMessage(f.filename, f.place, f.stamp)!;
    workspace.messages.set(f.place, [f.candidate]);
    f.slack.history.override = (method, form) =>
      method === 'users.conversations' && !form.get('cursor')
        ? {
            body: {
              ok: true,
              channels: [],
              response_metadata: { next_cursor: 'P2' },
            },
          }
        : undefined;
    let secondPage = false;
    const c = await f.restart({
      live: true,
      history: true,
      liveFaults: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'users.conversations' &&
          request.cursor === 'P2'
        ) {
          secondPage = true;
          await members.read(signal);
        }
      },
    });
    const eventId = 'EvLocaleTerminal';
    const pending = () =>
      query(
        f.filename,
        'SELECT event_id,gap_run_id FROM slack_live_pending_event WHERE event_id=?',
        eventId,
      );
    const scan = () =>
      query(
        f.filename,
        `SELECT s.cursor,l.access_generation,l.membership_fence,
    l.connection_generation,l.gap_run_id,l.access_job FROM slack_live_state l JOIN slack_access_scan s USING (source_id)`,
      );
    try {
      const socket = await hello(c);
      await until(
        'the second page to wait with the gate closed',
        () => secondPage,
      );
      const before = scan();
      expect(before).toEqual([
        expect.objectContaining({
          cursor: 'P2',
          access_job: expect.any(Number),
        }),
      ]);
      const gaps = gapRecords(f.logs);
      expect(gaps).toEqual([gapRecord({ reason: 'unknown' })]);
      const at = f.from + 30_000;
      const rejected = sparseLocale(f.place, {
        ...f.candidate,
        text: 'Not the stored original',
      });
      const verified = sparseLocale(f.place, f.candidate);
      const send = socket.send.bind(socket);
      const stagedAcks: unknown[][] = [];
      vi.spyOn(socket, 'send').mockImplementation((data, done) => {
        const { envelope_id: envelope } = JSON.parse(data) as {
          envelope_id: string;
        };
        if (envelope.startsWith('terminal')) {
          stagedAcks.push(receiptsFor(f.filename, eventId));
          expect(pending()).toEqual([]);
          if (envelope !== 'terminal-retry') {
            done();
            return;
          }
        }
        send(data, done);
      });
      await c.database.setSlackTestFault('locale-pending', true);
      socket.deliver('terminal-first', eventId, rejected, at);
      socket.deliver('terminal-duplicate', eventId, rejected, at);
      socket.deliver('verified', 'EvLocaleVerified', verified, at);
      await until(
        'both distinct candidates to stage',
        () =>
          query(f.filename, 'SELECT event_id FROM slack_live_pending_event')
            .length === 2,
      );
      expect(pending()).toHaveLength(1);
      expect(scan()).toEqual(before);
      expect(socket.acks).toEqual([]);
      expect(receiptsFor(f.filename, eventId)).toEqual([]);
      expect(gapRecords(f.logs)).toEqual(gaps);
      expect(socket.readyState).toBe(1);
      members.release();
      await until(
        'the failed terminal removal to roll back the drain',
        () =>
          query(
            f.filename,
            `SELECT a.id FROM job_attempts a JOIN jobs j ON j.id=a.job_id
        WHERE j.type='slack.live-access' AND a.error IS NOT NULL`,
          ).length > 0,
      );
      expect(pending()).toHaveLength(1);
      expect(receiptsFor(f.filename, eventId)).toEqual([]);
      expect(stagedAcks).toEqual([]);
      await c.database.setSlackTestFault('locale-pending', false);
      await acked(socket, 'verified');
      expect(receiptsFor(f.filename, 'EvLocaleVerified')).toEqual([
        { event_id: 'EvLocaleVerified' },
      ]);
      await until(
        'both committed terminal acks to reach the fake peer',
        () => stagedAcks.length === 2,
      );
      await liveAgain(c);
      expect(
        socket.retry('terminal-first', 'terminal-retry', eventId, rejected, at),
      ).toBe(true);
      await acked(socket, 'terminal-retry');
      socket.deliver('verified-retry', 'EvLocaleVerified', verified, at);
      await acked(socket, 'verified-retry');
      expect(receiptsFor(f.filename, 'EvLocaleVerified')).toEqual([
        { event_id: 'EvLocaleVerified' },
      ]);
      expect(stagedAcks).toEqual(
        Array.from({ length: 3 }, () => [{ event_id: eventId }]),
      );
      expect(gapRecords(f.logs)).toEqual(gaps);
      expect(scan()).toEqual([]);
      expect(c.wire.sockets).toEqual([socket]);
      expect(gapMessage(f.filename, f.place, f.stamp)).toMatchObject({
        id: original.id,
        text: original.text,
        deleted: original.deleted,
      });
    } finally {
      members.release();
      await c.database.setSlackTestFault('locale-pending', false);
    }
  },
  liveTestTimeoutMs,
);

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

test(
  'repeated socket gaps resume the frozen history cursor and coalesce the later interval',
  async () => {
    const f = await liveGapFixture();
    const holds = [pause(), pause(), pause()];
    let resumed = 0;
    let starts = 0;
    const late = slackTime(f.from + 180_000);
    f.slack.history.override = (method, form) => {
      if (method !== 'conversations.history') return;
      if (form.get('cursor') === 'P1') {
        return {
          body: {
            ok: true,
            messages: [{ ts: late, text: 'Recovered after reconnect' }],
          },
        };
      }
      if (form.get('oldest') !== slackTime(f.from))
        return { body: { ok: true, messages: [] } };
      starts++;
      return {
        body: {
          ok: true,
          messages: [f.candidate],
          response_metadata: { next_cursor: 'P1' },
        },
      };
    };
    const c = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' &&
          request.cursor === 'P1'
        ) {
          const hold = holds[resumed++];
          if (hold) await hold.read(signal);
        }
      },
    });
    let socket = await hello(c);
    const scans = () =>
      query<{ id: string; from_ms: number; to_ms: number; state: string }>(
        f.filename,
        "SELECT id,from_ms,to_ms,state FROM slack_catch_up_run WHERE kind='gap' AND state!='obsolete' AND from_ms>=? ORDER BY from_ms",
        f.from,
      );
    try {
      await until('first attempt at page two', () => resumed === 1);
      const original = scans()[0]!;
      for (const i of [1, 2]) {
        socket.terminate();
        socket = await hello(c, i);
        holds[i - 1]!.release();
        await until(
          'resume page two under renewed access',
          () => resumed === i + 1,
        );
        expect(scans()).toEqual([
          original,
          expect.objectContaining({ from_ms: original.to_ms, state: 'active' }),
        ]);
        const health = (await c.list())[0]!.health;
        expect(health.live.status).toBe('behind');
        expect(health.reconciliation?.gap).toMatchObject({
          from: f.from,
          pending: true,
        });
        expect(gapMessage(f.filename, f.place, late)).toBeUndefined();
      }
      holds[2]!.release();
      await liveAgain(c);
      expect(starts).toBe(1);
      expect(scans().map((r) => r.state)).toEqual(['complete', 'complete']);
      expect(gapMessage(f.filename, f.place, late)?.text).toBe(
        'Recovered after reconnect',
      );
    } finally {
      for (const hold of holds) hold.release();
    }
  },
  liveTestTimeoutMs,
);

test(
  'restart between a second interruption and hello discards the old access scan',
  async () => {
    const f = await liveGapFixture();
    const held = pause();
    let reading = false;
    const c = await f.restart({
      live: true,
      history: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' &&
          request.oldest === slackTime(f.from)
        ) {
          reading = true;
          await held.read(signal);
        }
      },
    });
    const socket = await hello(c);
    const states = () =>
      query<{ state: string }>(
        f.filename,
        "SELECT state FROM slack_catch_up_run WHERE kind='gap' AND from_ms=? ORDER BY rowid",
        f.from,
      ).map((row) => row.state);
    try {
      await until('initial history request', () => reading);
      socket.terminate();
      await until(
        'parked scan and unopened successor',
        () => states().filter((state) => state === 'waiting').length === 2,
      );
      await c.stop();
    } finally {
      held.release();
    }
    const resumed = await f.restart({ live: true, history: true });
    await hello(resumed);
    await liveAgain(resumed);
    expect(states()).toEqual(['obsolete', 'complete']);
  },
  liveTestTimeoutMs,
);

test(
  'scheduled history advances while a gap is still recovering thread replies',
  async () => {
    const f = await liveGapFixture(true);
    const replies = pause();
    let reading = false;
    let history = false;
    const c = await f.restart({
      live: true,
      history: true,
      reconciliationFixtureStart: Date.now() + 600_000,
      afterRead: async (request, _slot, signal) => {
        if ('reconciliation' in request && request.reconciliation) {
          if (request.method === 'conversations.history') history = true;
          await c.database.advanceConversationFixtureClock(6000);
        } else if (request.method === 'conversations.replies') {
          reading = true;
          await replies.read(signal);
        }
      },
    });
    try {
      await hello(c);
      await until(
        'scheduled history during the pending gap reply',
        () => reading && history,
      );
      const health = (await c.list())[0]!.health;
      expect(health.live.status).toBe('behind');
      expect(health.reconciliation?.gap?.pending).toBe(true);
    } finally {
      replies.release();
    }
    await liveAgain(c);
  },
  liveTestTimeoutMs,
);
