import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  registerSourceChanges,
  initialHealth,
  writeSlackConnection,
  writeSourceHealth,
  sourceMessages,
  slackLiveState,
  sourceEvidence,
  evidenceMaterial,
  type messageInput,
  type RecordIdentity,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { eq, sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { z } from 'zod';
import {
  Conversations,
  InvalidConversationOperation,
  registerConversationTuning,
} from './index.js';
import {
  conversationAddressMembers,
  conversationReplay,
  conversationHistory,
  conversationProjectedMembers,
  conversationProjectedRows,
  conversationProjectionGeneration,
  conversationMembership,
  conversationUnits,
} from './schema/conversations.js';
import { grouped } from './units/partition.js';
import { conversationEvents } from './identity/storage.js';
import { readTuning } from './tuning.js';
import { project } from './visibility/replay.js';

const viewer = 'U1';
const version = (sequence: number) => ({ kind: 'snapshot', sequence }) as const;
const identity = (identifier: string): RecordIdentity => ({
  sourceId: 'test-source',
  identifier,
});
const now = () => 1_000_000;
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture(
  file = ':memory:',
  bind = true,
  startFormation = true,
  clock = now,
) {
  const db = new ApplicationDatabase(file);
  db.migrate();
  registerSourceChanges(db);
  cleanup.push(() => db.close());
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => `synthetic-participant:${itemId}`,
  );
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const config = new ConfigurationStore(db, namespaces);
  const conversations = startFormation
    ? new Conversations(
        db,
        jobs,
        records,
        properties,
        config,
        () => undefined,
        clock,
      )
    : undefined;
  conversations?.initialize();
  properties.seal();
  if (bind)
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        'test-source',
        {
          workspaceId: 'T1',
          workspaceName: 'Test',
          workspaceDomain: 'test',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'A1',
          grantedScopes: [],
        },
        clock(),
        false,
      );
      writeSourceHealth(tx, 'test-source', initialHealth(clock()), clock());
    });
  function access(place: string, visible: boolean, sequence: number) {
    db.transaction((tx) =>
      records.access(
        tx,
        {
          place: identity(place),
          viewer,
          visible,
          sourceVersion: version(sequence),
        },
        clock(),
      ),
    );
  }
  function channel(
    place: string,
    type: 'channel' | 'private-channel' | 'dm' | 'group-dm' = 'channel',
    visible = true,
  ) {
    access(place, visible, 1);
    db.transaction((tx) =>
      records.place(
        tx,
        {
          ...identity(place),
          type,
          link: null,
          name: place,
          sourceVersion: version(1),
        },
        clock(),
        viewer,
      ),
    );
  }
  function write(row: z.input<typeof messageInput>) {
    return db.transaction((tx) => records.message(tx, row, clock(), viewer)).id;
  }
  function conversation(messageId: string) {
    return db.read(
      (reader) =>
        reader
          .select()
          .from(conversationMembership)
          .where(eq(conversationMembership.messageId, messageId))
          .get()!.conversationId,
    );
  }
  function proof(
    messageId: string,
    materialRef = `source-message:${messageId}`,
  ) {
    return [
      [db.transaction((tx) => properties.captureMaterial(tx, materialRef))],
    ];
  }
  function address(messageId: string) {
    return conversations!.addressOf(messageId, viewer)!;
  }
  function read(address: string) {
    return conversations!.resolveAddress(address, viewer);
  }
  function count() {
    return db.read(
      (reader) =>
        reader
          .select({ n: sql<number>`count(*)` })
          .from(conversationHistory)
          .get()!.n,
    );
  }
  return {
    db,
    jobs,
    records,
    config,
    conversations: conversations!,
    channel,
    access,
    write,
    conversation,
    proof,
    address,
    read,
    count,
  };
}

function message(
  place: string,
  time: string,
  parent?: string,
): z.input<typeof messageInput> {
  return {
    ...identity(`${place}/${time}`),
    link: null,
    place: identity(place),
    timestamp: time,
    sourceTime:
      Number(time.split('.')[0]) * 1000 +
      Number(time.split('.')[1]!.padEnd(3, '0').slice(0, 3)),
    parent: parent ? identity(`${place}/${parent}`) : null,
    sourceVersion: { kind: 'original', observation: 1 },
    markup: { text: 'synthetic', mentions: [], links: [], references: [] },
  };
}

function canonical(f: ReturnType<typeof fixture>) {
  return f.db.read((db) => {
    const rows = db
      .select({
        id: sourceMessages.identifier,
        unit: conversationUnits,
        conversation: conversationMembership.conversationId,
      })
      .from(conversationMembership)
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, conversationMembership.messageId),
      )
      .innerJoin(
        conversationUnits,
        eq(conversationMembership.unitId, conversationUnits.id),
      )
      .all();
    expect(rows.length).toBe(
      db
        .select({ n: sql<number>`count(*)` })
        .from(sourceMessages)
        .get()!.n,
    );
    return {
      units: [...grouped(rows, ({ unit }) => unit.id).values()]
        .map((group) =>
          [
            group[0]!.unit.kind,
            group[0]!.unit.kind === 'thread' ? group[0]!.unit.key : '',
            ...group.map(({ id }) => id).sort(),
          ].join(':'),
        )
        .sort(),
      conversations: [
        ...grouped(rows, ({ conversation }) => conversation).values(),
      ]
        .map((group) =>
          group
            .map(({ id }) => id)
            .sort()
            .join(':'),
        )
        .sort(),
    };
  });
}

test('exact gaps, provisional classification, thread extraction, DMs and duplicate shuffled delivery converge through the writer', () => {
  const input = [
    message('C1', '1.000000'),
    message('C1', '2701.000000'),
    message('C1', '5401.000000000001'),
    message('C1', '8100.000000'),
    message('C1', '8101.000000', '2701.000000'),
    message('C1', '8140.000000', '2701.000000'),
    message('C1', '5400.000000'),
    message('D1', '1.000000'),
    message('D1', '14401.000000', '1.000000'),
    message('D1', '28801.000000000001', '1.000000'),
    message('G1', '1.000000'),
    message('G1', '14402.000000'),
  ];
  const partitions = (order: number[], late = false) => {
    const f = fixture();
    const classify = () => {
      f.channel('C1');
      f.channel('D1', 'dm');
      f.channel('G1', 'group-dm');
    };
    for (const place of ['C1', 'D1', 'G1']) f.access(place, true, 1);
    if (!late) classify();
    for (const i of order) f.write(input[i]!);
    if (late) classify();
    const previous = f.count();
    for (const i of order) f.write(input[i]!);
    expect(f.count()).toBe(previous);
    return canonical(f);
  };
  const order = input.map((_, i) => i);
  const expected = partitions(order);
  expect(expected.units).toContain(
    'thread:C1/2701.000000:C1/2701.000000:C1/8101.000000:C1/8140.000000',
  );
  expect(expected.units).toContain('segment::D1/1.000000:D1/14401.000000');
  expect(expected.units).toContain('segment::D1/28801.000000000001');
  expect(expected.units).toContain(
    'run::C1/5400.000000:C1/5401.000000000001:C1/8100.000000',
  );
  expect(partitions([...order].reverse())).toEqual(expected);
  expect(partitions([...order].reverse(), true)).toEqual(expected);
  for (const seed of [1, 2, 17, 8128, 73643]) {
    let state = seed;
    const shuffled = [...order, 0, 4, 8, 3];
    for (let i = shuffled.length - 1; i > 0; i--) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const j = state % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    expect(partitions(shuffled), `delivery seed ${seed}`).toEqual(expected);
  }
});

test('keep the earliest identity, freeze an unread-intermediate cohort, and resolve it after restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-fixture-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const f = fixture(path);
  f.channel('A');
  f.channel('B');
  const a = f.write(message('A', '1.000000'));
  const b1 = f.write(message('B', '8.000000'));
  const aIdentity = f.conversation(a);
  const address = f.address(b1);
  const b2 = f.write(message('B', '9.000000'));
  const bIdentity = f.conversation(b2);
  expect(
    f.conversations.merge(
      [bIdentity, aIdentity],
      [{ left: aIdentity, right: bIdentity, bundles: f.proof(a) }],
    ),
  ).toBe(aIdentity);
  f.conversations.split(aIdentity, [b2], f.proof(a));
  cleanup.pop()!();
  const restarted = fixture(path, false);
  restarted.db.transaction((tx) => {
    tx.db.delete(conversationProjectionGeneration).run();
    tx.db.delete(conversationProjectedMembers).run();
    tx.db.delete(conversationProjectedRows).run();
  });
  expect(restarted.read(address)).toMatchObject({
    kind: 'choices',
    choices: [{ messageCount: 2 }, { messageCount: 1 }],
  });
  expect(
    restarted.db.read((db) =>
      db
        .select()
        .from(conversationAddressMembers)
        .where(eq(conversationAddressMembers.address, address))
        .all()
        .map(({ messageId }) => messageId)
        .sort(),
    ),
  ).toEqual([b1, b2].sort());
});

test('a hidden proof cannot combine public rows; gain/revoke does not widen a captured scope', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('A', '10.000000'));
  const b = f.write(message('B', '20.000000'));
  const privateMessage = f.write(message('PRIVATE', '1.000000'));
  const ai = f.conversation(a),
    bi = f.conversation(b),
    pi = f.conversation(privateMessage);
  const addrA = f.address(a),
    addrB = f.address(b);
  f.conversations.merge(
    [ai, bi, pi],
    [
      { left: pi, right: ai, bundles: f.proof(privateMessage) },
      { left: pi, right: bi, bundles: f.proof(privateMessage) },
    ],
  );
  const combined = f.address(a);
  const scope = f.conversations.scopeOf(combined, viewer)!;
  expect(scope.messageIds).toEqual([privateMessage, a, b]);
  expect(f.read(combined)).toMatchObject({
    kind: 'row',
    row: {
      properties: { messageCount: { value: 3 }, startedAt: { value: 1000 } },
      mergeExplanations: [{}, {}],
    },
  });
  f.access('PRIVATE', false, 2);
  expect(f.address(a)).toEqual(addrA);
  expect(f.address(b)).toEqual(addrB);
  expect(f.read(combined)).toMatchObject({
    kind: 'choices',
    choices: [{ address: addrA }, { address: addrB }],
  });
  expect(f.read(addrB)).toMatchObject({
    kind: 'row',
    row: {
      visibleMessageIds: [b],
      properties: {
        messageCount: { value: 1 },
        participants: { state: 'empty' },
      },
      mergeExplanations: [],
    },
  });
  expect(f.conversations.rowsWithin(scope, viewer)).toEqual(
    expect.arrayContaining([addrA, addrB]),
  );
  f.access('B', false, 2);
  expect(f.read(combined)).toMatchObject({
    kind: 'row',
    row: { address: addrA },
  });
  f.access('A', false, 2);
  expect(f.read(combined)).toEqual({ kind: 'not_found' });
});

test('a split keeps new replies with their root and rolls back together with source writes', () => {
  const f = fixture();
  f.channel('C');
  const root = f.write(message('C', '1.000000'));
  const hiring = f.write(message('C', '2.000000'));
  const original = f.conversation(root);
  const address = f.address(root);
  expect(() =>
    f.conversations.split(original, [root, hiring], f.proof(root)),
  ).toThrow(InvalidConversationOperation);
  const [other] = f.conversations.split(original, [hiring], f.proof(root));
  const reply = f.write(message('C', '5.000000', '1.000000'));
  expect(f.conversation(reply)).toBe(original);
  expect(f.conversation(hiring)).toBe(other);
  expect(f.address(root)).toBe(address);
  const before = f.count();
  f.records.onProjectionChange((_tx, change) => {
    if (change.kind === 'message')
      throw new Error('fixture failure after placement');
  });
  expect(() => f.write(message('C', '6.000000', '1.000000'))).toThrow(
    'fixture failure',
  );
  expect(f.count()).toBe(before);
  expect(canonical(f).conversations).toHaveLength(2);
  expect(
    f.db.read((db) =>
      db.all(
        sql`SELECT kind FROM change_log WHERE kind IN (${sql.join(
          conversationEvents.map((kind) => sql`${kind}`),
          sql`,`,
        )})`,
      ),
    ).length,
  ).toBe(before);
});

test('direct citations create only a cited row back-reference and retire in the source write', () => {
  const f = fixture();
  f.channel('C');
  f.channel('H');
  const cited = f.write(message('C', '1.000000'));
  const hub = message('H', '2.000000');
  const mockedReference = {
    position: 4,
    namespace: 'slack',
    identifier: 'test.slack.com/C/1.000000',
    label: null,
    nativeEvent: null,
    resolution: 'unresolved',
  } as const;
  const digest = f.write({
    ...hub,
    markup: {
      ...hub.markup!,
      references: [
        { ...mockedReference, namespace: 'linear', identifier: 'work/APP-1' },
      ],
    },
  });
  const link = { kind: 'mentioned_in', from: digest, to: cited } as const;
  expect(() =>
    f.conversations.link({ ...link, bundles: f.proof(digest) }),
  ).toThrow(InvalidConversationOperation);
  const edit = (time: string, references: (typeof mockedReference)[]) =>
    f.write({
      ...hub,
      sourceVersion: { kind: 'edited', edited: time },
      markup: { ...hub.markup!, references },
    });
  edit('10.000001', [mockedReference]);
  f.conversations.link({ ...link, bundles: f.proof(digest) });
  edit('11.000001', [{ ...mockedReference, position: 4 }]);
  expect(f.read(f.address(cited))).toMatchObject({
    row: { links: [{ address: f.address(digest), kind: 'mentioned_in' }] },
  });
  expect(f.read(f.address(digest))).toMatchObject({ row: { links: [] } });
  edit('12.000001', []);
  expect(f.read(f.address(cited))).toMatchObject({ row: { links: [] } });
  expect(
    f.db.read((db) =>
      db
        .select()
        .from(conversationHistory)
        .where(eq(conversationHistory.reason, 'last-support-removed'))
        .all(),
    ),
  ).toHaveLength(1);
});

test('later grants do not add messages that were hidden at retirement', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(message('B', '2.000000'));
  const hidden = f.write(message('PRIVATE', '3.000000'));
  const ai = f.conversation(a),
    bi = f.conversation(b),
    hi = f.conversation(hidden);
  f.conversations.merge(
    [bi, hi],
    [{ left: bi, right: hi, bundles: f.proof(b) }],
  );
  f.access('PRIVATE', false, 2);
  const saved = f.address(b);
  f.conversations.merge(
    [ai, bi],
    [{ left: ai, right: bi, bundles: f.proof(a) }],
  );
  f.conversations.split(ai, [hidden], f.proof(a));
  f.access('PRIVATE', true, 3);
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [a, b] },
  });
  expect(
    f.db.read((db) =>
      db
        .select()
        .from(conversationAddressMembers)
        .where(eq(conversationAddressMembers.address, saved))
        .all()
        .map((m) => m.messageId),
    ),
  ).toEqual([b]);
});

test('alternative readable bundles survive revocation and related links follow their anchors', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  f.channel('PRIVATE', 'private-channel');
  f.channel('LINK');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(message('B', '2.000000'));
  const hidden = f.write(message('PRIVATE', '3.000000'));
  const other = f.write(message('LINK', '4.000000'));
  const ai = f.conversation(a),
    bi = f.conversation(b);
  const relate = f.conversations.link({
    kind: 'related',
    from: b,
    to: other,
    bundles: f.proof(b),
  });
  expect(
    f.conversations.link({
      kind: 'related',
      from: other,
      to: b,
      bundles: f.proof(b),
    }),
  ).toBe(relate);
  const from = f.address(a),
    to = f.address(other);
  f.conversations.merge(
    [ai, bi],
    [{ left: ai, right: bi, bundles: [...f.proof(hidden), ...f.proof(a)] }],
  );
  expect(f.read(from)).toMatchObject({
    row: {
      links: [{ address: to, kind: 'related' }],
      mergeExplanations: [{}, {}],
    },
  });
  expect(f.read(to)).toMatchObject({
    row: { links: [{ address: from, kind: 'related' }] },
  });
  f.access('PRIVATE', false, 2);
  expect(f.read(from)).toMatchObject({
    kind: 'row',
    row: {
      visibleMessageIds: [a, b],
      mergeExplanations: [{ support: f.proof(a)[0] }],
    },
  });
  f.access('LINK', false, 2);
  expect(f.read(from)).toMatchObject({ row: { links: [] } });
});

test('explicit tombstones retain their structure, never text or old edit activity', () => {
  const f = fixture();
  f.channel('A');
  const base = message('A', '9.000001', '1.000000');
  const id = f.write({
    ...base,
    markup: undefined,
    sourceVersion: { kind: 'deleted' },
  });
  expect(f.write(base)).toBe(id);
  const root = f.write(message('A', '1.000000'));
  expect(f.conversation(root)).toBe(f.conversation(id));
  const addr = f.address(id);
  expect(f.read(addr)).toMatchObject({
    kind: 'row',
    row: {
      visibleMessageIds: [root, id],
      messages: [{ deleted: false }, { deleted: true, text: null }],
      properties: {
        lastActivityAt: { value: 9000 },
        messageCount: { value: 2 },
      },
    },
  });
});

test('seed resumes existing records, hydrates a touched place, and reflow respects explicit cuts across prior units', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-seed-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const legacy = fixture(path, true, false);
  legacy.channel('A');
  legacy.channel('B');
  const a = legacy.write(message('A', '1.000000'));
  const b = legacy.write(message('A', '3000.000000'));
  legacy.write(message('B', '1.000000'));
  cleanup.pop()!();
  const f = fixture(path, false);
  expect(() => f.read('unknown')).toThrow(
    'Conversation projection unavailable',
  );
  const tail = f.write(message('A', '3001.000000'));
  expect(f.conversation(b)).toBe(f.conversation(tail));
  f.jobs.start();
  cleanup.push(() => {
    throw new Error('Job worker must be stopped before cleanup');
  });
  try {
    await vi.waitFor(() => expect(f.address(b)).toBeTruthy());
    const ai = f.conversation(a),
      bi = f.conversation(b);
    f.conversations.merge(
      [ai, bi],
      [{ left: ai, right: bi, bundles: f.proof(a) }],
    );
    f.conversations.split(ai, [b, tail], f.proof(a));
    f.db.transaction((tx) => {
      expect(
        f.config.putInTransaction(
          tx,
          'conversations',
          'runGapMs',
          4_000_000,
          now(),
        ).ok,
      ).toBe(true);
      f.conversations.tuningChanged(tx);
    });
    await vi.waitFor(() => expect(canonical(f).units).toHaveLength(2));
    expect(f.conversation(a)).not.toBe(f.conversation(b));
    expect(f.conversation(b)).toBe(f.conversation(tail));
    expect(f.read(f.address(a))).toMatchObject({
      row: { visibleMessageIds: [a] },
    });
  } finally {
    cleanup.pop();
    await f.jobs.stop();
  }
});

test('a versioned grouping fact in an otherwise empty private place follows access and proof retirement', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(message('B', '2.000000'));
  const saved = f.address(b);
  const writeFact = (sequence: number, withdrawn: boolean) =>
    f.db.transaction((tx) => {
      f.records.evidence(tx, {
        sourceId: identity('A').sourceId,
        subject: identity('work-item'),
        subjectKind: 'work-item',
        factKey: 'grouping-reference',
        visibility: { viewer, place: identity('PRIVATE') },
        sourceVersion: version(sequence),
        assertion: withdrawn
          ? { state: 'withdrawn' }
          : {
              state: 'asserted',
              value: { kind: 'grouping', identifier: 'test-evidence' },
            },
      });
      return tx.db
        .select({ id: sourceEvidence.id })
        .from(sourceEvidence)
        .where(eq(sourceEvidence.current, true))
        .get()!.id;
    });
  const proof = evidenceMaterial(writeFact(1, false));
  const ai = f.conversation(a),
    bi = f.conversation(b);
  f.conversations.merge(
    [ai, bi],
    [{ left: ai, right: bi, bundles: f.proof(a, proof) }],
  );
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [a, b] },
  });
  f.access('PRIVATE', false, 2);
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [b], mergeExplanations: [] },
  });
  f.access('PRIVATE', true, 3);
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [a, b] },
  });
  writeFact(2, true);
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [b], mergeExplanations: [] },
  });
  expect(f.conversation(b)).toBe(ai); // No automatic shared reconsideration.
});

test('both gap settings default in milliseconds and reject values that are not positive safe integers', () => {
  const f = fixture();
  const tuning = () => f.db.read((db) => readTuning(f.config, db));
  const defaults = { runGapMs: 2_700_000, dmSegmentGapMs: 14_400_000 };
  expect(tuning()).toEqual(defaults);
  for (const key of ['runGapMs', 'dmSegmentGapMs'] as const) {
    const put = (value: number) =>
      f.db.transaction((tx) =>
        f.config.putInTransaction(tx, 'conversations', key, value, now()),
      );
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(put(value), `${key} accepted ${value}`).toEqual({
        ok: false,
        code: 'invalid_config',
      });
    expect(tuning()).toEqual(defaults);
    expect(put(1)).toMatchObject({ ok: true });
    expect(tuning()).toEqual({ ...defaults, [key]: 1 });
    expect(put(Number.MAX_SAFE_INTEGER)).toMatchObject({ ok: true });
    expect(tuning()).toEqual({ ...defaults, [key]: Number.MAX_SAFE_INTEGER });
    expect(put(defaults[key])).toMatchObject({ ok: true });
  }
});

test('related links appear on both rows, but same is not an admitted link kind', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(message('B', '2.000000'));
  const link = { from: a, to: b, bundles: f.proof(a) };
  const before = f.count();
  // Exercise runtime validation even though the trusted type disallows this.
  expect(() =>
    f.conversations.link({ ...link, kind: 'same' as never }),
  ).toThrow(InvalidConversationOperation);
  expect(f.count()).toBe(before);
  const left = f.address(a);
  const right = f.address(b);
  f.conversations.link({ ...link, kind: 'related' });
  expect(f.read(left)).toMatchObject({
    row: { links: [{ kind: 'related', address: right }] },
  });
  expect(f.read(right)).toMatchObject({
    row: { links: [{ kind: 'related', address: left }] },
  });
});

test('an address catches up a lagging registry, then returns all, one, or no visible destinations', () => {
  const f = fixture();
  f.channel('A');
  f.channel('B');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(message('B', '2.000000'));
  const hidden = f.write(message('PRIVATE', '3.000000'));
  const ai = f.conversation(a),
    bi = f.conversation(b),
    hi = f.conversation(hidden);
  f.conversations.merge(
    [bi, hi],
    [{ left: bi, right: hi, bundles: f.proof(b) }],
  );
  const saved = f.address(b);
  const checkpoint = () =>
    f.db.read(
      (db) =>
        db
          .select({ position: conversationReplay.position })
          .from(conversationReplay)
          .where(eq(conversationReplay.viewer, viewer))
          .get()!.position,
    );
  const caughtUp = checkpoint();
  f.conversations.merge(
    [ai, bi],
    [{ left: ai, right: bi, bundles: f.proof(a) }],
  );
  f.conversations.split(ai, [hidden], f.proof(a));
  expect(checkpoint()).toBe(caughtUp);
  expect(
    f.db.read(
      (db) =>
        db
          .select({ head: sql<number>`max(sequence)` })
          .from(conversationHistory)
          .get()!.head,
    ),
  ).toBeGreaterThan(caughtUp);

  f.db.transaction((tx) =>
    tx.db.run(sql`CREATE TEMP TRIGGER fail_retirement
    BEFORE INSERT ON main.conversation_addresses BEGIN SELECT RAISE(ABORT, 'synthetic replay failure'); END`),
  );
  try {
    // Neither the formerly exact row nor not_found is safe while catch-up fails.
    expect(() => f.read(saved)).toThrow('synthetic replay failure');
    expect(checkpoint()).toBe(caughtUp);
  } finally {
    f.db.transaction((tx) => tx.db.run(sql`DROP TRIGGER temp.fail_retirement`));
  }
  expect(f.read(saved)).toMatchObject({
    kind: 'choices',
    choices: [{ messageCount: 2 }, { messageCount: 1 }],
  });
  expect(checkpoint()).toBeGreaterThan(caughtUp);
  f.access('PRIVATE', false, 2);
  expect(f.read(saved)).toEqual(f.read(f.address(a)));
  expect(f.read(saved)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [a, b] },
  });
  f.access('B', false, 2);
  expect(f.read(saved)).toEqual(f.read('unknown-address'));
  expect(f.read(saved)).toEqual({ kind: 'not_found' });
});

test('continuous Slack gate renewals do not grow history, jobs, or the change log', () => {
  let wall = now();
  let mono = 1_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => wall);
  const monotonic = vi
    .spyOn(process.hrtime, 'bigint')
    .mockImplementation(() => BigInt(mono) * 1_000_000n);
  try {
    const f = fixture(':memory:', true, true, () => wall);
    const advance = (ms: number) => {
      wall += ms;
      mono += ms;
    };
    const confirm = (held = false) =>
      f.db.transaction((tx) => {
        const gate = {
          held,
          opening: held ? null : now(),
          confirmed: held ? null : wall,
          confirmedMono: held ? null : mono,
        };
        tx.db
          .insert(slackLiveState)
          .values({
            sourceId: identity('A').sourceId,
            binding: 'synthetic-binding',
            connectionGeneration: 1,
            accessGeneration: 0,
            membershipFence: 0,
            stopped: false,
            ...gate,
          })
          .onConflictDoUpdate({ target: slackLiveState.sourceId, set: gate })
          .run();
        f.records.setSourceGate(
          tx,
          identity('A').sourceId,
          held,
          gate.confirmed,
          gate.confirmedMono,
        );
      });
    confirm(true);
    confirm();
    f.channel('A');
    f.channel('B');
    const a = f.write(message('A', '1.000000'));
    const b1 = f.write(message('B', '2.000000'));
    const ai = f.conversation(a),
      bi = f.conversation(b1);
    const saved = f.address(b1);
    expect(f.read(saved)).toMatchObject({
      kind: 'row',
      row: { visibleMessageIds: [b1] },
    });
    const before = {
      history: f.count(),
      log: f.db.changeLog.head(),
      jobs: f.db.read((db) => db.get(sql`SELECT job_trigger_seq FROM meta`)),
    };

    for (let pulse = 0; pulse < 1024; pulse++) {
      advance(5000);
      confirm();
    }
    expect(f.count()).toBe(before.history);
    expect(f.db.changeLog.head()).toBe(before.log);
    expect(
      f.db.read((db) => db.get(sql`SELECT job_trigger_seq FROM meta`)),
    ).toEqual(before.jobs);

    // Historical catch-up must use the fresh confirmation on these writes,
    // not the long-expired deadline of the original opening operation.
    const b2 = f.write(message('B', '3.000000'));
    f.conversations.merge(
      [ai, bi],
      [{ left: ai, right: bi, bundles: f.proof(a) }],
    );
    f.conversations.split(ai, [b2], f.proof(a));
    const choices = f.read(saved);
    expect(choices).toMatchObject({
      kind: 'choices',
      choices: [{ messageCount: 2 }, { messageCount: 1 }],
    });

    const beforeTimeout = f.count();
    advance(20_001);
    expect(f.read(saved)).toEqual({ kind: 'not_found' });
    expect(f.count()).toBe(beforeTimeout); // Freshness alone doesn't write history.
    confirm();
    expect(f.count()).toBe(beforeTimeout + 1); // Reopening after an actual lapse does.
    expect(f.read(saved)).toEqual(choices);
  } finally {
    monotonic.mockRestore();
    clock.mockRestore();
  }
});

test('a restarted writer advances both projections from the durable replay basis', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-basis-fixture-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const first = fixture(path);
  first.channel('A');
  const a = first.write(message('A', '1.000000'));
  const saved = first.address(a);
  const currentCheckpoint = (f: ReturnType<typeof fixture>) =>
    f.db.read((db) =>
      db
        .select()
        .from(conversationReplay)
        .where(eq(conversationReplay.viewer, viewer))
        .get(),
    );
  const before = currentCheckpoint(first)!;
  expect(before.basis?.messages.map(({ id }) => id)).toEqual([a]);
  expect(JSON.stringify(before.basis)).not.toContain('"text"');
  cleanup.pop()!();

  const second = fixture(path, false);
  const b = second.write(message('A', '2.000000'));
  expect(currentCheckpoint(second)?.position).toBe(before.position);
  second.db.transaction((tx) => {
    // Trace the scoped Drizzle driver, without pruning or corrupting history.
    const { $client } = tx.db as typeof tx.db & {
      $client: { prepare(sql: string): unknown };
    };
    const prepare = vi.spyOn($client, 'prepare');
    try {
      expect(project(tx, viewer)).toMatchObject([
        { id: saved, members: [a, b] },
      ]);
      const historyReads = prepare.mock.calls
        .map(([query]) => query)
        .filter((query) => query.includes('from "conversation_history"'));
      expect(historyReads).toEqual([
        expect.stringContaining(
          'order by "conversation_history"."sequence" desc limit ?',
        ),
        expect.stringContaining('where "conversation_history"."sequence" > ?'),
      ]);
    } finally {
      prepare.mockRestore();
    }
  });
  expect(second.read(saved)).toMatchObject({
    kind: 'row',
    row: { address: saved, visibleMessageIds: [a, b] },
  });
  const after = currentCheckpoint(second)!;
  expect(after.position).toBe(before.position + 1);
  expect(after.basis?.messages.map(({ id }) => id)).toEqual([a, b]);
});
