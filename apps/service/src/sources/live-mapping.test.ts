import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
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
  sourceEmoji,
  sourceMessageBodies,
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
  mapPlace,
  slackMessage,
  slackPlace,
  slackTime,
  translateSlackMessage,
  type SlackTranslationContext,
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
  function observePlace(
    place: string,
    attributes: object,
    sequence = admitSnapshot(),
  ) {
    return db.transaction((tx) => {
      const mapped = mapPlace(
        { sourceId, identity, sequence },
        slackPlace.parse({ id: place, is_channel: true, ...attributes }),
      );
      if (!mapped) throw new Error('Expected a place fixture');
      return records.place(tx, mapped, now, viewer);
    });
  }
  const body = (messageId: string) =>
    db.readCommitted((d) =>
      d
        .select()
        .from(sourceMessageBodies)
        .where(eq(sourceMessageBodies.messageId, messageId))
        .get(),
    );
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
    records,
    identity,
    sourceId,
    id,
    body,
    message,
    property,
    send,
    snapshot,
    observePlace,
    admitSnapshot,
    ts,
    viewer,
    visible,
  };
}

test('preserves both bodies and evidence on reaction-only observations', () => {
  const f = writer();
  const stamp = f.ts(1);
  const mapped = mapMessage(
    { sourceId: f.sourceId, identity: f.identity, sequence: f.admitSnapshot() },
    'CMAIN',
    slackMessage.parse({ ts: stamp, text: 'Hello *there*' }),
  );
  if (mapped.kind !== 'message' || !mapped.message.body)
    throw new Error('Expected a message with a body');
  const normalize = vi.fn(mapped.message.body.normalize);
  mapped.message.body.normalize = normalize;
  const initial = f.db.transaction((tx) =>
    f.records.message(tx, mapped.message, Date.now(), f.viewer),
  );
  const before = f.body(initial.id);
  expect(before?.markdown.trim()).toBe('Hello **there**');
  const imported = mapMessage(
    { sourceId: f.sourceId, identity: f.identity, sequence: f.admitSnapshot() },
    'CMAIN',
    slackMessage.parse({
      ts: stamp,
      reactions: [{ name: 'wave', count: 1, users: ['UONE'] }],
    }),
  );
  if (imported.kind !== 'message') throw new Error('Expected a message');
  expect(imported.message.body).toBeUndefined();
  f.db.transaction((tx) =>
    f.records.message(tx, imported.message, Date.now(), f.viewer),
  );
  expect(f.message(stamp)?.reactions).toEqual([
    { name: 'wave', count: 1, users: ['UONE'] },
  ]);
  expect(f.body(initial.id)).toEqual(before);
  expect(
    f.send({
      type: 'reaction_added',
      user: 'UTWO',
      reaction: 'wave',
      item: { type: 'message', channel: 'CMAIN', ts: stamp },
      event_ts: f.ts(2),
    }),
  ).toBe('ack');
  expect(f.message(stamp)).toMatchObject({
    text: 'Hello *there*',
    reactions: [{ name: 'wave', count: 2, users: ['UONE', 'UTWO'] }],
  });
  expect(f.body(initial.id)).toEqual(before);
  expect(normalize).toHaveBeenCalledTimes(1);
});

test('a newer Slack observation does not normalize unchanged legacy text and files', () => {
  const f = writer();
  const stamp = f.ts(1);
  const raw = slackMessage.parse({
    ts: stamp,
    text: 'See the draft',
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: 'See the *draft*' } },
    ],
    files: [{ id: 'FDRAFT', name: 'draft.txt', title: 'Draft' }],
  });
  const map = (sequence: number) => {
    const mapped = mapMessage(
      { sourceId: f.sourceId, identity: f.identity, sequence },
      'CMAIN',
      raw,
    );
    if (mapped.kind !== 'message' || !mapped.message.body)
      throw new Error('Expected a message with a body');
    return { ...mapped.message, body: mapped.message.body };
  };
  const { body, ...legacy } = map(f.admitSnapshot());
  expect(body.original).toMatchObject({
    blocks: [{ type: 'section' }],
    files: [{ id: 'FDRAFT' }],
  });
  const initial = f.db.transaction((tx) =>
    f.records.message(tx, legacy, Date.now(), f.viewer),
  );
  expect(f.body(initial.id)).toBeUndefined();

  const sequence = f.admitSnapshot();
  const observed = map(sequence);
  const normalize = vi.fn(observed.body.normalize);
  f.db.transaction((tx) =>
    f.records.message(
      tx,
      { ...observed, body: { ...observed.body, normalize } },
      Date.now(),
      f.viewer,
    ),
  );
  expect(f.message(stamp)).toMatchObject({
    observation: sequence,
    text: 'See the draft',
    attachmentNames: ['draft.txt'],
  });
  expect(normalize).not.toHaveBeenCalled();
  expect(f.body(initial.id)).toBeUndefined();
});

const emojiBlocks = (...elements: object[]) => [
  {
    type: 'rich_text',
    elements: [{ type: 'rich_text_section', elements }],
  },
];
const emojiRows = (f: ReturnType<typeof writer>) =>
  f.db.readCommitted((d) => d.select().from(sourceEmoji).all());

test('gives shared-channel and home-workspace :shipit: different records', () => {
  const f = writer();
  expect(
    f.observePlace('CMAIN', { is_ext_shared: false }).externallyShared,
  ).toBe(false);
  const post = (place: string, index: number, name = 'shipit') =>
    f.snapshot(place, {
      ts: f.ts(index),
      text: ':' + name + ':',
      blocks: emojiBlocks({ type: 'emoji', name }),
    });

  const home = post('CMAIN', 1);
  const homePair = f.body(home.id);
  const [workspace] = emojiRows(f);
  expect(workspace).toMatchObject({
    workspaceId: 'TTEAM',
    shortcode: 'shipit',
    sourceId: null,
    placeIdentifier: null,
  });
  expect(homePair).toMatchObject({
    markdown: '![:shipit:](accomplice://emoji/' + workspace!.id + ')',
    evidence: {
      context: {
        sourceId: f.sourceId,
        workspaceId: 'TTEAM',
        placeId: 'CMAIN',
        messagePermalink: home.link,
        place: { is_ext_shared: false },
      },
    },
  });
  expect(f.body(post('CMAIN', 2).id)?.markdown).toBe(homePair?.markdown);
  post('CMAIN', 3, 'ShipIt');

  const observed = f.admitSnapshot();
  expect(
    f.observePlace('CMAIN', { is_ext_shared: true }, observed).externallyShared,
  ).toBe(true);
  expect(
    f.observePlace('CMAIN', { is_ext_shared: false }, observed - 1)
      .externallyShared,
  ).toBe(true);
  expect(
    f.observePlace('CMAIN', { is_ext_shared: 'invalid' }).externallyShared,
  ).toBe(true);
  const shared = post('CMAIN', 4);
  const unknown = post('GPRIVATE', 5);
  const rows = emojiRows(f);
  expect(rows).toHaveLength(4);
  for (const [message, placeId, is_ext_shared] of [
    [shared, 'CMAIN', true],
    [unknown, 'GPRIVATE', null],
  ] as const) {
    const row = rows.find((row) => row.placeIdentifier === placeId);
    expect(row).toMatchObject({
      sourceId: f.sourceId,
      shortcode: 'shipit',
      workspaceId: null,
    });
    expect(f.body(message.id)).toMatchObject({
      markdown: '![:shipit:](accomplice://emoji/' + row!.id + ')',
      evidence: { context: { placeId, place: { is_ext_shared } } },
    });
  }
  expect(f.body(home.id)).toEqual(homePair);
});

test('retains skin tone in an accepted newer Slack edit', () => {
  const f = writer();
  const ts = f.ts(1);
  const original = { ts, text: ':wave:' };
  expect(f.send({ type: 'message', channel: 'CMAIN', ...original })).toBe(
    'ack',
  );
  const message = f.message(ts)!;
  const edited = {
    ...original,
    edited: { ts: f.ts(2) },
    blocks: emojiBlocks({ type: 'emoji', name: 'wave', skin_tone: 3 }),
  };
  expect(
    f.send({
      type: 'message',
      subtype: 'message_changed',
      channel: 'CMAIN',
      event_ts: edited.edited.ts,
      message: edited,
      previous_message: original,
    }),
  ).toBe('ack');
  const pair = f.body(message.id);
  expect(pair).toMatchObject({
    markdown: ':wave::skin-tone-3:',
    evidence: {
      revision: { kind: 'edited', edited: edited.edited.ts },
      original: { text: original.text, blocks: edited.blocks },
    },
  });
  expect(emojiRows(f)).toEqual([]);
  f.snapshot('CMAIN', edited);
  expect(f.body(message.id)).toEqual(pair);
});

test('replays a stored Slack original to the same emoji ID without Slack', () => {
  const f = writer();
  const stamp = f.ts(1);
  const message = f.snapshot('CMAIN', { ts: stamp, text: ':shipit:' });
  const oldContext = {
    sourceId: f.sourceId,
    workspaceId: f.identity.workspaceId,
    messagePermalink: message.link,
    place: { is_ext_shared: true },
  };
  const oldTuple = {
    messageId: message.id,
    markdown: ':shipit:',
    evidence: {
      revision: message.sourceVersion,
      original: {
        text: ':shipit:',
        blocks: emojiBlocks({ type: 'emoji', name: 'shipit' }),
      },
      context: oldContext,
      translation: { representation: 'blocks', occurrences: [] },
    },
  };
  f.db.transaction((tx) =>
    tx.db
      .update(sourceMessageBodies)
      .set(oldTuple)
      .where(eq(sourceMessageBodies.messageId, message.id))
      .run(),
  );
  const replay = () =>
    f.db.transaction((tx) => {
      const { original, context } = tx.db
        .select({ evidence: sourceMessageBodies.evidence })
        .from(sourceMessageBodies)
        .where(eq(sourceMessageBodies.messageId, message.id))
        .get()!.evidence;
      const owner = tx.db
        .select({
          sourceId: sourceMessages.sourceId,
          placeId: sourceMessages.placeId,
        })
        .from(sourceMessages)
        .where(eq(sourceMessages.id, message.id))
        .get()!;
      const recorded = context as Omit<
        SlackTranslationContext,
        'resolveIdentity' | 'resolveEmoji' | 'placeId'
      > & {
        placeId?: string;
      };
      const placeId = recorded.placeId ?? owner.placeId;
      return translateSlackMessage(
        { ...original, ts: stamp } as ReturnType<typeof slackMessage.parse>,
        {
          ...recorded,
          placeId,
          resolveIdentity: () => {
            throw new Error('Unexpected identity lookup');
          },
          resolveEmoji: (request) =>
            f.records.anchorSourceEmoji(
              tx,
              {
                sourceId: owner.sourceId,
                identifier: placeId,
              },
              request,
            ),
        },
      );
    });
  const first = replay();
  f.observePlace('CMAIN', { is_ext_shared: false });
  expect(replay()).toEqual(first);
  const [record] = emojiRows(f);
  expect(emojiRows(f)).toEqual([
    {
      id: record!.id,
      sourceId: f.sourceId,
      placeIdentifier: 'CMAIN',
      shortcode: 'shipit',
      workspaceId: null,
    },
  ]);
  expect(first.body).toBe('![:shipit:](accomplice://emoji/' + record!.id + ')');
  expect(f.body(message.id)).toEqual(oldTuple);
});

test('keeps text-only Slack messages literal even when the shortcode is anchored', () => {
  const f = writer();
  f.observePlace('CMAIN', { is_ext_shared: false });
  f.snapshot('CMAIN', {
    ts: f.ts(1),
    blocks: emojiBlocks({ type: 'emoji', name: 'invented' }),
  });
  const before = emojiRows(f);
  expect(before).toHaveLength(1);
  const message = f.snapshot('CMAIN', {
    ts: f.ts(2),
    text: ':invented: :wave: 👋',
  });
  expect(f.body(message.id)?.markdown.trim()).toBe(':invented: :wave: 👋');
  expect(emojiRows(f)).toEqual(before);
});

test('repeated parsed bodies with invalid leaves keep the accepted body revision', () => {
  const f = writer();
  const stamp = f.ts(1);
  const raw = {
    ts: stamp,
    text: 'Original',
    blocks: [{ type: 'header', text: { type: 'plain_text', text: false } }],
  };
  const first = f.snapshot('CMAIN', raw);
  const before = f.body(first.id);
  f.snapshot('CMAIN', raw);
  expect(f.message(stamp)?.observation).toBeGreaterThan(first.observation!);
  expect(f.body(first.id)).toEqual(before);
});

test('reconciliation adds no per-item reads or repeat translations', () => {
  function run(count: number, enableBody: boolean) {
    const f = writer();
    const mentionIds = new Set<string>();
    const baseline = Array.from({ length: count }, (_, i) => {
      const ts = f.ts(i + 1);
      const nativeId = 'URICH' + i;
      mentionIds.add(nativeId);
      const initial = { ts, text: 'Original' };
      if (i % 4 === 0) return initial; // nothing admitted
      if (i % 4 === 1)
        return { ...initial, edited: { ts: f.ts(count + i + 1) } }; // stale original
      return i % 4 === 2 ? initial : { ts }; // newer edit or omission fill
    });
    for (const row of baseline) f.snapshot('CMAIN', row);
    f.db.transaction((tx) => {
      for (const id of mentionIds)
        f.records.account(tx, { ...f.id(id), identityOnly: true }, Date.now());
    });
    const incoming = baseline.map((row, i) =>
      slackMessage.parse(
        i % 4 >= 2
          ? {
              ...row,
              text: 'Accepted content',
              ...(i % 4 === 2 ? { edited: { ts: f.ts(count + i + 1) } } : {}),
              blocks: [
                {
                  type: 'rich_text',
                  elements: [
                    {
                      type: 'rich_text_section',
                      elements: [{ type: 'user', user_id: 'URICH' + i }],
                    },
                  ],
                },
              ],
            }
          : { ts: row.ts, text: 'Not accepted' },
      ),
    );
    let calls = 0;
    const page = () => {
      const sequence = f.admitSnapshot();
      return f.db.transaction((tx) => {
        const reads = vi.spyOn(tx.db, 'select');
        let prepared = false;
        for (const raw of incoming) {
          const mapped = mapMessage(
            { sourceId: f.sourceId, identity: f.identity, sequence },
            'CMAIN',
            raw,
            {
              prepareIdentities() {
                if (prepared) return;
                prepared = true;
                f.records.preloadSourceIdentities(
                  tx,
                  f.sourceId,
                  'account',
                  mentionIds,
                );
              },
            },
          );
          if (mapped.kind !== 'message' || !mapped.message.body)
            throw new Error('Expected a body observation');
          const { body, ...legacy } = mapped.message;
          if (enableBody) {
            const translate = body.normalize;
            body.normalize = (...args) => {
              calls++;
              return translate(...args);
            };
          }
          f.records.reconcileMessage(
            tx,
            enableBody ? mapped.message : legacy,
            Date.now(),
            f.viewer,
          );
        }
        const total = reads.mock.calls.length;
        reads.mockRestore();
        return total;
      });
    };
    const first = page();
    const repeat = page();
    expect(calls).toBe(enableBody ? count / 2 : 0);
    return { first, repeat };
  }
  for (const count of [8, 60]) {
    const legacy = run(count, false);
    const normalized = run(count, true);
    // One page-level identity read and one containing-place read. Neither
    // increases with the number of accepted, unchanged or stale rows.
    expect(normalized.first - legacy.first).toBe(2);
    expect(normalized.repeat).toBe(legacy.repeat);
  }
});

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

test('late live and reconciliation deliveries cannot revive either body after deletion', () => {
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
  const reconcile = (ts: string, text: string, edited?: string) => {
    const mapped = mapMessage(
      {
        sourceId: f.sourceId,
        identity: f.identity,
        sequence: f.admitSnapshot(),
      },
      'CMAIN',
      slackMessage.parse({
        ts,
        text,
        ...(edited ? { edited: { ts: edited } } : {}),
      }),
    );
    if (mapped.kind !== 'message' || !mapped.message.body)
      throw new Error('Expected a body');
    const normalize = vi.fn(mapped.message.body.normalize);
    mapped.message.body.normalize = normalize;
    f.db.transaction((tx) =>
      f.records.reconcileMessage(tx, mapped.message, Date.now(), f.viewer),
    );
    return normalize;
  };
  expect(f.send(original, 'EvOriginal')).toBe('ack');
  const id = f.message(root)!.id;
  expect(f.body(id)).toMatchObject({
    markdown: original.text,
    evidence: { original: { text: original.text } },
  });
  expect(
    f.send(
      edit(newer, 'Winner <https://github.com/example/repo/issues/9|Issue>'),
    ),
  ).toBe('ack');
  expect(f.message(root)?.id).toBe(id);
  const livePair = f.body(id);
  expect(livePair).toMatchObject({
    markdown: expect.stringContaining('Winner'),
    evidence: {
      revision: { kind: 'edited', edited: newer },
      original: { text: expect.stringContaining('Winner') },
    },
  });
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
    reconcile(root, 'Equal edit cannot win', newer),
  ).not.toHaveBeenCalled();
  expect(
    reconcile(root, 'Older edit cannot win', older),
  ).not.toHaveBeenCalled();
  expect(f.body(id)).toEqual(livePair);
  expect(
    f.db.read((d) =>
      d
        .select()
        .from(sourceReferences)
        .where(eq(sourceReferences.messageId, id))
        .all(),
    ),
  ).toHaveLength(1);
  const revision = f.ts(-300);
  expect(reconcile(root, 'API edit', revision)).toHaveBeenCalledTimes(1);
  const reconciled = f.body(id);
  expect(reconciled).toMatchObject({
    markdown: 'API edit',
    evidence: {
      revision: { kind: 'edited', edited: revision },
      original: { text: 'API edit' },
    },
  });
  expect(f.send(edit(newer, 'Stale distinct event'), 'EvOlder')).toBe('ack');
  expect(f.send(edit(newer, 'Stale distinct event'), 'EvOlder')).toBe(
    'duplicate',
  );
  expect(f.message(root)?.text).toBe('API edit');
  expect(f.body(id)).toEqual(reconciled);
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
    originalMissing: false,
  });
  expect(f.body(id)).toBeUndefined();
  expect(f.send(original, 'EvLateOriginal')).toBe('ack');
  expect(f.send(edit(f.ts(-100), 'Late live edit'), 'EvLateEdit')).toBe('ack');
  expect(reconcile(root, 'Late API original')).not.toHaveBeenCalled();
  expect(reconcile(root, 'Late API edit', f.ts(-100))).not.toHaveBeenCalled();
  expect(f.message(root)).toMatchObject({ id, text: null, deleted: true });
  expect(f.body(id)).toBeUndefined();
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
  expect(reconcile(missing, 'Late API edit', newer)).not.toHaveBeenCalled();
  expect(f.body(f.message(missing)!.id)).toBeUndefined();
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
  const original = f.message(stamp, 'GPRIVATE');
  const pair = f.body(id);
  expect(pair).toMatchObject({ markdown: 'Synthetic private content' });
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
  expect(f.message(stamp, 'GPRIVATE')).toEqual(original);
  expect(f.body(id)).toEqual(pair);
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
