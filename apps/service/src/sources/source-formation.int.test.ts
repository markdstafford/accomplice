import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { ApplicationDatabase } from '@accomplice/store';
import {
  CommonRecords,
  initialHealth,
  lockSourceIdentity,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { slackTime } from '@accomplice/source-slack';
import { conversationResponse } from '@accomplice/contract';
import { expect, test } from 'vitest';
import {
  installGroupingRoute,
  scriptedGrouping,
} from '../grouping.test-support.js';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  connected,
  query,
  liveTestTimeoutMs,
  settle,
  until,
  acked,
  waitForHistory,
  waitForPlacement,
  hello,
  liveAgain,
} from './sources.test-support.js';

// Use the real pre-formation migration journal so the first emitted writer
// must migrate a database that already has Slack records and access grants.
async function legacyConversationSeed(
  filename: string,
  now: number,
  grouping = false,
) {
  const previous = join(dirname(filename), 'pre-conversations-migrations');
  const migrations = new URL(
    '../../../../packages/store/migrations/',
    import.meta.url,
  );
  const journal = JSON.parse(
    await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx < 13);
  await mkdir(join(previous, 'meta'), { recursive: true });
  await writeFile(
    join(previous, 'meta', '_journal.json'),
    JSON.stringify(journal),
  );
  for (const { tag } of journal.entries)
    await copyFile(
      new URL(tag + '.sql', migrations),
      join(previous, tag + '.sql'),
    );

  const db = new ApplicationDatabase(filename);
  try {
    db.migrate(previous);
    // Let the current CommonRecords writer populate its clocks and grants,
    // then restore the real pre-formation table shapes before startup.
    const writerColumns = [
      ['source_places', 'dm_peer', 'text'],
      ['source_messages', 'qualifying_edit', 'text'],
      ['source_messages', 'qualifying_post', 'integer DEFAULT 1 NOT NULL'],
      ['source_messages', 'original_missing', 'integer DEFAULT 0 NOT NULL'],
      ['source_activities', 'visibility', 'text'],
      ['source_work_items', 'visibility', 'text'],
    ] as const;
    db.transaction((tx) => {
      for (const [table, name, type] of writerColumns)
        tx.db.run(sql.raw(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`));
    });
    registerSourceChanges(db);
    const jobs = new Jobs(db);
    const properties = new Properties(db, jobs);
    const records = new CommonRecords(db, properties, jobs);
    properties.seal();
    const ids = db.transaction((tx) => {
      const sourceId = 'synthetic-legacy-source';
      const viewer = 'UPRIYA';
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TACME',
          workspaceName: 'Synthetic legacy',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ASYNTHETIC',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now), now);
      lockSourceIdentity(tx, sourceId);
      if (grouping) installGroupingRoute(tx);
      return ['C0', 'C8'].map((identifier) => {
        const place = { sourceId, identifier };
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        records.access(
          tx,
          { place, viewer, sourceVersion, visible: true },
          now,
        );
        records.place(
          tx,
          {
            ...place,
            type: 'channel',
            name: 'Legacy fixture',
            link: null,
            sourceVersion,
          },
          now,
          viewer,
        );
        const timestamp = slackTime(now - 10_000);
        return records.message(
          tx,
          {
            sourceId,
            identifier: identifier + '/' + timestamp,
            place,
            link: null,
            timestamp,
            sourceTime: now - 10_000,
            sourceVersion: { kind: 'original', observation: 1 },
            markup: {
              text: 'Invented legacy message in ' + identifier,
              mentions: [],
              links: [],
              references:
                grouping && identifier === 'C8'
                  ? [
                      {
                        position: 0,
                        namespace: 'slack',
                        resolution: 'unresolved',
                        identifier: 'synthetic.slack.com/C0/' + timestamp,
                        label: null,
                        nativeEvent: null,
                      },
                    ]
                  : [],
            },
          },
          now,
          viewer,
        ).id;
      });
    });
    db.transaction((tx) => {
      for (const [table, name] of writerColumns)
        tx.db.run(sql.raw(`ALTER TABLE ${table} DROP COLUMN ${name}`));
    });
    return ids;
  } finally {
    db.close();
  }
}

test('emitted service returns 503 during a partial seed and the next writer resumes it', async () => {
  const f = await fixture(true, { unmigrated: true });
  const [first, second] = await legacyConversationSeed(f.filename, f.now());
  const checkpoint = () =>
    query<{ cursor_place: string; seeded: number }>(
      f.filename,
      'SELECT cursor_place, seeded FROM conversation_maintenance WHERE key = ?',
      'slack',
    )[0];
  const memberships = () =>
    query<{ message_id: string; unit_id: string; conversation_id: string }>(
      f.filename,
      'SELECT message_id, unit_id, conversation_id FROM conversation_membership ORDER BY message_id',
    );
  const paused = await f.restart({
    start: false,
    conversations: true,
    pauseConversationSeed: true,
  });
  const firstCheckpoint = await waitFor(
    () => {
      const state = checkpoint();
      return state?.cursor_place === 'C0' ? state : undefined;
    },
    settle('the first seed checkpoint to commit', 10_000),
  );
  expect(firstCheckpoint).toEqual({ cursor_place: 'C0', seeded: 0 });
  const partial = memberships();
  expect(partial).toMatchObject([{ message_id: first }]);
  expect(await paused.request('/health')).toMatchObject({
    status: 200,
    body: { status: 'ready', database: 'ok' },
  });
  expect(
    await paused.request('/v1/conversations/synthetic-valid-address'),
  ).toMatchObject({
    status: 503,
    body: { error: { code: 'storage_unavailable' } },
  });
  await paused.stop();

  const resumed = await f.restart({ start: false, conversations: true });
  const finalCheckpoint = await waitFor(
    () => {
      const state = checkpoint();
      return state?.seeded === 1 ? state : undefined;
    },
    settle('the restarted writer to finish the local seed', 10_000),
  );
  expect(finalCheckpoint).toEqual({ cursor_place: 'C8', seeded: 1 });
  const completed = memberships();
  expect(completed).toEqual(
    expect.arrayContaining([
      partial[0],
      expect.objectContaining({ message_id: second }),
    ]),
  );
  expect(completed).toHaveLength(2);
  expect(
    query(
      f.filename,
      'SELECT message_id FROM conversation_history_members WHERE before_conversation IS NULL ORDER BY message_id',
    ),
  ).toEqual([first, second].sort().map((message_id) => ({ message_id })));
  await waitForPlacement(f.filename);
  const address = await resumed.database.conversationFixture({
    kind: 'address',
    messageId: second!,
  });
  expect(typeof address).toBe('string');
  expect(await resumed.request('/v1/conversations/' + address)).toMatchObject({
    status: 200,
    body: { kind: 'row', row: { visibleMessageIds: [second] } },
  });
  expect(
    await resumed.request('/v1/conversations/synthetic-valid-address'),
  ).toEqual({ status: 404, body: { kind: 'not_found' } });
}, 30_000);

test(
  'conversation addresses follow the saved cohort through writer-only merge and split',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter((place) =>
      ['C0', 'C8', 'G1', 'D2'].includes(place.id),
    );
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.places.forEach((place) => workspace.messages.set(place.id, []));
    f.slack.history.workspace = workspace;
    let afterRead: (() => Promise<void>) | undefined;
    const c = await f.restart({
      live: true,
      history: true,
      conversations: true,
      afterConversationRead: async () => afterRead?.(),
    });
    connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await until(
      'four fixture places to be visible',
      () =>
        query(
          f.filename,
          'SELECT place FROM source_place_access WHERE visible=1',
        ).length === 4,
    );
    const time = Date.now() - 120_000;
    async function write(
      envelope: string,
      channel: string,
      offset: number,
      text: string,
    ) {
      const ts = slackTime(time + offset);
      socket.deliver(envelope, 'Ev' + envelope, {
        type: 'message',
        channel,
        ts,
        text,
        user: 'UOWNER',
      });
      await acked(socket, envelope);
      const [member] = query<{ id: string; conversation_id: string }>(
        f.filename,
        `
        SELECT m.id, cm.conversation_id FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id WHERE m.identifier=?
      `,
        channel + '/' + ts,
      );
      expect(member).toBeDefined();
      return member!;
    }
    const a = await write('AddressA', 'C0', 0, 'Invented rollout decision');
    const b = await write('AddressB', 'C8', 1000, 'Invented rollout follow-up');
    await waitForPlacement(f.filename);
    const addressB = await c.database.conversationFixture({
      kind: 'address',
      messageId: b.id,
    });
    expect(typeof addressB).toBe('string');
    const b2 = await write(
      'AddressB2',
      'C8',
      2000,
      'Invented additional detail',
    );
    expect(b.conversation_id).toBe(b2.conversation_id);
    expect(
      await c.database.conversationFixture({
        kind: 'merge',
        left: a.conversation_id,
        right: b.conversation_id,
        proof: a.id,
      }),
    ).toBe(a.conversation_id);
    expect(
      await c.database.conversationFixture({
        kind: 'split',
        conversationId: a.conversation_id,
        messages: [b2.id],
        proof: a.id,
      }),
    ).toContain(a.conversation_id);
    await waitForPlacement(f.filename);
    const path = '/v1/conversations/' + addressB;
    expect(await c.request(path)).toMatchObject({
      status: 200,
      body: {
        kind: 'choices',
        choices: [{ messageCount: 2 }, { messageCount: 1 }],
      },
    });
    const [separated] = query<{ message_id: string }>(
      f.filename,
      'SELECT message_id FROM conversation_serving_retired_members WHERE address=? AND message_id=?',
      addressB,
      b2.id,
    );
    expect(separated?.message_id).toBe(b2.id);
    const left = await c.database.conversationFixture({
      kind: 'address',
      messageId: a.id,
    });
    expect(await c.request('/v1/conversations/' + left)).toMatchObject({
      status: 200,
      body: { kind: 'row', row: { visibleMessageIds: [a.id, b.id] } },
    });

    // The two public rows are initially separate after the split. Merge
    // them again using just a private post, then revoke after the writer
    // returns the combined snapshot but before Fastify admits it.
    const bridge = await write(
      'AddressBridge',
      'G1',
      3000,
      'Invented private evidence',
    );
    const separatedId = query<{ conversation_id: string }>(
      f.filename,
      'SELECT conversation_id FROM conversation_membership WHERE message_id=?',
      b2.id,
    )[0]!.conversation_id;
    const right = await c.database.conversationFixture({
      kind: 'address',
      messageId: b2.id,
    });
    await c.database.conversationFixture({
      kind: 'merge',
      left: a.conversation_id,
      right: separatedId,
      proof: bridge.id,
    });
    await waitForPlacement(f.filename);
    expect(await c.request('/v1/conversations/' + left)).toMatchObject({
      status: 200,
      body: {
        row: {
          visibleMessageIds: [a.id, b.id, b2.id],
          mergeExplanations: expect.arrayContaining([expect.any(Object)]),
        },
      },
    });
    const held = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    afterRead = async () => {
      afterRead = undefined;
      held.resolve();
      await finished.promise;
    };
    const pending = c.request('/v1/conversations/' + left);
    try {
      await held.promise;
      socket.deliver('revoke-conversation-proof', 'EvRevokeConversationProof', {
        type: 'member_left_channel',
        channel: 'G1',
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      await acked(socket, 'revoke-conversation-proof');
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          'G1',
        ),
      ).toEqual([{ visible: 0 }]);
    } finally {
      finished.resolve();
    }
    // Staged replay regroups after the revoke commits. A read caught in that
    // window fails closed with 404; it never serves the revoked message.
    const caught = await pending;
    if (caught.status !== 404)
      expect(caught).toMatchObject({
        status: 200,
        body: { row: { visibleMessageIds: [a.id, b.id] } },
      });
    expect(
      await waitFor(
        async () => {
          const settled = await c.request('/v1/conversations/' + left);
          return settled.status === 200 ? settled : undefined;
        },
        settle('the regrouped row to serve after the revoke', 5000),
      ),
    ).toMatchObject({
      status: 200,
      body: {
        row: {
          visibleMessageIds: [a.id, b.id],
          mergeExplanations: [{ support: expect.any(Array) }],
        },
      },
    });
    expect(await c.request('/v1/conversations/' + right)).toMatchObject({
      status: 200,
      body: { row: { visibleMessageIds: [b2.id], mergeExplanations: [] } },
    });
  },
  liveTestTimeoutMs,
);

test(
  'emitted conversation reads preserve a rollout split and hide private destinations and property inputs',
  async () => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter((place) =>
      ['C0', 'C8', 'G1', 'D2'].includes(place.id),
    );
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.places.forEach((place) => workspace.messages.set(place.id, []));
    workspace.members.push({
      id: 'UPRIVATE',
      name: 'Synthetic private author',
      team_id: 'TACME',
      deleted: false,
    });
    f.slack.history.workspace = workspace;
    const c = await f.restart({
      live: true,
      history: true,
      conversations: true,
    });
    const source = connected((await c.request(tokens, 'POST', pair)).body);
    const socket = await hello(c);
    await liveAgain(c);
    await waitForHistory(c.list, source.id);
    const time = Date.now() - 120_000;
    const stamp = (offset: number) => slackTime(time + offset);
    const send = async (eventId: string, payload: object) => {
      socket.deliver(eventId, eventId, payload);
      await acked(socket, eventId);
    };
    function member(channel: string, ts: string) {
      const result = query<{ id: string; conversation_id: string }>(
        f.filename,
        `
        SELECT m.id, cm.conversation_id FROM source_messages m
        JOIN conversation_membership cm ON cm.message_id=m.id WHERE m.identifier=?
      `,
        channel + '/' + ts,
      )[0];
      expect(
        result,
        'the accepted message and membership should be committed',
      ).toBeDefined();
      return result!;
    }
    async function write(
      eventId: string,
      channel: string,
      ts: string,
      text: string,
      user = 'UPRIYA',
      thread?: string,
    ) {
      await send(eventId, {
        type: 'message',
        channel,
        ts,
        text,
        user,
        ...(thread ? { thread_ts: thread } : {}),
      });
      return member(channel, ts);
    }
    async function address(messageId: string) {
      await waitForPlacement(f.filename);
      const result = await c.database.conversationFixture({
        kind: 'address',
        messageId,
      });
      expect(typeof result).toBe('string');
      return result as string;
    }
    const read = (token: string) => c.request('/v1/conversations/' + token);
    async function row(token: string) {
      await waitForPlacement(f.filename);
      const result = await read(token);
      expect(result.status).toBe(200);
      const body = conversationResponse.parse(result.body);
      if (body.kind !== 'row') throw new Error('Expected one conversation row');
      return body.row;
    }

    const rollout = await write('EvRollout', 'C0', stamp(0), 'Release rollout');
    const hiring = await write(
      'EvHiring',
      'C0',
      stamp(1000),
      'Hiring discussion',
    );
    const rolloutAddress = await address(rollout.id);
    expect(await address(hiring.id)).toBe(rolloutAddress);
    expect((await row(rolloutAddress)).visibleMessageIds).toEqual([
      rollout.id,
      hiring.id,
    ]);
    await c.database.conversationFixture({
      kind: 'split',
      conversationId: rollout.conversation_id,
      messages: [hiring.id],
      proof: rollout.id,
    });
    const hiringAddress = await address(hiring.id);
    expect(hiringAddress).not.toBe(rolloutAddress);
    expect((await row(rolloutAddress)).visibleMessageIds).toEqual([rollout.id]);
    expect((await row(hiringAddress)).visibleMessageIds).toEqual([hiring.id]);
    expect(member('C0', stamp(0))).toEqual(rollout);
    expect(
      query(
        f.filename,
        `
      SELECT hm.message_id FROM conversation_history_members hm
      JOIN conversation_history h ON h.sequence=hm.sequence
      WHERE h.kind='split' AND hm.before_conversation=? AND hm.before_conversation<>hm.after_conversation
    `,
        rollout.conversation_id,
      ),
    ).toEqual([{ message_id: hiring.id }]);

    const publicPost = await write(
      'EvPublicPost',
      'C8',
      stamp(2000),
      'Original public text',
    );
    const deleted = await write(
      'EvDeletedPost',
      'C8',
      stamp(2500),
      'Deleted fixture text',
      'UPRIVATE',
      stamp(2000),
    );
    expect(deleted.conversation_id).toBe(publicPost.conversation_id);
    await send('EvEditPublic', {
      type: 'message',
      subtype: 'message_changed',
      channel: 'C8',
      event_ts: stamp(6000),
      message: {
        ts: stamp(2000),
        user: 'UPRIYA',
        text: 'Edited public text',
        edited: { ts: stamp(6000) },
      },
    });
    await send('EvRemoveReply', {
      type: 'message',
      subtype: 'message_deleted',
      channel: 'C8',
      event_ts: stamp(10_000),
      deleted_ts: stamp(2500),
      previous_message: { ts: stamp(2500), thread_ts: stamp(2000) },
    });
    expect(member('C8', stamp(2000))).toEqual(publicPost);
    expect(member('C8', stamp(2500))).toEqual(deleted);

    const privatePost = await write(
      'EvPrivatePost',
      'G1',
      stamp(3000),
      'Original private text',
      'UPRIVATE',
    );
    await send('EvEditPrivate', {
      type: 'message',
      subtype: 'message_changed',
      channel: 'G1',
      event_ts: stamp(8000),
      message: {
        ts: stamp(3000),
        user: 'UPRIVATE',
        text: 'Edited private text',
        edited: { ts: stamp(8000) },
      },
    });
    const dm = await write('EvDmRoot', 'D2', stamp(4000), 'Invented DM root');
    const dmReply = await write(
      'EvDmReply',
      'D2',
      stamp(4500),
      'Invented DM reply',
      'UPRIYA',
      stamp(4000),
    );
    expect((await row(await address(dm.id))).visibleMessageIds).toEqual([
      dm.id,
      dmReply.id,
    ]);

    const authors = await waitFor(() => {
      const views = query<{ identifier: string; id: string }>(
        f.filename,
        `
        SELECT a.identifier, va.view_id AS id FROM source_accounts a
        JOIN participant_view_accounts va ON va.account_id=a.id
        WHERE a.identifier IN ('UPRIYA','UPRIVATE')
      `,
      );
      if (views.length === 2)
        return new Map(views.map(({ identifier, id }) => [identifier, id]));
    }, settle('the two fixture author views to be committed'));
    const places = new Map(
      query<{ identifier: string; id: string }>(
        f.filename,
        'SELECT identifier, id FROM source_places',
      ).map(({ identifier, id }) => [identifier, id]),
    );

    await c.database.conversationFixture({
      kind: 'merge',
      left: publicPost.conversation_id,
      right: privatePost.conversation_id,
      proof: publicPost.id,
    });
    const saved = await address(publicPost.id);
    expect((await row(saved)).visibleMessageIds).toEqual([
      publicPost.id,
      deleted.id,
      privatePost.id,
    ]);
    await c.database.conversationFixture({
      kind: 'merge',
      left: rollout.conversation_id,
      right: publicPost.conversation_id,
      proof: rollout.id,
    });

    const mixed = await row(rolloutAddress);
    expect(mixed).toMatchObject({
      visibleMessageIds: [
        rollout.id,
        publicPost.id,
        deleted.id,
        privatePost.id,
      ],
      properties: {
        places: {
          value: ['C0', 'C8', 'G1'].map((key) => ({
            itemKind: 'source-place',
            itemId: places.get(key),
          })),
        },
        participants: {
          value: ['UPRIYA', 'UPRIVATE'].map((key) => ({
            itemKind: 'participant',
            itemId: authors.get(key),
          })),
        },
        startedAt: { value: time },
        lastActivityAt: { value: time + 8000 },
        messageCount: { value: 4 },
      },
    });
    expect(mixed.messages).toContainEqual({
      id: publicPost.id,
      sourceTime: stamp(2000),
      deleted: false,
      text: 'Edited public text',
    });
    expect(mixed.messages).toContainEqual({
      id: deleted.id,
      sourceTime: stamp(2500),
      deleted: true,
      text: null,
    });
    expect(JSON.stringify(mixed)).not.toContain('Deleted fixture text');
    expect(mixed.mergeExplanations).toHaveLength(2);

    async function access(eventId: string, visible: boolean) {
      await send(eventId, {
        type: visible ? 'member_joined_channel' : 'member_left_channel',
        channel: 'G1',
        user: 'UPRIYA',
        event_ts: slackTime(Date.now()),
      });
      expect(
        query(
          f.filename,
          'SELECT visible FROM source_place_access WHERE place=?',
          'G1',
        ),
      ).toEqual([{ visible: Number(visible) }]);
    }

    await access('EvFirstPrivateRevoke', false);
    // Still one shared conversation; the permitted inputs must be rebuilt.
    expect(member('G1', stamp(3000)).conversation_id).toBe(
      rollout.conversation_id,
    );
    const visible = await row(rolloutAddress);
    expect(visible).toMatchObject({
      visibleMessageIds: [rollout.id, publicPost.id, deleted.id],
      properties: {
        places: {
          value: ['C0', 'C8'].map((key) => ({
            itemKind: 'source-place',
            itemId: places.get(key),
          })),
        },
        participants: {
          value: [{ itemKind: 'participant', itemId: authors.get('UPRIYA') }],
        },
        startedAt: { value: time },
        lastActivityAt: { value: time + 6000 },
        messageCount: { value: 3 },
      },
    });
    expect(visible.mergeExplanations).toHaveLength(1);
    for (const hidden of [
      privatePost.id,
      places.get('G1')!,
      authors.get('UPRIVATE')!,
      'Edited private text',
    ])
      expect(JSON.stringify(visible)).not.toContain(hidden);

    await access('EvPrivateGrant', true);
    await c.database.conversationFixture({
      kind: 'split',
      conversationId: rollout.conversation_id,
      messages: [privatePost.id],
      proof: rollout.id,
    });
    const privateAddress = await address(privatePost.id);
    expect(await read(saved)).toMatchObject({
      status: 200,
      body: {
        kind: 'choices',
        choices: [{ address: rolloutAddress }, { address: privateAddress }],
      },
    });
    await access('EvSecondPrivateRevoke', false);
    const direct = await read(rolloutAddress);
    expect(direct).toMatchObject({ status: 200, body: { kind: 'row' } });
    expect(await read(saved)).toEqual(direct);
    expect(await read(privateAddress)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
  },
  liveTestTimeoutMs,
);

test('the emitted writer routes judgment and serves a saved address with only admitted grouping', async () => {
  const f = await fixture(true, { unmigrated: true });
  const [first, second] = await legacyConversationSeed(
    f.filename,
    f.now(),
    true,
  );
  let calls = 0;
  const client = await f.restart({
    start: false,
    conversations: true,
    groupingFetch: scriptedGrouping(() => calls++, true),
  });
  const saved = await waitFor(
    async () => {
      const seed = query<{ seeded: number }>(
        f.filename,
        'SELECT seeded FROM conversation_maintenance',
      );
      if (!seed[0]?.seeded) return;
      const address = await client.database.conversationFixture({
        kind: 'address',
        messageId: second!,
      });
      return typeof address === 'string' && address ? address : undefined;
    },
    {
      description: 'saved address after placement',
      deadlineMs: 5_000,
      intervalMs: 25,
    },
  );
  const result = await waitFor(
    async () => {
      const response = await client.request('/v1/conversations/' + saved);
      const parsed = conversationResponse.safeParse(response.body);
      return parsed.success &&
        parsed.data.kind === 'row' &&
        parsed.data.row.visibleMessageIds.length === 2
        ? response
        : undefined;
    },
    {
      description: 'accepted grouping judgment',
      deadlineMs: 8_000,
      intervalMs: 50,
    },
  );
  expect(result).toMatchObject({
    status: 200,
    body: {
      row: { visibleMessageIds: expect.arrayContaining([first, second]) },
    },
  });
  expect(JSON.stringify(result)).not.toContain('Scripted common outcome');
  expect(calls).toBe(2);
  expect(
    query(
      f.filename,
      'SELECT attempt_kind, outcome FROM ai_usage WHERE task = ? ORDER BY rowid',
      'grouping-judge',
    ),
  ).toEqual([
    { attempt_kind: 'job', outcome: 'invalid-output' },
    { attempt_kind: 'job', outcome: 'success' },
  ]);
}, 15_000);
