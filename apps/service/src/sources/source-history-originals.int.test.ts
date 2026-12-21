import { expect, test } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  connected,
  query,
  historyTestTimeoutMs,
  fixtureState,
  waitForHistory,
} from './sources.test-support.js';

test.each(['tombstone', 'message_deleted'] as const)(
  'covers a Slack thread whose parent is returned as %s',
  async (subtype) => {
    const f = await fixture(true);
    const now = Date.now();
    const workspace = (f.slack.history.workspace = syntheticHistory(now));
    workspace.places.splice(1);
    const ts = (secondsAgo: number) =>
      `${Math.floor(now / 1000) - secondsAgo}.000000`;
    const root = ts(100);
    const reply = ts(50);
    const deleted =
      subtype === 'tombstone'
        ? { ts: root, subtype, reply_count: 1 }
        : {
            ts: ts(30),
            subtype,
            deleted_ts: root,
            previous_message: { ts: root, reply_count: 1 },
          };
    // Discovery must expand the tombstone itself, not rely on a broadcast
    // reply in channel history to discover the thread.
    workspace.messages.set('C0', [deleted]);
    workspace.threads.set(`C0/${root}`, [
      deleted,
      { ts: reply, thread_ts: root, user: 'UOWNER', text: 'Surviving reply' },
    ]);
    const client = await f.restart({ history: true });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    expect(
      (await waitForHistory(client.list, saved.id, 10_000)).health.history
        .status,
    ).toBe('complete');
    expect(
      query(
        f.filename,
        "SELECT state,root_seen FROM slack_history_page WHERE phase='thread'",
      ),
    ).toEqual([{ state: 'covered', root_seen: 1 }]);
    expect(query(f.filename, 'SELECT * FROM slack_history_limit')).toEqual([]);
    expect(
      query(
        f.filename,
        'SELECT identifier,deleted,text,parent_id FROM source_messages ORDER BY identifier',
      ),
    ).toEqual([
      { identifier: `C0/${root}`, deleted: 1, text: null, parent_id: null },
      {
        identifier: `C0/${reply}`,
        deleted: 0,
        text: 'Surviving reply',
        parent_id: `C0/${root}`,
      },
    ]);
    const fetchRange = () =>
      client.database.fetchSlackOriginals({
        place: { sourceId: saved.id, identifier: 'C0' },
        from: now - 600_000,
        to: now,
      });
    await expect(fetchRange()).resolves.toMatchObject({
      status: 'complete',
      limits: [],
      originals: [
        { status: 'deleted' },
        { status: 'recovered', message: { identifier: `C0/${reply}` } },
      ],
    });
    const storedReply = () =>
      query<{ id: string; source_version: string; evidence: string | null }>(
        f.filename,
        `SELECT m.id,m.text,m.deleted,m.original_missing,m.source_version,b.markdown,b.evidence
         FROM source_messages m LEFT JOIN source_message_bodies b ON b.message_id=m.id
         WHERE m.identifier=?`,
        `C0/${reply}`,
      )[0]!;
    const first = storedReply();
    expect(first).toMatchObject({
      text: 'Surviving reply',
      markdown: 'Surviving reply',
    });
    const edited = {
      ts: reply,
      thread_ts: root,
      user: 'UOWNER',
      text: 'Edited reply',
      edited: { ts: ts(40) },
    };
    workspace.threads.set(`C0/${root}`, [deleted, edited]);
    await fetchRange();
    const changed = storedReply();
    expect(changed).toMatchObject({
      id: first.id,
      deleted: 0,
      original_missing: 0,
      text: edited.text,
      markdown: edited.text,
    });
    expect(JSON.parse(changed.evidence!)).toMatchObject({
      original: { text: edited.text },
      revision: JSON.parse(changed.source_version),
    });
    expect(JSON.parse(changed.source_version)).toMatchObject({
      kind: 'edited',
      edited: edited.edited.ts,
    });
    const replyDelete =
      subtype === 'tombstone'
        ? { ts: reply, subtype, thread_ts: root }
        : { ts: ts(30), subtype, deleted_ts: reply, previous_message: edited };
    workspace.threads.set(`C0/${root}`, [deleted, replyDelete]);
    await fetchRange();
    const cleared = storedReply();
    expect(cleared).toMatchObject({
      id: first.id,
      deleted: 1,
      original_missing: 0,
      text: null,
      markdown: null,
      evidence: null,
    });
    workspace.threads.set(`C0/${root}`, [deleted, edited]);
    await fetchRange();
    expect(storedReply()).toEqual(cleared);
  },
  30_000,
);

test.each([
  {
    reason: 'import-failed',
    failure: { ok: true, messages: [{ ts: 'bad' }] },
    description:
      'Accomplice could not finish reading this history after retrying.',
  },
  {
    reason: 'source-restriction',
    failure: { ok: false, error: 'thread_not_found' },
    description: 'Slack does not provide this history.',
  },
])(
  'keeps a $reason thread gap separate from ordinary place coverage',
  async ({ reason, failure, description }) => {
    const f = await fixture(true);
    const workspace = (f.slack.history.workspace = syntheticHistory());
    workspace.places.splice(2);
    // The latest day's records can finish, but the thread fails in the next window.
    const broadcast = workspace.messages.get('C0')!.shift()!;
    let newest: string | null = null;
    let nextWindowStarted = false;
    const gate = Promise.withResolvers<void>();
    const client = await f.restart({
      history: true,
      async afterRead(request) {
        if (request.method !== 'conversations.history') return;
        newest ??= request.oldest;
        if (request.oldest === newest || nextWindowStarted) return;
        nextWindowStarted = true;
        await gate.promise;
      },
    });
    f.slack.history.override = (method, form) => {
      if (method === 'conversations.replies') return { body: failure };
      if (
        method === 'conversations.history' &&
        newest !== null &&
        form.get('oldest') !== newest &&
        form.get('channel') === 'C0' &&
        form.get('cursor') === ''
      ) {
        if (
          nextWindowStarted &&
          f.slack.historyCalls.filter(
            ({ method, params }) =>
              method === 'conversations.history' &&
              params.oldest !== newest &&
              params.channel === 'C0' &&
              !params.cursor,
          ).length > 1
        )
          return;
        return {
          body: {
            ok: true,
            messages: [{ ...broadcast, ts: form.get('oldest')! }],
          },
        };
      }
    };
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    try {
      await waitFor(
        () => nextWindowStarted || undefined,
        fixtureState('the next history window to enter the gate'),
      );
      expect((await client.list())[0]?.health.history).toMatchObject({
        status: 'loading',
        total: 2,
        oldestCoveredAt: Math.round(Number(newest) * 1000),
      });
    } finally {
      gate.resolve();
    }
    const previous = (await waitForHistory(client.list, saved.id)).health
      .history;
    expect(previous.status).toBe('limited');
    expect(
      query(
        f.filename,
        'SELECT reason,place_id,thread_root FROM slack_history_limit',
      ),
    ).toEqual([{ reason, place_id: 'C0', thread_root: workspace.root }]);
    const threadLimit = { changeKind: 'Slack thread replies', description };
    expect(previous).toEqual({ status: 'limited', limits: [threadLimit] });
    expect(
      query(
        f.filename,
        'SELECT place_id,state FROM slack_history_place ORDER BY place_id',
      ),
    ).toEqual([
      { place_id: 'C0', state: 'covered' },
      { place_id: 'G1', state: 'covered' },
    ]);
    const now = Date.now();
    f.slack.history.override = () => undefined;
    const range = {
      place: { sourceId: saved.id, identifier: 'C0' },
      from: now - 600_000,
      to: now,
    };
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'complete',
      limits: [],
    });
    workspace.messages.get('C0')!.unshift(broadcast);
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'partial',
      limits: [threadLimit],
    });
    f.slack.history.override = (method) =>
      method === 'conversations.replies'
        ? { body: { ok: false, error: 'thread_not_found' } }
        : undefined;
    await expect(
      client.database.fetchSlackOriginals(range),
    ).resolves.toMatchObject({
      status: 'partial',
      limits: expect.arrayContaining([
        {
          changeKind: 'Slack thread replies',
          description: 'Slack does not provide this history.',
        },
      ]),
    });
    await expect(
      client.database.fetchSlackOriginals({
        ...range,
        place: { ...range.place, identifier: 'G1' },
      }),
    ).resolves.toMatchObject({ status: 'complete', limits: [] });
    f.slack.history.override = (method) =>
      method === 'conversations.history'
        ? { status: 502, body: { ok: false } }
        : undefined;
    await expect(client.database.fetchSlackOriginals(range)).resolves.toEqual({
      status: 'retryable',
    });
    expect((await client.list())[0]?.health.history).toEqual(previous);
  },
  historyTestTimeoutMs,
);
