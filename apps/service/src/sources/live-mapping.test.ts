import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  placeAccessEvidence,
  readSlackSource,
  registerSourceChanges,
  slackCatchUpRuns,
  slackCatchUpSteps,
  slackEventReceipts,
  slackObservations,
  sourceAccounts,
  sourceActivities,
  sourceMessages,
  sourceMessageThreads,
  sourcePlaces,
  sourceReactionOrder,
  sourceReferences,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import {
  decodeDelivery,
  mapMessage,
  slackMessage,
  slackTime,
  SlackIntake,
  SlackSession,
} from '@accomplice/source-slack';

const databases: ApplicationDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function writer() {
  const db = new ApplicationDatabase(':memory:');
  databases.push(db);
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  properties.seal();
  const sourceId = randomUUID();
  const binding = 'synthetic-pair';
  const id = (identifier: string) => ({ sourceId, identifier });
  const identity = {
    workspaceId: 'TTEAM',
    workspaceName: 'Fixture',
    workspaceDomain: 'fixture',
    slackUserId: 'UVIEWER',
    slackUserDisplayName: null,
    appId: 'AFIXTURE',
    grantedScopes: [],
  };
  const viewer = identity.slackUserId;
  const now = Date.now();
  const ts = (ms: number) => slackTime(now + ms);
  const intake = new SlackIntake(
    new SlackSession(
      db,
      () => 'test-slot',
      async () => {
        throw new Error('Confirmed intake must not dispatch Web API calls');
      },
    ),
    jobs,
    records,
    () => binding,
  );
  db.transaction((tx) => {
    writeSlackConnection(tx, sourceId, identity, now, false);
    writeSourceHealth(tx, sourceId, initialHealth(now), now);
    intake.changed(tx, readSlackSource(tx.db)!, 'connected');
    for (const [place, type] of [
      ['CMAIN', 'channel'],
      ['GPRIVATE', 'private-channel'],
    ] as const) {
      const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
      records.access(
        tx,
        { place: id(place), viewer, visible: true, sourceVersion },
        now,
      );
      records.place(
        tx,
        { ...id(place), name: 'Before', type, link: null, sourceVersion },
        now,
        viewer,
      );
    }
    tx.db.insert(slackObservations).values({ sourceId, sequence: 1 }).run();
  });
  const opened = intake.execute({ kind: 'open', sourceId, binding });
  if (opened.kind !== 'opened') throw new Error('Synthetic socket must open');
  const generation = { sourceId, binding, connection: opened.connection };
  let next = 0;
  function send(event: object, eventId = `Ev${++next}`) {
    const delivery = decodeDelivery(
      {
        type: 'events_api',
        envelope_id: 'Env' + eventId,
        payload: {
          type: 'event_callback',
          api_app_id: identity.appId,
          event_id: eventId,
          event_time: Math.floor(now / 1000),
          authorizations: [
            { team_id: identity.workspaceId, user_id: viewer, is_bot: false },
          ],
          event,
        },
      },
      identity,
    );
    if (delivery.kind !== 'event') return delivery.kind;
    return intake.execute({
      ...generation,
      kind: 'event',
      event: delivery.event,
    }).kind;
  }
  function admitSnapshot() {
    return db.transaction((tx) => {
      const sequence =
        tx.db.select().from(slackObservations).get()!.sequence + 1;
      tx.db.update(slackObservations).set({ sequence }).run();
      return sequence;
    });
  }
  function snapshot(place: string, row: object, sequence = admitSnapshot()) {
    const mapped = mapMessage(
      { sourceId, identity, sequence },
      place,
      slackMessage.parse(row),
    );
    if (mapped.kind !== 'message')
      throw new Error('Expected a message fixture');
    return db.transaction((tx) =>
      records.message(tx, mapped.message, now, viewer),
    );
  }
  const message = (stamp: string, place = 'CMAIN') =>
    db.readCommitted((d) =>
      d
        .select()
        .from(sourceMessages)
        .where(
          and(
            eq(sourceMessages.placeId, place),
            eq(sourceMessages.timestamp, stamp),
          ),
        )
        .get(),
    );
  const property = (kind: string, key: string, field: string) =>
    db.readCommitted((d) =>
      properties.readValue(d, { itemKind: kind, itemId: key }, field),
    );
  const visible = (place: string) =>
    db.readCommitted((d) => placeAccessEvidence(d, id(place), viewer)?.visible);
  return {
    db,
    id,
    message,
    property,
    send,
    snapshot,
    admitSnapshot,
    ts,
    viewer,
    visible,
  };
}

function localePair(ts: string) {
  const copy = { type: 'message', ts, user: 'UOTHER', text: 'Plain original' };
  return {
    type: 'message',
    subtype: 'message_changed',
    channel: 'CMAIN',
    hidden: true,
    message: { ...copy, locale: 'en-US' },
    previous_message: copy,
  };
}

test.each([
  ['missing', {}],
  ['author', { user: 'UNOTOTHER' }],
  ['text', { text: 'Other text' }],
  ['edit', { edited: { ts: '1796000000.000001' } }],
  ['tombstone', { subtype: 'tombstone' }],
  ['attachment', { files: [{ name: 'Synthetic.txt' }] }],
  ['reaction', { reactions: [{ name: 'eyes', count: 1, users: ['UOTHER'] }] }],
  ['parent', { thread_ts: '1795999990.123456' }],
  ['unresolved replies', { latest_reply: '1796000000.000001' }],
  ['positive replies', { reply_count: 1 }],
  ['child without thread metadata', {}],
  ['separate live reaction', {}],
  ['separate unknown thread count', {}],
  ['source reference', {}],
] as const)(
  'sparse proof rejects the committed %s independently',
  (name, fields) => {
    const f = writer();
    const ts = f.ts(-10_000);
    const callback = localePair(ts);
    const key = f.id('CMAIN/' + ts);
    if (name !== 'missing')
      f.snapshot('CMAIN', { ...callback.previous_message, ...fields });
    if (name === 'child without thread metadata') {
      f.snapshot('CMAIN', {
        ts: f.ts(-5_000),
        thread_ts: ts,
        text: 'An existing child',
      });
    } else if (name === 'separate live reaction') {
      f.db.transaction((tx) =>
        tx.db
          .insert(sourceReactionOrder)
          .values({
            ...key,
            revision: f.ts(-5_000),
            sequence: 2,
            user: 'UOTHER',
            reaction: 'eyes',
            present: true,
          })
          .run(),
      );
    } else if (name === 'separate unknown thread count') {
      f.db.transaction((tx) =>
        tx.db
          .insert(sourceMessageThreads)
          .values({
            ...key,
            revision: f.ts(-5_000),
            sequence: 2,
            activity: 0,
          })
          .run(),
      );
    } else if (name === 'source reference') {
      const messageId = f.message(ts)!.id;
      f.db.transaction((tx) =>
        tx.db
          .insert(sourceReferences)
          .values({
            messageId,
            position: 0,
            namespace: 'amp',
            identifier: 'invented',
            nativeEvent: 'event',
            resolution: 'unresolved',
          })
          .run(),
      );
    }
    const original = f.message(ts);
    expect(f.send(callback, 'EvLocaleRejected')).toBe('gap');
    expect(f.message(ts)).toEqual(original);
    expect(
      f.db.read((db) => db.select().from(slackEventReceipts).all()),
    ).toEqual([]);
  },
);

test('verified sparse receipt leaves record, log head, observation and removal-order marker unchanged', () => {
  const f = writer();
  const ts = f.ts(-10_000);
  const callback = localePair(ts);
  f.snapshot('CMAIN', { ...callback.previous_message, reply_count: 0 });
  f.db.transaction((tx) =>
    tx.db
      .insert(sourceReactionOrder)
      .values({
        ...f.id('CMAIN/' + ts),
        revision: f.ts(-5_000),
        sequence: 2,
        user: 'UOTHER',
        reaction: 'eyes',
        present: false,
      })
      .run(),
  );
  const sideEffects = () => ({
    original: f.message(ts),
    head: f.db.changeLog.head(),
    ...f.db.read((db) => ({
      thread: db.select().from(sourceMessageThreads).all(),
      order: db.select().from(sourceReactionOrder).all(),
      sequence: db.select().from(slackObservations).all(),
    })),
  });
  const before = sideEffects();
  expect(f.send(callback, 'EvLocaleOnly')).toBe('ack');
  expect(f.send(callback, 'EvLocaleOnly')).toBe('duplicate');
  expect(sideEffects()).toEqual(before);
  expect(
    f.db.read((db) => db.select().from(slackEventReceipts).all()),
  ).toMatchObject([{ eventId: 'EvLocaleOnly' }]);
});

test.each(['broadcast first', 'reply first'])(
  '%s converges on one reply and preserves parent metadata independently of text',
  (order) => {
    const f = writer();
    const root = f.ts(-10_000);
    const reply = f.ts(-9_000);
    const original = {
      type: 'message',
      channel: 'CMAIN',
      ts: root,
      text: 'Root text',
    };
    expect(f.send(original)).toBe('ack');
    const priorSnapshot = f.admitSnapshot();
    const replyBody = {
      ...original,
      ts: reply,
      thread_ts: root,
      text: 'Reply text',
    };
    const forms = [replyBody, { ...replyBody, subtype: 'thread_broadcast' }];
    if (order === 'broadcast first') forms.reverse();
    expect(f.send(forms[0]!)).toBe('ack');
    const firstId = f.message(reply)?.id;
    expect(firstId).toBeDefined();
    expect(f.send(forms[1]!)).toBe('ack');
    expect(f.message(reply)).toMatchObject({
      id: firstId,
      parentId: 'CMAIN/' + root,
    });
    expect(
      f.db.changeLog
        .readAfter(0, 1000)
        .filter(
          (row) =>
            row.kind === 'source-message.new' && row.subjectId === firstId,
        ),
    ).toHaveLength(1);

    const metadata = (count: number | undefined, at: string) => ({
      ...original,
      subtype: 'message_replied',
      event_ts: at,
      message: {
        ts: root,
        text: 'Embedded text is not the parent',
        reply_count: count,
        latest_reply: reply,
      },
    });
    expect(f.send(metadata(3, f.ts(-6_000)))).toBe('ack');
    expect(f.send(metadata(1, f.ts(-7_000)))).toBe('ack');
    expect(f.send(metadata(undefined, f.ts(-5_000)))).toBe('ack');
    expect(
      f.send({
        ...original,
        subtype: 'message_replied',
        event_ts: f.ts(-4_000),
        message: {
          ts: f.ts(-11_000),
          text: 'Do not create this missing parent',
          reply_count: 1,
        },
      }),
    ).toBe('ack');
    expect(f.message(root)?.text).toBe('Root text');
    f.snapshot(
      'CMAIN',
      { ts: root, text: 'Old snapshot', reply_count: 99 },
      priorSnapshot,
    );
    expect(f.message(root)?.text).toBe('Old snapshot');
    expect(f.message(f.ts(-11_000))).toBeUndefined();
    expect(
      f.db.read((d) =>
        d
          .select()
          .from(sourceMessageThreads)
          .where(eq(sourceMessageThreads.identifier, 'CMAIN/' + root))
          .get(),
      ),
    ).toMatchObject({ count: 3, latest: reply, revision: f.ts(-5_000) });
    expect(
      f.db.read((d) =>
        d
          .select()
          .from(slackCatchUpSteps)
          .where(
            and(
              eq(slackCatchUpSteps.kind, 'replies'),
              eq(slackCatchUpSteps.root, root),
            ),
          )
          .all(),
      ),
    ).toHaveLength(1);
  },
);

test('edits use original identity and exact revisions; explicit and delete-first tombstones scrub content', () => {
  const f = writer();
  const root = f.ts(-1000);
  const original = {
    type: 'message',
    channel: 'CMAIN',
    ts: root,
    text: 'Original body',
  };
  const early = f.admitSnapshot();
  const newer = f.ts(-500).slice(0, -3) + '002';
  const older = f.ts(-500).slice(0, -3) + '001';
  const edit = (stamp: string, text: string) => ({
    type: 'message',
    channel: 'CMAIN',
    subtype: 'message_changed',
    event_ts: stamp,
    message: { ts: root, edited: { ts: stamp }, text },
  });
  expect(
    f.send(
      edit(newer, 'Winner <https://github.com/example/repo/issues/9|Issue>'),
    ),
  ).toBe('ack');
  const id = f.message(root)!.id;
  expect(f.send(original)).toBe('ack');
  expect(f.send(edit(older, 'Stale edit'))).toBe('ack');
  f.snapshot(
    'CMAIN',
    { ts: root, edited: { ts: newer }, text: 'Earlier observation' },
    early,
  );
  expect(f.message(root)).toMatchObject({
    id,
    edited: newer,
    text: expect.stringContaining('Winner'),
  });
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(sourceReferences)
        .where(eq(sourceReferences.messageId, id))
        .all(),
    ),
  ).toHaveLength(1);
  const erase = (stamp: string) =>
    f.send({
      type: 'message',
      channel: 'CMAIN',
      subtype: 'message_deleted',
      event_ts: f.ts(-200),
      deleted_ts: stamp,
    });
  expect(erase(root)).toBe('ack');
  expect(f.message(root)).toMatchObject({
    id,
    text: null,
    links: [],
    mentions: [],
    reactions: [],
    deleted: true,
  });
  expect(f.property('source-message', id, 'text')).toMatchObject({
    state: 'pending',
    pendingReason: 'withdrawn',
  });
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(sourceReferences)
        .where(eq(sourceReferences.messageId, id))
        .all(),
    ),
  ).toEqual([]);
  const missing = f.ts(-2000);
  expect(erase(missing)).toBe('ack');
  expect(f.send({ ...original, ts: missing })).toBe('ack');
  f.snapshot('CMAIN', { ts: missing, text: 'Late snapshot' });
  expect(f.message(missing)).toMatchObject({
    deleted: true,
    text: null,
    sourceVersion: { kind: 'deleted' },
  });
});

test.each(['before target', 'after target'])(
  'reaction removal %s wins late adds, ties and a stale snapshot',
  (order) => {
    const f = writer();
    const target = f.ts(-5_000);
    const body = {
      type: 'message',
      channel: 'CMAIN',
      ts: target,
      text: 'Subject',
    };
    const reaction = (type: string, event_ts: string, user = 'UREACTOR') =>
      f.send({
        type,
        event_ts,
        user,
        reaction: 'eyes',
        item: { type: 'message', channel: 'CMAIN', ts: target },
      });
    if (order === 'after target') expect(f.send(body)).toBe('ack');
    const early = f.admitSnapshot();
    const removed = f.ts(-1000).slice(0, -3) + '002';
    const added = f.ts(-1000).slice(0, -3) + '001';
    expect(reaction('reaction_removed', removed)).toBe('ack');
    expect(reaction('reaction_added', added)).toBe('ack');
    expect(reaction('reaction_added', removed)).toBe('ack');
    if (order === 'before target') expect(f.send(body)).toBe('ack');
    f.snapshot(
      'CMAIN',
      {
        ts: target,
        text: 'Subject',
        edited: { ts: f.ts(-500) },
        reactions: [{ name: 'eyes', count: 2, users: ['UREACTOR', 'UKEEP'] }],
      },
      early,
    );
    expect(f.message(target)?.reactions).toEqual([
      { name: 'eyes', count: 1, users: ['UKEEP'] },
    ]);
    // Later partial list is not evidence of absence for a known present user.
    expect(reaction('reaction_added', f.ts(-400), 'UKEEP')).toBe('ack');
    f.snapshot('CMAIN', {
      ts: target,
      text: 'Subject',
      edited: { ts: f.ts(-500) },
      reactions: [{ name: 'eyes', count: 5, users: [] }],
    });
    expect(f.message(target)?.reactions).toEqual([
      { name: 'eyes', count: 5, users: ['UKEEP'] },
    ]);
    expect(reaction('reaction_removed', f.ts(-400), 'UKEEP')).toBe('ack');
    expect(f.message(target)?.reactions[0]?.users).toEqual([]);
    expect(
      f.send({
        ...body,
        subtype: 'message_deleted',
        event_ts: f.ts(-200),
        deleted_ts: target,
      }),
    ).toBe('ack');
    expect(reaction('reaction_added', f.ts(-100))).toBe('ack');
    expect(f.message(target)).toMatchObject({ deleted: true, reactions: [] });
    expect(
      f.db.read((d) => d.select().from(sourceReactionOrder).all()),
    ).toEqual([]);
  },
);

test('membership loss withdraws material in the receipt transaction; stale joins lose and a gain queues a separate import', () => {
  const f = writer();
  const stamp = f.ts(-5_000);
  expect(
    f.send({
      type: 'message',
      channel: 'GPRIVATE',
      ts: stamp,
      text: 'Synthetic private content',
    }),
  ).toBe('ack');
  const id = f.message(stamp, 'GPRIVATE')!.id;
  expect(f.property('source-message', id, 'text')).toMatchObject({
    value: 'Synthetic private content',
  });
  const membership = (
    type: string,
    event_ts: string,
    eventId: string,
    user = f.viewer,
  ) => f.send({ type, event_ts, user, channel: 'GPRIVATE' }, eventId);
  expect(
    membership('member_left_channel', f.ts(-1000), 'EvOther', 'UOTHER'),
  ).toBe('ack');
  expect(f.visible('GPRIVATE')).toBe(true);
  const head = f.db.changeLog.head();
  f.db.transaction((tx) => {
    tx.db
      .run(sql`CREATE TRIGGER test_fail_withdrawal BEFORE INSERT ON change_log
      WHEN NEW.kind='property.changed' AND NEW.withdrawal=1
      BEGIN SELECT RAISE(ABORT, 'synthetic withdrawal failure'); END`);
  });
  expect(() =>
    membership('member_left_channel', f.ts(-900), 'EvLeave'),
  ).toThrow();
  expect(f.visible('GPRIVATE')).toBe(true);
  expect(f.property('source-message', id, 'text')).toMatchObject({
    value: 'Synthetic private content',
  });
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(slackEventReceipts)
        .where(eq(slackEventReceipts.eventId, 'EvLeave'))
        .get(),
    ),
  ).toBeUndefined();
  expect(f.db.changeLog.head()).toBe(head);
  f.db.transaction((tx) => {
    tx.db.run(sql`DROP TRIGGER test_fail_withdrawal`);
  });
  expect(membership('member_left_channel', f.ts(-900), 'EvLeave')).toBe('ack');
  expect(f.visible('GPRIVATE')).toBe(false);
  expect(f.property('source-message', id, 'text')).toMatchObject({
    state: 'pending',
    pendingReason: 'withdrawn',
  });
  expect(f.db.changeLog.readAfter(head, 50)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        subjectId: id,
        kind: 'property.changed',
        withdrawal: true,
      }),
    ]),
  );
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(slackEventReceipts)
        .where(eq(slackEventReceipts.eventId, 'EvLeave'))
        .get(),
    ),
  ).toBeDefined();
  expect(membership('member_joined_channel', f.ts(-950), 'EvStaleJoin')).toBe(
    'ack',
  );
  expect(f.visible('GPRIVATE')).toBe(false);
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(slackCatchUpRuns)
        .where(eq(slackCatchUpRuns.kind, 'added-place'))
        .all(),
    ),
  ).toHaveLength(0);
  expect(membership('member_joined_channel', f.ts(-800), 'EvGain')).toBe('ack');
  expect(f.visible('GPRIVATE')).toBe(true);
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(slackCatchUpSteps)
        .innerJoin(
          slackCatchUpRuns,
          eq(slackCatchUpRuns.id, slackCatchUpSteps.runId),
        )
        .where(
          and(
            eq(slackCatchUpRuns.kind, 'added-place'),
            eq(slackCatchUpSteps.kind, 'history'),
          ),
        )
        .all(),
    ),
  ).toEqual([
    expect.objectContaining({
      slack_catch_up_step: expect.objectContaining({
        place: 'GPRIVATE',
        jobId: expect.any(Number),
      }),
    }),
  ]);
  expect(
    f.db
      .read((d) =>
        d
          .select({ id: sourceActivities.identifier })
          .from(sourceActivities)
          .all(),
      )
      .map((x) => x.id)
      .sort(),
  ).toEqual(['EvGain', 'EvLeave', 'EvOther', 'EvStaleJoin']);
});

test.each([
  ['CMAIN', 'channel'],
  ['GPRIVATE', 'group'],
])(
  '%s place metadata records rename, archive, unarchive and terminal deletion',
  (place, prefix) => {
    const f = writer();
    const stored = () =>
      f.db.read((d) =>
        d
          .select()
          .from(sourcePlaces)
          .where(eq(sourcePlaces.identifier, place))
          .get()!,
      );
    const emit = (action: string, offset: number, newName?: string) =>
      f.send({
        event_ts: f.ts(offset),
        type: prefix + '_' + action,
        channel: newName ? { id: place, name: newName } : place,
      });
    expect(emit('rename', -500, 'Renamed')).toBe('ack');
    expect(stored().name).toBe('Renamed');
    expect(emit('archive', -400)).toBe('ack');
    expect(stored().archived).toBe(true);
    expect(f.visible(place)).toBe(true);
    expect(emit('unarchive', -300)).toBe('ack');
    expect(stored().archived).toBe(false);
    expect(emit('rename', -475, 'Older label')).toBe('ack');
    expect(stored().name).toBe('Renamed');
    expect(emit('deleted', -200)).toBe('ack');
    expect(stored()).toMatchObject({ removed: true, name: null, link: null });
    expect(f.visible(place)).toBe(false);
    expect(f.property('source-place', stored().id, 'name')).toMatchObject({
      state: 'pending',
    });
    expect(emit('rename', -100, 'No resurrection')).toBe('ack');
    expect(stored().name).toBeNull();
    expect(
      f.db
        .read((d) =>
          d
            .select({ type: sourceActivities.type })
            .from(sourceActivities)
            .all(),
        )
        .map((x) => x.type),
    ).toEqual(['rename', 'archive', 'unarchive', 'rename', 'deleted']);
  },
);

test('account events merge provided fields and ignore stale changes', () => {
  const f = writer();
  const account = (type: string, offset: number, fields: object) =>
    f.send({
      type,
      event_ts: f.ts(offset),
      user: { id: 'UACCOUNT', ...fields },
    });
  expect(
    account('team_join', -500, {
      name: 'handle',
      team_id: 'TTEAM',
      deleted: false,
      is_bot: true,
    }),
  ).toBe('ack');
  expect(account('user_change', -400, { real_name: 'First name' })).toBe('ack');
  expect(account('team_join', -300, { real_name: 'Current name' })).toBe('ack');
  expect(account('user_change', -350, { name: 'outdated' })).toBe('ack');
  expect(f.db.read((d) => d.select().from(sourceAccounts).all())).toEqual([
    expect.objectContaining({
      identifier: 'UACCOUNT',
      kind: 'bot',
      name: 'Current name',
      handle: 'handle',
      homeWorkspace: 'TTEAM',
      deactivated: false,
    }),
  ]);
});

test.each(['tokens_revoked', 'app_uninstalled'])(
  'attributed %s commits a receipt, holds content, and rejects the next delivery',
  (type) => {
    const f = writer();
    const stamp = f.ts(-5_000);
    expect(
      f.send({
        type: 'message',
        channel: 'CMAIN',
        ts: stamp,
        text: 'Previously visible',
      }),
    ).toBe('ack');
    const id = f.message(stamp)!.id;
    expect(
      f.send({ type: 'tokens_revoked', tokens: { oauth: ['UOTHER'] } }),
    ).toBe('drop');
    expect(f.send({ type, tokens: { oauth: [f.viewer] } }, 'EvRevoke')).toBe(
      'revoked',
    );
    expect(f.db.read((d) => readSlackSource(d)?.health)).toMatchObject({
      accessCheckPending: true,
      accessIssue: { code: 'token-revoked' },
    });
    expect(f.property('source-message', id, 'text')).toMatchObject({
      state: 'pending',
    });
    expect(
      f.send({
        type: 'message',
        channel: 'CMAIN',
        ts: f.ts(-100),
        text: 'After',
      }),
    ).toBe('obsolete');
    expect(
      f.db.read((d) =>
        d
          .select()
          .from(slackEventReceipts)
          .where(eq(slackEventReceipts.eventId, 'EvRevoke'))
          .get(),
      ),
    ).toBeDefined();
  },
);
