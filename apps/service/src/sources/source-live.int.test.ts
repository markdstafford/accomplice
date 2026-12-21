import { isDeepStrictEqual } from 'node:util';
import Sqlite from 'better-sqlite3';
import { participantPage } from '@accomplice/contract';
import { slackTime } from '@accomplice/source-slack';
import { expect, test, vi } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  connected,
  cleanups,
  query,
  liveTestTimeoutMs,
  settle,
  until,
  acked,
  waitForHistory,
} from './sources.test-support.js';

test(
  'places a reply before missing labels are enriched',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    f.slack.history.workspace = workspace;
    let releaseHistory!: () => void;
    let releaseMembers!: () => void;
    let releaseProfiles!: () => void;
    const history = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const members = new Promise<void>((resolve) => {
      releaseMembers = resolve;
    });
    const profiles = new Promise<void>((resolve) => {
      releaseProfiles = resolve;
    });
    f.slack.history.override = (method, params) =>
      method === 'users.profile.get' && params.get('user') === 'URICH'
        ? { body: { ok: true, profile: { display_name: 'Invented profile' } } }
        : undefined;
    let holdMembers = false;
    cleanups.push(async () => {
      releaseHistory();
      releaseMembers();
      releaseProfiles();
    });
    const client = await f.restart({
      live: true,
      history: true,
      conversations: true,
      afterRead: async (request, _slot, signal) => {
        if (
          request.method === 'conversations.history' ||
          request.method === 'users.profile.get' ||
          (holdMembers && request.method === 'users.conversations')
        ) {
          const cancel = new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          await Promise.race([
            cancel,
            request.method === 'conversations.history'
              ? history
              : request.method === 'users.profile.get'
                ? profiles
                : members,
          ]);
        }
      },
    });
    const saved = connected((await client.request(tokens, 'POST', pair)).body);
    await until('the live socket', () => client.wire.sockets.length === 1);
    const socket = client.wire.sockets[0]!;
    socket.hello();
    const initial = await waitFor(async () => {
      const health = (await client.list())[0]!.health;
      if (
        health.live.status === 'current' &&
        health.history.status === 'loading' &&
        health.history.total === 12
      )
        return health.live;
    }, settle('live current while history loads'));
    const ts = slackTime(Date.now());
    const rootTs = slackTime(Date.now() - 30_000);
    const message = {
      type: 'message',
      channel: 'C0',
      ts,
      thread_ts: rootTs,
      user: 'UANCHOR',
      text: 'Invented live message <@UTAG> <#CREFERENCE> <https://example.slack.com/team/ULINK>',
      blocks: [
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: [
                { type: 'user', user_id: 'URICH' },
                { type: 'channel', channel_id: 'CRICH' },
              ],
            },
          ],
        },
      ],
    };
    socket.deliver('env1', 'EvLive', message);
    await acked(socket, 'env1');
    const [placed] = query<{ id: string }>(
      f.filename,
      `
      SELECT m.id FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id
        JOIN conversation_history_members hm ON hm.message_id=m.id
        JOIN conversation_history h ON h.sequence=hm.sequence
        JOIN change_log c ON c.subject_id=h.id AND c.kind='conversation.membership.changed'
        JOIN conversation_units u ON u.id=cm.unit_id AND u.kind='thread' AND u.structural_key=?
      WHERE m.identifier=? AND hm.before_conversation IS NULL
    `,
      'C0/' + rootTs,
      'C0/' + ts,
    );
    expect(placed).toBeDefined();
    const body = () =>
      query<{
        text: string;
        source_version: string;
        markdown: string;
        evidence: string;
      }>(
        f.filename,
        `SELECT m.text,m.source_version,b.markdown,b.evidence FROM source_messages m
         JOIN source_message_bodies b ON b.message_id=m.id WHERE m.id=?`,
        placed!.id,
      )[0]!;
    const firstBody = body();
    expect(firstBody.text).toBe(message.text);
    const [richAccount] = query<{ id: string; name: null }>(
      f.filename,
      "SELECT id, name FROM source_accounts WHERE source_id=? AND identifier='URICH'",
      saved.id,
    );
    const [richPlace] = query<{
      id: string;
      name: null;
      reference_only: number;
    }>(
      f.filename,
      "SELECT id, name, reference_only FROM source_places WHERE source_id=? AND identifier='CRICH'",
      saved.id,
    );
    expect(richAccount).toMatchObject({ name: null });
    expect(richPlace).toMatchObject({ name: null, reference_only: 1 });
    expect(firstBody.markdown).toContain(
      'accomplice://accounts/' + richAccount!.id,
    );
    expect(firstBody.markdown).toContain(
      'accomplice://places/' + richPlace!.id,
    );
    expect(JSON.parse(firstBody.evidence)).toMatchObject({
      revision: JSON.parse(firstBody.source_version),
      original: { text: message.text, blocks: message.blocks },
      translation: {
        representation: 'blocks',
        occurrences: [
          {
            nativeId: 'URICH',
            target: { kind: 'account', id: richAccount!.id },
          },
          { nativeId: 'CRICH', target: { kind: 'place', id: richPlace!.id } },
        ],
      },
    });
    expect(
      query(
        f.filename,
        "SELECT identifier, kind, name, kind_observation FROM source_accounts WHERE source_id=? AND identifier IN ('UANCHOR','UTAG','ULINK') ORDER BY identifier",
        saved.id,
      ),
    ).toEqual(
      ['UANCHOR', 'UTAG'].map((identifier) => ({
        identifier,
        kind: 'unknown',
        name: null,
        kind_observation: null,
      })),
    );
    expect(
      query(
        f.filename,
        "SELECT type, reference_only, name, link FROM source_places WHERE source_id=? AND identifier='CREFERENCE'",
        saved.id,
      ),
    ).toEqual([{ type: 'unknown', reference_only: 1, name: null, link: null }]);
    const [selected] = query<{ mentions: string; links: string }>(
      f.filename,
      'SELECT mentions, links FROM source_messages WHERE id=?',
      placed!.id,
    );
    expect(JSON.parse(selected!.mentions)).toEqual([
      { kind: 'user', identifier: 'UTAG', label: null },
      { kind: 'channel', identifier: 'CREFERENCE', label: null },
    ]);
    expect(JSON.parse(selected!.links)).toEqual([
      expect.objectContaining({ url: 'https://example.slack.com/team/ULINK' }),
    ]);
    const [anchoredAuthor] = query<{ id: string }>(
      f.filename,
      "SELECT id FROM source_accounts WHERE source_id=? AND identifier='UANCHOR'",
      saved.id,
    );
    await vi.waitFor(async () => {
      const response = await client.request('/v1/participants');
      expect(response.status).toBe(200);
      const entries = participantPage.parse(response.body).participants;
      const author = entries.find(({ accounts }) =>
        accounts.some(({ id }) => anchoredAuthor?.id === id),
      );
      expect(author).toMatchObject({
        kind: 'unknown',
        name: 'Unknown participant',
        judgments: {
          labels: [],
          importance: { computed: { state: 'pending' } },
        },
      });
    });
    const address = await client.database.conversationFixture({
      kind: 'address',
      messageId: placed!.id,
    });
    expect(typeof address).toBe('string');
    const path = '/v1/conversations/' + address;
    expect(await client.request(path)).toMatchObject({
      status: 200,
      body: { kind: 'row', row: { address, visibleMessageIds: [placed!.id] } },
    });
    expect(
      await client.request(path, 'GET', undefined, '', false),
    ).toMatchObject({ status: 401 });
    expect(await client.request(path + '?viewer=UOTHER')).toMatchObject({
      status: 400,
    });
    expect(await client.request('/v1/conversations/a%20b')).toMatchObject({
      status: 400,
    });
    expect(await client.request('/v1/conversations/missing')).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    const log = () =>
      query(
        f.filename,
        `SELECT c.kind FROM change_log c JOIN source_messages m ON c.subject_id=m.id WHERE m.identifier=? AND c.kind LIKE 'source-message.%'`,
        'C0/' + ts,
      );
    expect(log()).toEqual([{ kind: 'source-message.new' }]);
    socket.deliver('env2', 'EvLive', message);
    await acked(socket, 'env2');
    expect(log()).toHaveLength(1);
    expect(body()).toEqual(firstBody);
    releaseProfiles();
    await until(
      'the rich account profile to be committed',
      () =>
        query<{ name: string }>(
          f.filename,
          'SELECT name FROM source_accounts WHERE id=?',
          richAccount!.id,
        )[0]?.name === 'Invented profile',
    );
    expect(body()).toEqual(firstBody);

    holdMembers = true;
    workspace.places.unshift({ ...workspace.places[2]!, id: 'DNEW' });
    const dm = { ...message, channel: 'DNEW', text: 'Invented direct message' };
    socket.deliver('env3', 'EvNewDM', dm);
    await until('the unknown DM check to be pending', async () => {
      const health = (await client.list())[0]!.health;
      return (
        health.conversationCheckPending === true &&
        isDeepStrictEqual(health.live, initial)
      );
    });
    expect(socket.acks).not.toContain('env3');
    expect(
      query(
        f.filename,
        'SELECT id FROM source_messages WHERE place_id=?',
        'DNEW',
      ),
    ).toHaveLength(0);
    socket.deliver('env4', 'EvSecond', {
      ...message,
      ts: slackTime(Date.now()),
    });
    await acked(socket, 'env4');
    releaseMembers();
    await acked(socket, 'env3');
    expect(
      query(
        f.filename,
        'SELECT id FROM source_messages WHERE place_id=?',
        'DNEW',
      ),
    ).toHaveLength(1);
    expect((await client.list())[0]!.health).toMatchObject({ live: initial });
    expect(
      (await client.list())[0]!.health.conversationCheckPending,
    ).toBeUndefined();

    socket.refresh();
    await until(
      'the replacement socket',
      () => client.wire.sockets.length === 2,
    );
    const replacement = client.wire.sockets[1]!;
    expect(socket.readyState).toBe(1);
    replacement.hello();
    await until(
      'the superseded socket to close',
      () => socket.readyState === 3,
    );
    expect((await client.list())[0]!.health).toMatchObject({ live: initial });
    expect(
      query(
        f.filename,
        'SELECT source_id FROM slack_event_receipt WHERE event_id=?',
        'EvLive',
      ),
    ).toEqual([{ source_id: saved.id }]);
    releaseHistory();
  },
  liveTestTimeoutMs,
);

test.each([false, true])(
  'restart checks access before recovering an hour (omit older search hit: %s)',
  async (omitHit) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(2);
    const now = Date.now();
    const interrupted = now - 60 * 60_000;
    const edit = slackTime(interrupted + 60_000);
    const deleted = slackTime(interrupted + 70_000);
    const oldRoot = slackTime(interrupted - 60 * 86_400_000);
    const newReply = slackTime(interrupted + 90_000);
    const missed = slackTime(interrupted + 120_000);
    workspace.messages.set('C0', [
      { ts: deleted, text: 'Will be deleted' },
      { ts: edit, text: 'Will be edited' },
    ]);
    workspace.messages.set('G1', [
      { ts: edit, text: 'Previously visible private content' },
    ]);
    f.slack.history.workspace = workspace;
    const first = await f.restart({ history: true, live: true });
    const saved = connected((await first.request(tokens, 'POST', pair)).body);
    await until('the first live socket', () => first.wire.sockets.length === 1);
    first.wire.sockets[0]!.hello();
    await until(
      'the first import of both places',
      () =>
        query(
          f.filename,
          'SELECT text FROM source_messages WHERE place_id IN (?,?)',
          'C0',
          'G1',
        ).length === 3,
    );
    const privateId = query<{ id: string }>(
      f.filename,
      'SELECT id FROM source_messages WHERE place_id=?',
      'G1',
    )[0]!.id;
    const publicId = query<{ id: string }>(
      f.filename,
      'SELECT id FROM source_messages WHERE identifier=?',
      'C0/' + edit,
    )[0]!.id;
    await first.stop();
    // Simulate an hour of sleep from the persisted checkpoint, without changing the host clock.
    const sqlite = new Sqlite(f.filename);
    sqlite
      .prepare('UPDATE slack_live_state SET confirmed_ms=?,gap_start_ms=NULL')
      .run(interrupted);
    sqlite.close();
    workspace.places.splice(1, 1, { ...workspace.places[0]!, id: 'CGAIN' });
    workspace.messages.set('C0', [
      { ts: missed, text: 'Missed message' },
      { ts: edit, text: 'Edited while asleep', edited: { ts: missed } },
    ]);
    workspace.messages.set('CGAIN', []);
    workspace.threads.set('C0/' + oldRoot, [
      { ts: oldRoot, text: 'Root from two months ago', reply_count: 2 },
      {
        ts: slackTime(interrupted - 59 * 86_400_000),
        thread_ts: oldRoot,
        text: 'Earlier reply',
      },
      { ts: newReply, thread_ts: oldRoot, text: 'Search-only reply' },
    ]);
    f.slack.history.search = omitHit
      ? []
      : [
          {
            channel: { id: 'C0' },
            ts: newReply,
            thread_ts: oldRoot,
            text: 'Do not use this snippet',
          },
          { channel: { id: 'G1' }, ts: newReply, thread_ts: oldRoot },
          { channel: { id: 'C0' }, ts: newReply, thread_ts: oldRoot },
        ];
    let allow!: () => void;
    const membership = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const second = await f.restart({
      history: true,
      live: true,
      afterRead: async (request, _slot, signal) => {
        if (request.method !== 'users.conversations') return;
        await Promise.race([
          membership,
          new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          ),
        ]);
      },
    });
    await until(
      'the restarted live socket',
      () => second.wire.sockets.length === 1,
    );
    second.wire.sockets[0]!.hello();
    await until('the access check to hold the gap', async () => {
      const health = (await second.list())[0]!.health;
      return (
        health.live.status === 'behind' &&
        health.live.reason === 'catching up' &&
        health.accessCheckPending === true
      );
    });
    expect(
      await second.database.fetchSlackOriginals({
        messageIds: [publicId, privateId],
      }),
    ).toMatchObject({
      originals: [
        { status: 'unavailable', id: publicId },
        { status: 'unavailable', id: privateId },
      ],
    });
    const allowedAt = Date.now();
    allow();
    const live = await waitFor(async () => {
      const row = (await second.list()).find(
        (source) => source.id === saved.id,
      )!;
      if (row.health.live.status === 'current') return row.health;
    }, settle('live to be current after recovery'));
    expect(live.live).toMatchObject({ since: expect.any(Number) });
    // Coverage starts when the socket opened, not when the access check ended.
    if (live.live.status === 'current')
      expect(live.live.since).toBeLessThanOrEqual(allowedAt);
    expect(live.accessCheckPending).toBeUndefined();
    expect(live.coverageLimits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'older-thread-replies',
          period: expect.objectContaining({ from: interrupted }),
        }),
        expect.objectContaining({ kind: 'gap-edits-deletions' }),
      ]),
    );
    expect(
      query(
        f.filename,
        'SELECT place,visible FROM source_place_access WHERE place IN (?,?) ORDER BY place',
        'G1',
        'CGAIN',
      ),
    ).toEqual([
      { place: 'CGAIN', visible: 1 },
      { place: 'G1', visible: 0 },
    ]);
    expect(
      query(
        f.filename,
        'SELECT text,deleted FROM source_messages WHERE place_id=? AND timestamp=?',
        'C0',
        deleted,
      ),
    ).toEqual([{ text: null, deleted: 1 }]);
    expect(
      query(
        f.filename,
        'SELECT text FROM source_messages WHERE place_id=? AND timestamp IN (?,?) ORDER BY timestamp',
        'C0',
        edit,
        missed,
      ),
    ).toEqual([{ text: 'Edited while asleep' }, { text: 'Missed message' }]);
    expect(
      query(
        f.filename,
        'SELECT text FROM source_messages WHERE place_id=? AND (timestamp=? OR parent_id=?) ORDER BY timestamp',
        'C0',
        oldRoot,
        'C0/' + oldRoot,
      ),
    ).toEqual(
      omitHit
        ? []
        : [
            { text: 'Root from two months ago' },
            { text: 'Earlier reply' },
            { text: 'Search-only reply' },
          ],
    );
    expect(
      await second.database.fetchSlackOriginals({
        messageIds: [publicId, privateId],
      }),
    ).toMatchObject({
      originals: [
        { status: 'recovered' },
        { status: 'unavailable', id: privateId },
      ],
    });
  },
  liveTestTimeoutMs,
);

test(
  'commits emoji references with new and edited Slack messages',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    const home = { ...workspace.places[0]!, is_ext_shared: false };
    workspace.places[0] = home;
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({ live: true, history: true });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    await until('the live socket', () => c.wire.sockets.length === 1);
    const socket = c.wire.sockets[0]!;
    socket.hello();
    await waitForHistory(c.list, saved.id);
    await until(
      'the live socket to be current',
      async () => (await c.list())[0]!.health.live.status === 'current',
    );
    const ts = slackTime(Date.now());
    const text = 'Unchanged legacy text';
    const blocks = (name: string) => [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'emoji', name }],
          },
        ],
      },
    ];
    const event = {
      type: 'message',
      channel: 'C0',
      ts,
      text,
      blocks: blocks('shipit'),
    };
    const body = () =>
      query<{ markdown: string; evidence: string }>(
        f.filename,
        'SELECT b.markdown, b.evidence FROM source_messages m JOIN source_message_bodies b ON b.message_id=m.id WHERE m.source_id=? AND m.identifier=?',
        saved.id,
        'C0/' + ts,
      )[0];
    const emoji = () =>
      query<{
        id: string;
        shortcode: string;
        workspace_id: string;
        source_id: string | null;
        place_identifier: string | null;
      }>(f.filename, 'SELECT * FROM source_emoji ORDER BY shortcode');
    const check = (shortcode: string, original: object, revision: object) => {
      const row = emoji().find((row) => row.shortcode === shortcode);
      expect(row).toMatchObject({
        workspace_id: saved.workspaceId,
        source_id: null,
        place_identifier: null,
      });
      const stored = body()!;
      expect(stored.markdown).toBe(
        '![:' + shortcode + ':](accomplice://emoji/' + row!.id + ')',
      );
      expect(JSON.parse(stored.evidence)).toMatchObject({
        original,
        revision,
        translation: {
          occurrences: [
            {
              kind: 'emoji',
              shortcode,
              target: { kind: 'emoji', id: row!.id },
            },
          ],
        },
      });
    };

    socket.deliver('emoji-new', 'EvEmojiNew', event);
    await acked(socket, 'emoji-new');
    check('shipit', { text, blocks: event.blocks }, { kind: 'original' });
    const [first] = emoji();

    const editTime = slackTime(Date.now() + 100);
    const edited = {
      ts,
      text,
      blocks: blocks('approved'),
      edited: { ts: editTime },
    };
    const update = {
      type: 'message',
      channel: 'C0',
      subtype: 'message_changed',
      event_ts: editTime,
      message: edited,
      previous_message: event,
    };
    socket.deliver('emoji-edit', 'EvEmojiEdit', update);
    await acked(socket, 'emoji-edit');
    check(
      'approved',
      { text, blocks: edited.blocks },
      { kind: 'edited', edited: editTime },
    );
    const accepted = body();
    const rows = emoji();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.shortcode === 'shipit')).toEqual(first);

    socket.deliver('emoji-stale', 'EvEmojiStale', {
      ...update,
      message: { ...edited, blocks: blocks('stale'), edited: { ts } },
    });
    await acked(socket, 'emoji-stale');
    expect(body()).toEqual(accepted);
    expect(emoji()).toEqual(rows);
  },
  liveTestTimeoutMs,
);

test(
  'accepts live delivery through the same body writer',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places.splice(1);
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      live: true,
      history: true,
      liveFaults: true,
      conversations: true,
    });
    const saved = connected((await c.request(tokens, 'POST', pair)).body);
    const active = async (index: number) => {
      await until(
        `live socket ${index + 1}`,
        () => c.wire.sockets.length > index,
      );
      const socket = c.wire.sockets[index]!;
      socket.hello();
      await until(
        `live to be current on socket ${index + 1}`,
        async () => (await c.list())[0]!.health.live.status === 'current',
      );
      return socket;
    };
    const first = await active(0);
    await until('the first place access', () =>
      isDeepStrictEqual(
        query(f.filename, 'SELECT place FROM source_place_access'),
        [{ place: 'C0' }],
      ),
    );
    const ts = slackTime(Date.now());
    const event = {
      type: 'message',
      channel: 'C0',
      ts,
      text: 'Atomic *test* message',
      edited: { ts },
    };
    const effect = () =>
      query<{
        text: string;
        markdown: string;
        evidence: string;
        revision: string;
      }>(
        f.filename,
        `SELECT m.text, b.markdown, b.evidence, m.source_version AS revision
          FROM source_messages m LEFT JOIN source_message_bodies b ON b.message_id=m.id
          WHERE m.identifier=?`,
        'C0/' + ts,
      );
    const receipts = () =>
      query(
        f.filename,
        'SELECT event_id FROM slack_event_receipt WHERE source_id=?',
        saved.id,
      );
    await waitForHistory(c.list, saved.id);
    const formation = () =>
      query(
        f.filename,
        `
      SELECT
        (SELECT count(*) FROM conversation_membership) AS members,
        (SELECT count(*) FROM conversation_history) AS history,
        (SELECT count(*) FROM conversation_history_members) AS history_members,
        (SELECT count(*) FROM change_log WHERE kind LIKE 'conversation.%') AS events,
        (SELECT json_group_array(json_array(id, last_trigger_seq)) FROM
          (SELECT id, last_trigger_seq FROM jobs WHERE type LIKE 'conversations.%' ORDER BY id)
        ) AS triggers
    `,
      );
    // Observe the rejected writer call before the coordinator commits the
    // independent socket gap, which legitimately writes visibility and jobs.
    let rolledBack: ReturnType<typeof formation> | undefined;
    let beforeAck: ReturnType<typeof effect> | undefined;
    const live = c.database.slackLive.bind(c.database);
    vi.spyOn(c.database, 'slackLive').mockImplementation(async (command) => {
      try {
        const reply = await live(command);
        if (command.kind === 'event' && command.event.eventId === 'EvCrash')
          beforeAck = effect();
        return reply;
      } catch (error) {
        if (command.kind === 'event' && command.event.eventId === 'EvCrash')
          rolledBack = formation();
        throw error;
      }
    });
    try {
      await c.database.setSlackTestFault('intake-commit', true);
      const before = formation();
      first.deliver('first', 'EvCrash', event);
      await until(
        'the failed intake to close its socket',
        () => first.readyState === 3,
      );
      expect(first.acks).not.toContain('first');
      expect(effect()).toHaveLength(0);
      expect(receipts()).toEqual([]);
      expect(rolledBack).toEqual(before);
      await c.database.setSlackTestFault('intake-commit', false);
      const second = await active(1);
      second.loseNextAck = true;
      expect(
        second.retry('first', 'second', 'EvCrash', event, Date.now()),
      ).toBe(true);
      await until(
        'the lost ack to close its socket',
        () => second.readyState === 3,
      );
      expect(second.acks).not.toContain('second');
      expect(effect()).toHaveLength(1);
      const accepted = beforeAck!;
      expect(accepted).toEqual(effect());
      expect(accepted[0]?.text).toBe(event.text);
      expect(accepted[0]?.markdown.trim()).toBe('Atomic **test** message');
      expect(JSON.parse(accepted[0]!.evidence)).toMatchObject({
        revision: JSON.parse(accepted[0]!.revision),
        original: { text: event.text },
        context: { workspaceId: 'TACME' },
        translation: { representation: 'text', occurrences: [], blocks: [] },
      });
      expect(receipts()).toEqual([{ event_id: 'EvCrash' }]);
      workspace.messages.set('C0', [{ ts, text: 'Older original' }]);
      const third = await active(2);
      third.retry('second', 'third', 'EvCrash', event, Date.now());
      await acked(third, 'third');
      expect(effect()).toEqual(accepted);
      expect(receipts()).toEqual([{ event_id: 'EvCrash' }]);
      expect(
        query(
          f.filename,
          `SELECT c.kind FROM change_log c JOIN source_messages m ON c.subject_id=m.id WHERE m.identifier=? AND c.kind='source-message.new'`,
          'C0/' + ts,
        ),
      ).toHaveLength(1);
    } finally {
      await c.database.setSlackTestFault('intake-commit', false);
    }
  },
  liveTestTimeoutMs,
);
