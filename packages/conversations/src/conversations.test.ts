import {
  blocked,
  Jobs,
  type JobEvent,
  type WorkerClock,
} from '@accomplice/jobs';
import { Properties, readMaterialEvidence } from '@accomplice/properties';
import {
  CommonRecords,
  registerSourceChanges,
  initialHealth,
  writeSlackConnection,
  writeSourceHealth,
  sourceMessages,
  sourcePlaceAccess,
  sourceAccounts,
  slackLiveState,
  slackHistoryRuns,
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
  currentConversationBinding,
  currentConversationMessage,
  currentConversationViewLookups,
  InvalidConversationOperation,
  registerConversationTuning,
  type GroupingJudge,
  type GroupingVectors,
} from './index.js';
import {
  conversationAddressMembers,
  conversationReplay,
  conversationHistory,
  conversationProjectedMembers,
  conversationProjectedRows,
  conversationProjectionGeneration,
  conversationRefreshCuts,
  conversationLiveReplies,
  conversationModelBacklog,
  conversationStructuralCheckpoint,
  conversationMembership,
  conversationUnits,
} from './schema/conversations.js';
import { grouped } from './units/partition.js';
import { conversationEvents } from './identity/storage.js';
import { applyModelCut, withdrawModelCut } from './identity/grouping.js';
import { readTuning } from './tuning.js';
import {
  groupingWork,
  groupingJudgments,
  groupingParts,
} from './schema/grouping.js';
import {
  prepareReplay,
  project,
  projectionLedgerHead,
} from './visibility/replay.js';
import {
  conversationServingMembers,
  conversationServingRows,
  conversationServingRetiredMembers,
  conversationViewerHead,
} from './schema/replay.js';
import {
  createReplayStageReader,
  stageReplayRecords,
  type ReplayStageRequest,
} from './visibility/staged-plan.js';
import type { Delta } from './visibility/facts.js';
import {
  activeReplayBuild,
  beginReplayBuild,
  commitReplayPage,
  promoteReplayBuild,
  viewerHead,
} from './visibility/replay-store.js';
import type { AuthorLookup } from './visibility/properties.js';
import type { GeneratedOptions } from './generated/jobs.js';
import { shortTask, summaryTask } from './generated/definitions.js';
import { generatedTuning } from './tuning.js';
import { workKey } from './candidates/signals.js';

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
  judge?: GroupingJudge,
  vectors?: GroupingVectors,
  authors: AuthorLookup = () => undefined,
  generated?: GeneratedOptions,
  jobClock?: WorkerClock,
  staged?: {
    log?: (event: JobEvent) => void;
    beforePage?: (request: ReplayStageRequest) => void | Promise<void>;
  },
) {
  const db = new ApplicationDatabase(file);
  db.migrate();
  registerSourceChanges(db);
  cleanup.push(() => db.close());
  const writerOptions = staged && {
    ...(staged.log && { log: staged.log }),
    measureWriterTurns: (type: string) => type.startsWith('conversations.'),
  };
  const jobs = new Jobs(
    db,
    jobClock
      ? { ...writerOptions, clock: jobClock, tuning: { sharedSlots: 1 } }
      : generated
        ? {
            ...writerOptions,
            clock: {
              now: () => Date.now(),
              timer(ms, fn) {
                const handle = setTimeout(fn, ms);
                return () => clearTimeout(handle);
              },
            },
          }
        : writerOptions,
  );
  const stage = createReplayStageReader();
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => `source-account:${itemId}`,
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
        authors,
        clock,
        judge && { judge, ...(vectors && { vectors }) },
        generated,
        staged &&
          (async (request) => {
            if (staged.beforePage) await staged.beforePage(request);
            return db.read((read) => stage(read, request));
          }),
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
    properties,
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

test('view lookups distinguish row visibility from readable fallback text', () => {
  const f = fixture();
  f.channel('A');
  const id = f.write(message('A', '1.000000'));
  const address = f.address(id);
  f.db.transaction(({ db }) => {
    const lookups = currentConversationViewLookups(
      db,
      currentConversationBinding(db)!,
    );
    expect(lookups.visible(address)).toBe(true);
    expect(lookups.firstText(address)).toBe('synthetic');

    // A missing original can still prove visibility, but must not supply a
    // title. Mutate the proof inputs without refreshing the projection.
    const markMissing = (originalMissing: boolean) =>
      db
        .update(sourceMessages)
        .set({ originalMissing })
        .where(eq(sourceMessages.id, id))
        .run();
    markMissing(true);
    expect(lookups.visible(address)).toBe(true);
    expect(lookups.firstText(address)).toBeUndefined();
    markMissing(false);

    db.update(sourcePlaceAccess).set({ visible: false }).run();
    expect(lookups.visible(address)).toBe(false);
    expect(lookups.firstText(address)).toBeUndefined();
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

    // The address cohort tracks permission and structure, not the
    // deadline of the original opening operation.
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
    expect(f.read(saved)).toEqual(choices);
    expect(f.count()).toBe(beforeTimeout);
    confirm();
    expect(f.count()).toBe(beforeTimeout);
    expect(f.read(saved)).toEqual(choices);
  } finally {
    monotonic.mockRestore();
    clock.mockRestore();
  }
});

test.runIf(process.env.ACCOMPLICE_TEST_REPLAY_WRITER === '1')(
  'a 1,500-conversation normalized operation keeps each attributed replay writer hold within 50 ms',
  async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10_000);
    const dir = mkdtempSync(join(tmpdir(), 'conversation-writer-hold-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const events: {
      type?: string;
      turn: NonNullable<JobEvent['writerTurn']>;
      build?: { phase: string; sequence: number | null; after: string };
    }[] = [];
    const clock: WorkerClock = {
      now: Date.now,
      timer(ms, fn) {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    };
    const f = fixture(
      join(dir, 'db'),
      true,
      true,
      Date.now,
      undefined,
      undefined,
      undefined,
      undefined,
      clock,
      {
        log: ({ type, writerTurn }) => {
          if (!writerTurn) return;
          const active = f.db.read((db) => activeReplayBuild(db, viewer));
          events.push({
            ...(type && { type }),
            turn: writerTurn,
            ...(active && {
              build: {
                phase: active.phase,
                sequence: active.operation,
                after: active.after,
              },
            }),
          });
        },
      },
    );
    const addresses = 1_500;
    const messages = 10_000;
    const places = Array.from({ length: 12 }, (_, index) => 'FIXTURE-' + index);
    const key = (placeId: string) => JSON.stringify(['test-source', placeId]);
    try {
      for (const place of places) f.channel(place);
      const facts: NonNullable<Delta['facts']> = [];
      for (let index = 0; index < addresses; index++) {
        const root = String((index + 1) * 100_000) + '.000000';
        for (let member = 0; member < 6 + Number(index < 1000); member++) {
          const timestamp =
            member === 0
              ? root
              : String((index + 1) * 100_000 + member) + '.000000';
          facts.push({
            id: 'fake-' + index + '-' + member,
            sourceId: 'test-source',
            placeId: places[index % places.length]!,
            identifier: timestamp,
            timestamp,
            parentId: member ? root : null,
            part: null,
            deletion: 'none',
            version: 1,
          });
        }
      }
      expect(facts).toHaveLength(messages);
      f.db.transaction((tx) => {
        let sequence = projectionLedgerHead(tx.db);
        const append = (delta: Delta) => {
          sequence++;
          tx.db
            .insert(conversationHistory)
            .values({
              sequence,
              id: 'replay-workload-' + sequence,
              time: sequence,
              logPosition: 1_000_000 + sequence,
              kind: 'placement',
              reason: 'synthetic-benchmark',
              affected: [],
              support: [],
              delta,
            })
            .run();
        };
        for (const place of places)
          append({
            tuning: {
              key: key(place),
              value: { kind: 'channel', runGapMs: 300, dmSegmentGapMs: 300 },
            },
          });
        append({ facts, imported: true });
      });
      f.jobs.start();
      await vi.advanceTimersByTimeAsync(60_000);
      const state = f.db.read((db) => ({
        head: viewerHead(db, viewer),
        build: activeReplayBuild(db, viewer),
        rows: db
          .select({ n: sql<number>`count(*)` })
          .from(conversationServingRows)
          .get()!.n,
        members: db
          .select({ n: sql<number>`count(*)` })
          .from(conversationServingMembers)
          .get()!.n,
        ledger: projectionLedgerHead(db),
      }));
      expect(state).toMatchObject({
        rows: addresses,
        members: messages,
        build: undefined,
        head: { position: state.ledger, actionPosition: state.ledger },
      });
      expect(events.some(({ build }) => build?.phase === 'stage')).toBe(true);
      expect(events.some(({ build }) => build?.phase === 'ready')).toBe(true);
      const slow = events.filter(({ turn }) => turn.holdMs > 50);
      expect(slow, JSON.stringify({ addresses, messages, slow })).toEqual([]);
      const longest = events.reduce((max, event) =>
        event.turn.holdMs > max.turn.holdMs ? event : max,
      );
      console.info(
        'replay writer sample',
        JSON.stringify({
          addresses,
          messages,
          turns: events.length,
          longest,
        }),
      );
      for (const { turn } of events) {
        expect(turn.cpuMs).toBeGreaterThanOrEqual(0);
        expect(turn.waitMs).toBeGreaterThanOrEqual(0);
      }
    } finally {
      const stopped = f.jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stopped;
      vi.useRealTimers();
    }
  },
  30_000,
);

test('ordinary history inserts only fence the impacted neighborhood of the same place', () => {
  const f = fixture();
  f.channel('SAME');
  const recent = f.write(message('SAME', '20000.000000'));
  const older = f.write(message('SAME', '1.000000'));
  const affected = f.address(recent);
  const unchanged = f.address(older);
  writeHistory(f, message('SAME', '20001.000000'));
  const ready = (...addresses: string[]) =>
    f.db.transaction((tx) => {
      forbidReplay(tx);
      return f.conversations.prepareActionScope(tx, viewer, { addresses });
    });
  expect(ready(unchanged)).toBe(true);
  expect(ready(affected)).toBe(false);
  expect(ready(affected, unchanged)).toBe(false);
});

test('lagging action scope certifies disconnected rows across a merge and its proof withdrawal', () => {
  const f = fixture();
  for (const place of ['LEFT', 'RIGHT', 'PROOF', 'OUTSIDE']) f.channel(place);
  const left = f.write(message('LEFT', '1.000000'));
  const right = f.write(message('RIGHT', '2.000000'));
  const proof = f.write(message('PROOF', '3.000000'));
  const outside = f.write(message('OUTSIDE', '4.000000'));
  const leftAddress = f.address(left);
  const rightAddress = f.address(right);
  const unaffected = f.address(outside);
  const check = (...addresses: string[]) =>
    f.db.transaction((tx) => {
      forbidReplay(tx);
      return f.conversations.prepareActionScope(tx, viewer, { addresses });
    });
  const li = f.conversation(left);
  const ri = f.conversation(right);
  f.conversations.merge(
    [li, ri],
    [
      {
        left: li,
        right: ri,
        bundles: f.proof(proof),
      },
    ],
  );
  expect(check(unaffected)).toBe(true);
  expect(check(leftAddress)).toBe(false);
  expect(check(rightAddress, unaffected)).toBe(false);
  const merged = f.address(left);
  expect(f.address(right)).toBe(merged);

  // The witness has no member in either input. Its permission change must
  // still fence the merged address, but not the disconnected row.
  f.access('PROOF', false, 2);
  expect(check(merged)).toBe(false);
  expect(check(unaffected)).toBe(true);
});

test('lagging action scope checks a model cut and its external proof without fencing other places', () => {
  const f = fixture();
  for (const place of ['CUT', 'WITNESS', 'OUTSIDE']) f.channel(place);
  const first = f.write(message('CUT', '1.000000'));
  const second = f.write(message('CUT', '2.000000'));
  const witness = f.write(message('WITNESS', '3.000000'));
  const outside = f.write(message('OUTSIDE', '4.000000'));
  const before = f.address(first);
  const unrelated = f.address(outside);
  const proof = f.proof(witness)[0]!;
  const current = (...addresses: string[]) =>
    f.db.transaction((tx) => {
      forbidReplay(tx);
      return f.conversations.prepareActionScope(tx, viewer, { addresses });
    });
  const cut = f.db.transaction((tx) =>
    applyModelCut(
      tx,
      f.properties,
      viewer,
      f.conversation(first),
      [[first], [second]],
      proof,
      now(),
      'test-cut',
      [first, second],
    ),
  );
  expect(current(before)).toBe(false);
  expect(current(unrelated)).toBe(true);
  const left = f.address(first);
  const right = f.address(second);
  expect(left).not.toBe(right);
  expect(current(left, right)).toBe(true);
  f.access('WITNESS', false, 2);
  expect(current(left)).toBe(false);
  expect(current(right, unrelated)).toBe(false);
  expect(current(unrelated)).toBe(true);
  f.db.transaction((tx) => withdrawModelCut(tx, cut, now()));
  expect(current(left)).toBe(false);
  expect(current(unrelated)).toBe(true);
});

test('a warm registered generation serves exact unchanged scope while an invalidated draft is replaced', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const dir = mkdtempSync(join(tmpdir(), 'conversation-warm-rebuild-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'db');
  const old = fixture(
    file,
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      now: Date.now,
      timer(ms, fn) {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    },
  );
  old.channel('OPEN');
  old.channel('UNRELATED');
  old.channel('REVOKED', 'private-channel');
  const publicMessage = old.write(message('OPEN', '1.000000'));
  const hiddenMessage = old.write(message('REVOKED', '2.000000'));
  const retained = old.address(publicMessage);
  const toWithdraw = old.address(hiddenMessage);
  old.db.transaction((tx) => tx.db.delete(conversationViewerHead).run());
  cleanup.pop()!();
  const phases: string[] = [];
  let entered: number | undefined;
  let resume!: () => void;
  const barrier = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const f = fixture(
    file,
    false,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    {
      ...model(vi.fn()),
      modelConfigured: () => false,
    },
    undefined,
    {
      beforePage({ build }) {
        phases.push(build.phase);
        if (entered === undefined) {
          entered = build.id;
          return barrier;
        }
      },
    },
  );
  const visibility = (address: string) =>
    f.db.read((db) =>
      currentConversationViewLookups(
        db,
        currentConversationBinding(db)!,
      ).visible(address),
    );
  const areVisible = (...addresses: string[]) =>
    f.db.read((db) =>
      currentConversationViewLookups(
        db,
        currentConversationBinding(db)!,
      ).allVisible(addresses),
    );
  try {
    f.jobs.start();
    await vi.advanceTimersByTimeAsync(600);
    expect(entered).toBeDefined();
    expect(f.db.read((db) => viewerHead(db, viewer))).toMatchObject({
      serving: 0,
      retainsLegacy: true,
      activeBuild: entered,
    });
    expect(visibility(retained)).toBe(true);
    expect(visibility(toWithdraw)).toBe(true);
    expect(areVisible(retained, toWithdraw, retained)).toBe(true);
    expect(
      f.db.transaction((tx) => {
        forbidReplay(tx);
        return f.conversations.currentScope(tx, retained, viewer);
      }),
    ).toMatchObject({
      kind: 'row',
      scope: { address: retained, messageIds: [publicMessage] },
    });
    f.access('REVOKED', false, 2);
    expect(visibility(toWithdraw)).toBe(false);
    expect(areVisible(retained, toWithdraw)).toBe(false);
    expect(areVisible(retained)).toBe(true);
    expect(visibility(retained)).toBe(true);
    expect(
      f.db.transaction((tx) => {
        forbidReplay(tx);
        return f.conversations.currentScope(tx, retained, viewer);
      }),
    ).toMatchObject({
      kind: 'row',
      scope: { address: retained, messageIds: [publicMessage] },
    });
    resume();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.db.read((db) => viewerHead(db, viewer))).toMatchObject({
      serving: expect.any(Number),
      activeBuild: null,
    });
    expect(f.db.read((db) => viewerHead(db, viewer)!.serving)).toBeGreaterThan(
      entered!,
    );
    expect(visibility(retained)).toBe(true);
    expect(visibility(toWithdraw)).toBe(false);
    expect(f.address(publicMessage)).toBe(retained);

    // A normal live append has not opened a cut yet. A targeted warm action
    // supplies its own cut rather than returning catch-up during debounce.
    f.write(message('OPEN', '1.500000'));
    const liveRequired = f.db.read(projectionLedgerHead);
    const liveWait = f.db.transaction((tx) => {
      forbidReplay(tx);
      expect(tx.db.select().from(conversationRefreshCuts).all()).toEqual([]);
      return f.conversations.pendingActionScope(
        tx,
        currentConversationBinding(tx.db)!,
        { addresses: [retained] },
      );
    });
    expect(liveWait).toMatchObject({ through: liveRequired });
    const liveReady = f.conversations.waitForActionScope(
      liveWait!,
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(250);
    await expect(liveReady).resolves.toBe(true);

    phases.length = 0;
    activeHistory(f);
    writeHistory(f, message('OPEN', '2.000000'));
    const required = f.db.read(projectionLedgerHead);
    writeHistory(f, message('UNRELATED', '3000.000000'));
    expect(f.db.read(projectionLedgerHead)).toBeGreaterThan(required);
    const request = f.db.transaction((tx) => {
      forbidReplay(tx);
      const binding = currentConversationBinding(tx.db)!;
      const target = { addresses: [retained] };
      expect(f.conversations.prepareActionScope(tx, viewer, target)).toBe(
        false,
      );
      return f.conversations.pendingActionScope(tx, binding, target);
    });
    expect(request).toMatchObject({ through: required });
    const abort = new AbortController();
    const canceled = f.conversations.waitForActionScope(request!, abort.signal);
    abort.abort();
    await expect(canceled).resolves.toBe(false);
    const covered = f.conversations.waitForActionScope(
      request!,
      new AbortController().signal,
    );
    // A write can commit while readiness is awaited, without changing the
    // already captured ledger target.
    f.db.transaction((tx) => {
      tx.db.run(sql`CREATE TABLE waiter_did_not_hold_writer (id INTEGER)`);
    });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(covered).resolves.toBe(true);
    expect(phases).toContain('scan');
    expect(phases).toContain('stage');
    expect(phases).not.toContain('reduce');
  } finally {
    resume();
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('versioned replay storage matches the legacy oracle through merge, split and revocation', () => {
  const f = fixture();
  f.channel('PUBLIC');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('PUBLIC', '1.000000'));
  const b = f.write(message('PRIVATE', '2.000000'));
  const privateAddress = f.address(b);
  const ai = f.conversation(a),
    bi = f.conversation(b);
  const binding = { viewer, sourceId: 'test-source' };
  function wave() {
    // Pin the old generation-zero tables for the oracle inside an isolated
    // transaction. Production readers never use this override.
    const oracle = f.db.transaction((tx) => {
      const head = viewerHead(tx.db, viewer)!;
      const key = eq(conversationViewerHead.viewer, viewer);
      tx.db
        .update(conversationViewerHead)
        .set({ serving: 0, retainsLegacy: true })
        .where(key)
        .run();
      const expected = prepareReplay(tx.db, viewer);
      tx.db.update(conversationViewerHead).set(head).where(key).run();
      return expected;
    });
    const before = f.db.read((db) =>
      db.select().from(conversationServingMembers).all(),
    );
    const build = f.db.transaction((tx) =>
      beginReplayBuild(tx, binding, projectionLedgerHead(tx.db)),
    )!;
    const records = f.db.read((db) => [
      ...stageReplayRecords(
        db,
        prepareReplay(db, viewer, undefined, build.target, true),
      ),
    ]);
    let consumed = 0;
    while (consumed < records.length) {
      consumed += f.db.transaction((tx) => {
        const current = activeReplayBuild(tx.db, viewer)!;
        const batch = records
          .slice(consumed, consumed + 30)
          .map((record, index) => {
            const count = consumed + index + 1;
            const last = count === records.length;
            return {
              record,
              next: {
                phase: last ? ('ready' as const) : ('stage' as const),
                completed: last ? build.target : build.completed,
                operation: last ? null : build.target,
                historicalCutoff: null,
                substep: 'oracle-test',
                after: String(count),
              },
            };
          });
        return commitReplayPage(tx, current, batch);
      });
      expect(
        f.db.read((db) => db.select().from(conversationServingMembers).all()),
      ).toEqual(before);
    }
    expect(
      f.db.transaction((tx) =>
        promoteReplayBuild(tx, activeReplayBuild(tx.db, viewer)!),
      ),
    ).toBe(true);
    const actual = f.db.read((db) => prepareReplay(db, viewer));
    const sorted = <T extends { id: string }>(rows: T[]) =>
      [...rows].sort((a, b) => a.id.localeCompare(b.id));
    expect(sorted(actual.rows)).toEqual(sorted(oracle.rows));
    f.db.read((db) => {
      const lookups = currentConversationViewLookups(
        db,
        currentConversationBinding(db)!,
      );
      const addresses = actual.rows.map(({ id }) => id);
      expect(lookups.allVisible([...addresses, ...addresses])).toBe(true);
      expect(lookups.allVisible([...addresses, 'not-a-serving-row'])).toBe(
        false,
      );
    });
    const saved = f.db.read((db) =>
      db.select().from(conversationServingRetiredMembers).all(),
    );
    for (const { row, position } of oracle.freezes ?? [])
      expect(
        saved
          .filter(
            (entry) => entry.address === row.id && entry.position === position,
          )
          .map(({ messageId }) => messageId)
          .sort(),
      ).toEqual([...row.members].sort());
  }
  const joined = f.conversations.merge(
    [ai, bi],
    [{ left: ai, right: bi, bundles: f.proof(a) }],
  );
  wave();
  f.conversations.split(joined, [b], f.proof(a));
  wave();
  f.access('PRIVATE', false, 2);
  f.db.read((db) => {
    const lookups = currentConversationViewLookups(
      db,
      currentConversationBinding(db)!,
    );
    expect(lookups.visible(privateAddress)).toBe(false);
    expect(lookups.allVisible([privateAddress])).toBe(false);
  });
  wave();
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
        expect.stringContaining(
          '"conversation_history"."sequence" > ? and "conversation_history"."sequence" <= ?',
        ),
        expect.stringContaining(
          '"conversation_history"."sequence" > ? and "conversation_history"."sequence" <= ?',
        ),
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

const provenance = {
  task: 'grouping-judge',
  provider: 'scripted',
  model: 'test',
  revisionId: 'test-revision',
};
function scripted(
  decide: (input: string, ids: string[]) => unknown | Promise<unknown>,
): GroupingJudge {
  return async (_ctx, input, schema, _guards, _payload, validate) => {
    const reviewed = input.startsWith('grouping-split')
      ? input.split('\nREVIEWED\n')[1]!
      : input;
    const ids = [...reviewed.matchAll(/"id":"([^"]+)","text":/gu)].map(
      (match) => match[1]!,
    );
    const value = schema.parse(await decide(input, ids));
    if (!validate(value)) throw new Error('Invalid scripted result');
    return { kind: 'result', value, provenance };
  };
}
const citing = (
  place: string,
  time: string,
  target: string,
  parent?: string,
) => ({
  ...message(place, time, parent),
  markup: {
    text: 'continues earlier work',
    mentions: [],
    links: [],
    references: [
      {
        namespace: 'slack' as const,
        resolution: 'unresolved' as const,
        identifier: 'test.slack.com/' + target,
        label: null,
        nativeEvent: null,
        position: 0,
      },
    ],
  },
});
function groupingFixture(
  judge: GroupingJudge,
  vectors?: GroupingVectors,
  authors?: AuthorLookup,
  jobClock?: WorkerClock,
) {
  const f = fixture(
    ':memory:',
    true,
    true,
    jobClock?.now ?? Date.now,
    judge,
    vectors,
    authors,
    undefined,
    jobClock,
  );
  f.db.transaction((tx) => {
    for (const name of ['groupingQuietMs', 'groupingMaxWaitMs']) {
      expect(
        f.config.putInTransaction(tx, 'conversations', name, 5, Date.now()).ok,
      ).toBe(true);
    }
  });
  return f;
}
function pairWorks(f: ReturnType<typeof fixture>) {
  return f.db.read((db) =>
    db.select().from(groupingWork).where(eq(groupingWork.kind, 'pair')).all(),
  );
}
function similarityStates(f: ReturnType<typeof fixture>) {
  return f.db.read((db) =>
    db
      .select({ state: groupingWork.state })
      .from(groupingWork)
      .where(eq(groupingWork.kind, 'similarity'))
      .all()
      .map(({ state }) => state),
  );
}
const same = (ids: string[]) => ({
  relation: 'same',
  confidence: 'high',
  reason: 'Same question',
  supportingMessageIds: [ids[0], ids.at(-1)],
});
const edits = (
  row: z.input<typeof messageInput>,
  text: string,
  timestamp = '120.000000',
) => ({
  ...row,
  sourceVersion: { kind: 'edited' as const, edited: timestamp, observation: 2 },
  markup: { ...row.markup!, text },
});

test('model joins cited slices, suppresses stale proof on an uncited edit, then reuses shared identity', async () => {
  let dispatched = 0;
  let release: (() => void) | undefined;
  const refresh = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = groupingFixture(
    scripted(async (_prompt, ids) => {
      if (++dispatched > 1) await refresh;
      return same(ids.filter((id) => id !== more));
    }),
  );
  f.channel('A');
  f.channel('B', 'dm');
  const a = f.write(message('A', '1.000000'));
  const extra = message('A', '2.000000');
  const more = f.write(extra);
  const b = f.write(citing('B', '5.000000', 'A/1.000000'));
  const address = f.address(b);
  expect(f.read(address)).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [b], links: [] },
  });
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(pairWorks(f).map((w) => w.state)).toEqual(['judged']),
    );
    const shared = f.conversation(a);
    expect(f.conversation(b)).toBe(shared);
    const joined = f.read(address);
    expect(joined).toMatchObject({ row: { visibleMessageIds: [a, more, b] } });
    if (joined.kind !== 'row') throw new Error('Expected joined row');
    expect(
      joined.row.mergeExplanations
        .flatMap(({ support }) => support.map((item) => item.materialRef))
        .sort(),
    ).toEqual([a, b].map((id) => 'source-message:' + id).sort());
    f.write(edits(extra, 'typo fixed'));
    const temporary = f.address(b);
    expect(f.read(temporary)).toMatchObject({
      row: { visibleMessageIds: [b], mergeExplanations: [] },
    });
    expect(f.conversation(b)).toBe(shared);
    await vi.waitFor(() => expect(dispatched).toBe(2));
    release?.();
    await vi.waitFor(() =>
      expect(f.read(temporary)).toMatchObject({
        row: { visibleMessageIds: [a, more, b] },
      }),
    );
    expect(f.conversation(a)).toBe(shared);
    expect(
      f.db.read((db) =>
        db
          .select()
          .from(conversationHistory)
          .where(eq(conversationHistory.kind, 'split'))
          .all(),
      ),
    ).toEqual([]);
  } finally {
    release?.();
    await f.jobs.stop();
  }
});

test('an impossible prompt finishes one guarded generation and retries only changed inputs', async () => {
  let dispatched = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      dispatched++;
      return same(ids);
    }),
  );
  const budget = (value: number) =>
    f.db.transaction((tx) => {
      expect(
        f.config.putInTransaction(
          tx,
          'conversations',
          'promptSideChars',
          value,
          Date.now(),
        ).ok,
      ).toBe(true);
      f.conversations.tuningChanged(tx, 'promptSideChars');
    });
  budget(12);
  f.channel('A');
  f.channel('B');
  f.write(message('A', '1.000000'));
  f.write(citing('B', '2.000000', 'A/1.000000'));
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(pairWorks(f)).toMatchObject([
        { state: 'guarded', generation: 1, guards: ['witness_budget'] },
      ]),
    );
    f.db.transaction((tx) => f.conversations.grouping!.seed(tx));
    expect(dispatched).toBe(0);
    expect(
      f.db.read((db) => db.select().from(groupingJudgments).all()),
    ).toEqual([]);
    budget(12_000);
    await vi.waitFor(() =>
      expect(pairWorks(f)).toMatchObject([{ state: 'judged', generation: 2 }]),
    );
    expect(dispatched).toBe(1);
  } finally {
    await f.jobs.stop();
  }
});

test('a hub publishes one-way mentions without an AI call and an edited citation removes its mention', async () => {
  let dispatched = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      dispatched++;
      return same(ids);
    }),
  );
  f.channel('Digest');
  const targets = Array.from({ length: 5 }, (_, i) => {
    const place = 'P' + i;
    f.channel(place);
    return { id: f.write(message(place, '1.000000')), place };
  });
  const draft = message('Digest', '9.000000');
  const digest = {
    ...draft,
    markup: {
      ...draft.markup!,
      references: targets.map(({ place }, position) => ({
        ...citing('Digest', '9.000000', place + '/1.000000').markup
          .references[0]!,
        position,
      })),
    },
  };
  const hub = f.write(digest);
  f.jobs.start();
  try {
    const read = (i: number) => f.read(f.address(targets[i]!.id));
    await vi.waitFor(() =>
      expect(read(0)).toMatchObject({
        row: { links: [{ kind: 'mentioned_in', address: f.address(hub) }] },
      }),
    );
    expect(f.read(f.address(hub))).toMatchObject({
      row: { visibleMessageIds: [hub], links: [] },
    });
    const update = edits(digest, 'four references remain');
    update.markup.references = update.markup.references?.slice(1) ?? [];
    f.write(update);
    await vi.waitFor(() =>
      expect(read(1)).toMatchObject({ row: { links: [] } }),
    );
    expect(read(0)).toMatchObject({ row: { links: [] } });
    expect(dispatched).toBe(0);
  } finally {
    await f.jobs.stop();
  }
});

test('finished-outcome reconsideration partitions interleaved replies and fences a later citation', async () => {
  let pairs = 0;
  const f = groupingFixture(
    scripted((prompt, ids) => {
      if (prompt.startsWith('grouping-pair')) {
        pairs++;
        return same(ids);
      }
      return {
        segments: [
          { messageIds: [ids[0], ids[2]], outcome: 'rollout' },
          {
            messageIds: [ids[1]],
            outcome: 'bug',
            relation: 'related',
            supportingMessageIds: [ids[1]],
          },
        ],
      };
    }),
  );
  f.channel('A');
  const root = f.write(message('A', '1.000000'));
  const bug = f.write(message('A', '2.000000', '1.000000'));
  const confirm = f.write(message('A', '3.000000', '1.000000'));
  f.db.transaction((tx) =>
    f.conversations.reconsiderAfterOutcome(tx, f.conversation(root), [
      bug,
      confirm,
      bug,
    ]),
  );
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(f.read(f.address(root))).toMatchObject({
        row: {
          visibleMessageIds: [root, confirm],
          links: [
            {
              kind: 'related',
              address: f.address(bug),
              support: [{ materialRef: 'source-message:' + bug }],
            },
          ],
        },
      }),
    );
    // A link from the bug back to a rollout message finds the pair but may not undo the cut.
    const linked = edits(
      citing('A', '2.000000', 'A/1.000000', '1.000000'),
      'bug cites the rollout',
    );
    // Restore equivalent proof for the cut on reconsideration; no cut-crossing call is allowed.
    f.write(linked);
    await vi.waitFor(() =>
      expect(pairWorks(f).some((item) => item.guards.includes('cut'))).toBe(
        true,
      ),
    );
    expect(f.conversation(root)).not.toBe(f.conversation(bug));
    expect(pairs).toBe(0);
  } finally {
    await f.jobs.stop();
  }
});

test('automatic edge retirement does not widen a remaining A–B proof to C', async () => {
  const f = groupingFixture(scripted((_prompt, ids) => same(ids)));
  f.channel('A');
  f.channel('B');
  f.channel('C');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(citing('B', '2.000000', 'A/1.000000'));
  const c = f.write(citing('C', '3.000000', 'B/2.000000'));
  const saved = f.address(c);
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(f.read(saved)).toMatchObject({
        row: { visibleMessageIds: [a, b, c] },
      }),
    );
    f.write(edits(message('C', '3.000000'), 'no citation now'));
    await vi.waitFor(() =>
      expect(f.conversation(c)).not.toBe(f.conversation(b)),
    );
    expect(f.conversation(a)).toBe(f.conversation(b));
    expect(f.read(saved)).toMatchObject({ row: { visibleMessageIds: [c] } });
  } finally {
    await f.jobs.stop();
  }
});

test('removing the citation that exceeded fan-out discovers a previously unadmitted pair', async () => {
  let dispatched = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      dispatched++;
      return same(ids);
    }),
  );
  f.db.transaction((tx) => {
    expect(
      f.config.putInTransaction(
        tx,
        'conversations',
        'referenceUnitLimit',
        2,
        Date.now(),
      ).ok,
    ).toBe(true);
  });
  const shared = (place: string) => {
    const row = message(place, '1.000000');
    return {
      ...row,
      markup: {
        ...row.markup!,
        references: [
          {
            namespace: 'linear' as const,
            identifier: 'ISSUE-14',
            position: 0,
            label: null,
            resolution: 'unresolved' as const,
            nativeEvent: null,
          },
        ],
      },
    };
  };
  for (const name of ['A', 'B', 'C']) f.channel(name);
  const a = f.write(shared('A'));
  const b = f.write(shared('B'));
  f.write(shared('C'));
  f.jobs.start();
  try {
    await vi.waitFor(() => {
      const states = f.db.read((db) =>
        db
          .select()
          .from(groupingWork)
          .where(eq(groupingWork.kind, 'similarity'))
          .all()
          .map(({ state }) => state),
      );
      expect(states).toEqual(['none', 'none', 'none']);
    });
    expect(dispatched).toBe(0);
    expect(pairWorks(f)).toEqual([]);
    f.write(edits(message('C', '1.000000'), 'citation removed'));
    await vi.waitFor(() => expect(f.conversation(a)).toBe(f.conversation(b)));
    expect(dispatched).toBe(1);
  } finally {
    await f.jobs.stop();
  }
});

test('vector publication resumes the 72-hour, 0.65 similarity obligation without another message', async () => {
  let ready = false,
    position = 0,
    dispatched = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      dispatched++;
      return same(ids);
    }),
    {
      changed: () => ++position,
      compare: (db, a, b) => {
        if (!ready) return { status: 'pending' };
        const support = [...new Set([a, b])].map((id) => {
          const anchor = db
            .select()
            .from(groupingParts)
            .where(eq(groupingParts.id, id))
            .get()!.anchor;
          return readMaterialEvidence(db, 'source-message:' + anchor);
        });
        return {
          status: 'ready',
          score: 0.65,
          space: 'test-serving',
          versions: [1, 2],
          support,
        };
      },
    },
    (db, ref) => {
      const account = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.identifier, ref.identifier))
        .get();
      return (
        account && {
          id: account.id,
          kind: 'person',
          material: ['source-account:' + account.id],
        }
      );
    },
  );
  f.db.transaction((tx) =>
    f.records.account(
      tx,
      {
        ...identity('person'),
        link: null,
        sourceVersion: version(1),
      },
      Date.now(),
    ),
  );
  f.channel('A');
  f.channel('B');
  const author = identity('person');
  const a = f.write({ ...message('A', '1.000000'), author });
  const b = f.write({ ...message('B', '259201.000000'), author });
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(similarityStates(f)).toEqual([
        'pending_vectors',
        'pending_vectors',
      ]),
    );
    await groupingIdle(f);
    // Each unit holds its own obligation; no pair exists until a vector does.
    expect(pairWorks(f)).toEqual([]);
    expect(dispatched).toBe(0);
    ready = true;
    f.db.transaction((tx) => {
      const row = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, a))
        .get()!;
      f.conversations.grouping!.vectorChanged(tx, row.id);
    });
    await vi.waitFor(() =>
      expect(f.read(f.address(b))).toMatchObject({
        row: { visibleMessageIds: [a, b] },
      }),
    );
    expect(pairWorks(f)).toMatchObject([
      {
        admitted: [
          {
            code: 'similarity',
            score: 0.65,
            space: 'test-serving',
            versions: [1, 2],
          },
        ],
      },
    ]);
    expect(dispatched).toBe(1);
  } finally {
    await f.jobs.stop();
  }
});

test('a source transaction only marks its unit; the refresh job does the grouping work', async () => {
  const f = groupingFixture(scripted((_prompt, ids) => same(ids)));
  f.channel('A');
  f.channel('B');
  f.write(message('A', '1.000000'));
  f.write(message('A', '2.000000'));
  f.write(message('B', '3.000000'));
  const count = (table: string) =>
    f.db.read(
      (db) =>
        db.get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${table}`))!.n,
    );
  const groupingJobs = () =>
    f.db.read((db) =>
      db
        .all<{
          type: string;
        }>(
          sql`SELECT type FROM jobs WHERE type LIKE 'conversations.grouping.%' AND state = 'pending'`,
        )
        .map(({ type }) => type),
    );
  // Nothing was read or discovered inside the intake transactions.
  expect(count('conversation_grouping_dirty_units')).toBeGreaterThan(0);
  expect(count('conversation_grouping_parts')).toBe(0);
  expect(groupingJobs()).toContain('conversations.grouping.refresh');
  expect(groupingJobs()).not.toContain('conversations.grouping.discover');
  expect(groupingJobs()).not.toContain('conversations.grouping.judge');
  f.jobs.start();
  try {
    await groupingIdle(f);
    expect(count('conversation_grouping_dirty_units')).toBe(0);
    expect(count('conversation_grouping_parts')).toBeGreaterThan(0);
  } finally {
    await f.jobs.stop();
  }
});

test('units waiting for vectors neither walk their 72-hour neighborhood nor queue a job per pair', async () => {
  let ready = false,
    position = 0,
    neighbors = 0,
    close = '';
  const screened: number[] = [];
  const f = groupingFixture(
    scripted((_prompt, ids) => same(ids)),
    {
      changed: () => ++position,
      near: (_db, _id, others) => {
        screened.push(others.length);
        return new Set(others.filter((other) => other === close));
      },
      compare: (_db, a, b) => {
        if (a !== b) neighbors++;
        return ready && a === b
          ? {
              status: 'ready',
              score: 1,
              space: 'test-serving',
              versions: [1, 1],
              support: [],
            }
          : { status: 'pending' };
      },
    },
    (db, ref) => {
      const account = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.identifier, ref.identifier))
        .get();
      return (
        account && {
          id: account.id,
          kind: 'person',
          material: ['source-account:' + account.id],
        }
      );
    },
  );
  f.db.transaction((tx) =>
    f.records.account(
      tx,
      { ...identity('person'), link: null, sourceVersion: version(1) },
      Date.now(),
    ),
  );
  const author = identity('person');
  const units = 12;
  const anchors: string[] = [];
  for (let i = 0; i < units; i++) {
    f.channel('P' + i);
    anchors.push(f.write({ ...message('P' + i, `${i + 1}.000000`), author }));
  }
  const judgeJobs = () =>
    f.db.read(
      (db) =>
        db.get<{ n: number }>(
          sql`SELECT count(*) AS n FROM jobs WHERE type = 'conversations.grouping.judge'`,
        )!.n,
    );
  f.jobs.start();
  try {
    await groupingIdle(f);
    // Same author, same window, no explicit signal: every pair is only
    // "pending". An import in this state must not cost units squared.
    expect(similarityStates(f)).toEqual(
      Array.from({ length: units }, () => 'pending_vectors'),
    );
    expect(neighbors).toBe(0);
    expect(pairWorks(f)).toEqual([]);
    expect(judgeJobs()).toBe(0);

    // A published vector resumes that unit's own scan, and only that scan.
    // Stored scores screen the window: only the neighbor at or above the
    // threshold is prepared, not all eleven.
    ready = true;
    const partOf = (anchor: string) =>
      f.db.read(
        (db) =>
          db
            .select()
            .from(groupingParts)
            .where(eq(groupingParts.anchor, anchor))
            .get()!.id,
      );
    close = partOf(anchors[1]!);
    f.db.transaction((tx) =>
      f.conversations.grouping!.vectorChanged(tx, partOf(anchors[0]!)),
    );
    await groupingIdle(f);
    expect(screened).toEqual([units - 1]);
    expect(neighbors).toBe(1);
    expect(pairWorks(f)).toEqual([]);
    expect(judgeJobs()).toBe(0);
  } finally {
    await f.jobs.stop();
  }
});

test('a result racing access loss cannot publish, and restoration allows a fresh judgment', async () => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const f = groupingFixture(
    scripted(async (_prompt, ids) => {
      if (++calls === 1) await waiting;
      return { ...same(ids), confidence: 'low' };
    }),
  );
  f.channel('A');
  f.channel('B', 'private-channel');
  const a = f.write(message('A', '1.000000'));
  const b = f.write(citing('B', '2.000000', 'A/1.000000'));
  const saved = f.address(b);
  f.jobs.start();
  try {
    await vi.waitFor(() => expect(calls).toBe(1));
    f.access('B', false, 2);
    release();
    await vi.waitFor(() =>
      expect(
        f.db.read((db) =>
          db.get<{ n: number }>(sql`
      SELECT count(*) AS n FROM jobs WHERE type = 'conversations.grouping.judge' AND state = 'running'
    `),
        ),
      ).toEqual({ n: 0 }),
    );
    expect(
      f.db.read((db) => db.select().from(groupingJudgments).all()),
    ).toEqual([]);
    expect(f.read(saved)).toEqual({ kind: 'not_found' });
    expect(f.read(f.address(a))).toMatchObject({
      row: { visibleMessageIds: [a], links: [] },
    });
    f.access('B', true, 3);
    await vi.waitFor(() =>
      expect(f.read(saved)).toMatchObject({
        row: {
          visibleMessageIds: [b],
          links: [{ kind: 'related', address: f.address(a) }],
        },
      }),
    );
    expect(f.read(f.address(a))).toMatchObject({
      row: {
        visibleMessageIds: [a],
        links: [{ kind: 'related', address: f.address(b) }],
      },
    });
    expect(calls).toBe(2);
  } finally {
    release();
    await f.jobs.stop();
  }
});

test('the fifth distinct arrival schedules an active check without another unit', async () => {
  let calls = 0;
  let finishRetry!: () => void;
  const retryBarrier = new Promise<void>((resolve) => {
    finishRetry = resolve;
  });
  const f = groupingFixture(
    scripted(async (prompt, ids) => {
      expect(prompt).toMatch(/^grouping-split:v1/u);
      if (++calls === 1) throw new Error('Synthetic failed split attempt');
      await retryBarrier;
      return { segments: [{ messageIds: ids, outcome: 'one outcome' }] };
    }),
  );
  f.channel('A');
  const drafts = Array.from({ length: 5 }, (_, i) =>
    message('A', `${i + 1}.000000`),
  );
  const ids = drafts.slice(0, 4).map(f.write);
  f.write(drafts[2]!);
  f.write(edits(drafts[2]!, 'an edit is not an arrival'));
  const work = () =>
    f.db.read((db) =>
      db
        .select()
        .from(groupingWork)
        .where(eq(groupingWork.kind, 'split'))
        .all(),
    );
  expect(work()).toEqual([]);
  ids.push(f.write(drafts[4]!));
  f.jobs.start();
  try {
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 3500 });
    expect(work()).toMatchObject([
      { state: 'dirty', generation: 0, watermark: null },
    ]);
    expect(
      f.db.read((db) =>
        db.all(sql`SELECT message_id FROM conversation_grouping_reviewed`),
      ),
    ).toEqual([]);
    finishRetry();
    await vi.waitFor(() =>
      expect(work()).toMatchObject([{ state: 'judged', watermark: ids }]),
    );
    f.write(drafts[4]!);
    expect(calls).toBe(2);
    expect(f.read(f.address(ids[0]!))).toMatchObject({
      row: { visibleMessageIds: ids },
    });
  } finally {
    finishRetry();
    await f.jobs.stop();
  }
});

test.each([false, true])(
  'splits three outcomes without a later-to-later link (first two related: %s)',
  async (connectFirst) => {
    let pairCalls = 0;
    const f = groupingFixture(
      scripted((prompt, ids) => {
        if (prompt.startsWith('grouping-pair')) {
          pairCalls++;
          return same(ids);
        }
        return {
          segments: [
            { messageIds: [ids[0]], outcome: 'Rollout plan' },
            {
              messageIds: [ids[1]],
              outcome: 'Review applicant',
              relation: connectFirst ? 'related' : 'unrelated',
              supportingMessageIds: connectFirst ? [ids[0], ids[1]] : [],
            },
            {
              messageIds: [ids[2]],
              outcome: 'Schedule applicant',
              relation: 'related',
              supportingMessageIds: [ids[2]],
            },
          ],
        };
      }),
    );
    f.channel('A');
    const a = f.write(message('A', '1.000000'));
    const b = f.write(message('A', '2.000000'));
    // A citation to segment 2 does not back a segment-3 link to segment 1.
    const c = f.write(citing('A', '3.000000', 'A/2.000000'));
    const shared = f.conversation(a);
    f.db.transaction((tx) =>
      f.conversations.reconsiderAfterOutcome(tx, shared, [b, c]),
    );
    f.jobs.start();
    try {
      await vi.waitFor(() => {
        expect(
          [a, b, c].map(f.conversation).filter((id) => id === shared),
        ).toHaveLength(1);
        expect(f.read(f.address(a))).toMatchObject({
          row: {
            visibleMessageIds: [a],
            links: connectFirst
              ? [
                  {
                    kind: 'related',
                    address: f.address(b),
                    support: expect.arrayContaining([
                      expect.objectContaining({
                        materialRef: 'source-message:' + a,
                      }),
                      expect.objectContaining({
                        materialRef: 'source-message:' + b,
                      }),
                    ]),
                  },
                ]
              : [],
          },
        });
      });
      expect(f.conversation(a)).toBe(shared);
      expect(f.read(f.address(b))).toMatchObject({
        row: {
          visibleMessageIds: [b],
          links: connectFirst
            ? [{ kind: 'related', address: f.address(a) }]
            : [],
        },
      });
      expect(f.read(f.address(c))).toMatchObject({
        row: { visibleMessageIds: [c], links: [] },
      });
      await vi.waitFor(() =>
        expect(pairWorks(f)).toMatchObject([{ guards: ['cut'] }]),
      );
      expect(pairCalls).toBe(0);
    } finally {
      await f.jobs.stop();
    }
  },
);

test('retiring a redundant bridge records no separation; retiring the last bridge records one', async () => {
  const f = groupingFixture(scripted((_prompt, ids) => same(ids)));
  for (const channel of ['A', 'B', 'C']) f.channel(channel);
  const a = f.write(message('A', '1.000000'));
  const b = f.write(citing('B', '2.000000', 'A/1.000000'));
  const toB = citing('C', '3.000000', 'B/2.000000');
  const toA = citing('C', '3.000000', 'A/1.000000');
  const c = f.write({
    ...toB,
    markup: {
      ...toB.markup,
      references: [
        toB.markup.references[0]!,
        { ...toA.markup.references[0]!, position: 1 },
      ],
    },
  });
  const saved = f.address(c);
  const liveEdges = () =>
    f.db.read((db) =>
      db.all(sql`SELECT id FROM conversation_merge_edges WHERE closed IS NULL`),
    ).length;
  const splits = () =>
    f.db.read((db) =>
      db
        .select()
        .from(conversationHistory)
        .where(eq(conversationHistory.kind, 'split'))
        .all(),
    ).length;
  f.jobs.start();
  try {
    await vi.waitFor(() => expect(liveEdges()).toBe(3), { timeout: 3500 });
    const shared = f.conversation(a);
    f.write(edits(toB, 'Removed the redundant bridge'));
    await vi.waitFor(
      () => {
        expect(liveEdges()).toBe(2);
        expect(f.read(saved)).toMatchObject({
          row: { visibleMessageIds: [a, b, c] },
        });
      },
      { timeout: 3500 },
    );
    expect(f.conversation(c)).toBe(shared);
    expect(splits()).toBe(0);
    f.write(
      edits(message('C', '3.000000'), 'Removed the last bridge', '121.000000'),
    );
    await vi.waitFor(() => expect(liveEdges()).toBe(1), { timeout: 3500 });
    expect(splits()).toBe(1);
    expect(f.conversation(b)).toBe(shared);
    expect(f.conversation(c)).not.toBe(shared);
    expect(f.read(saved)).toMatchObject({ row: { visibleMessageIds: [c] } });
  } finally {
    await f.jobs.stop();
  }
});

test.each(['related', 'neither'] as const)(
  'a current %s judgment replaces an earlier merge',
  async (relation) => {
    let calls = 0;
    const f = groupingFixture(
      scripted((_prompt, ids) =>
        ++calls === 1
          ? same(ids)
          : {
              ...same(ids),
              relation,
              supportingMessageIds: relation === 'neither' ? [] : ids,
            },
      ),
    );
    f.channel('A');
    f.channel('B');
    const a = f.write(message('A', '1.000000'));
    const draft = citing('B', '2.000000', 'A/1.000000');
    const b = f.write(draft);
    const ba = f.address(b);
    const aa = f.address(a);
    f.jobs.start();
    try {
      await vi.waitFor(() =>
        expect(f.read(ba)).toMatchObject({
          row: { visibleMessageIds: [a, b] },
        }),
      );
      f.write(edits(draft, 'Still cites A, but reconsider the outcome'));
      await vi.waitFor(
        () =>
          expect(pairWorks(f)).toMatchObject([
            { state: 'judged', generation: 2 },
          ]),
        { timeout: 3500 },
      );
      expect(f.conversation(a)).not.toBe(f.conversation(b));
      expect(f.read(ba)).toMatchObject({
        row: {
          visibleMessageIds: [b],
          links:
            relation === 'related' ? [{ kind: 'related', address: aa }] : [],
        },
      });
      expect(f.read(aa)).toMatchObject({
        row: {
          visibleMessageIds: [a],
          links:
            relation === 'related' ? [{ kind: 'related', address: ba }] : [],
        },
      });
      expect(calls).toBe(2);
    } finally {
      await f.jobs.stop();
    }
  },
);

test('a cut fences a dispatched result, a vector publication, and a third-unit bridge without splitting again', async () => {
  let releasePrior!: () => void, releaseFresh!: () => void;
  const prior = new Promise<void>((resolve) => {
    releasePrior = resolve;
  });
  const fresh = new Promise<void>((resolve) => {
    releaseFresh = resolve;
  });
  let proposals = 0,
    ready = false,
    position = 0,
    splitCalls = 0;
  const pairReads: string[][] = [];
  const f = groupingFixture(
    scripted(async (prompt, ids) => {
      if (prompt.startsWith('grouping-pair')) {
        pairReads.push(ids);
        if (ids.includes(held)) await (++proposals === 1 ? prior : fresh);
        return same(ids);
      }
      splitCalls++;
      return {
        segments: ids.includes(bug)
          ? [
              {
                messageIds: ids.filter((id) => id !== bug),
                outcome: 'Rollout',
              },
              {
                messageIds: [bug],
                outcome: 'Bug',
                relation: 'unrelated',
                supportingMessageIds: [],
              },
            ]
          : [{ messageIds: ids, outcome: 'Still the rollout' }],
      };
    }),
    {
      changed: () => ++position,
      compare: (db, left, right) => {
        if (!ready) return { status: 'pending' };
        const support = [...new Set([left, right])].map((id) => {
          const anchor = db
            .select()
            .from(groupingParts)
            .where(eq(groupingParts.id, id))
            .get()!.anchor;
          return readMaterialEvidence(db, 'source-message:' + anchor);
        });
        return {
          status: 'ready',
          score: 1,
          space: 'test-serving',
          versions: [position, position],
          support,
        };
      },
    },
    (db, ref) => {
      const account = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.identifier, ref.identifier))
        .get();
      return (
        account && {
          id: account.id,
          kind: 'person',
          material: ['source-account:' + account.id],
        }
      );
    },
  );
  const author = identity('person');
  f.db.transaction((tx) =>
    f.records.account(
      tx,
      { ...author, link: null, sourceVersion: version(1) },
      Date.now(),
    ),
  );
  for (const name of ['A', 'Held', 'Bridge']) f.channel(name);
  const root = f.write({ ...message('A', '1.000000'), author });
  const bug = f.write({ ...message('A', '2.000000', '1.000000'), author });
  const confirm = f.write({ ...message('A', '3.000000', '1.000000'), author });
  const shared = f.conversation(root);
  const early = f.address(root);
  const heldDraft = citing('Held', '4.000000', 'A/2.000000');
  const held = f.write(heldDraft);
  const attempts = () =>
    f.db.read((db) =>
      db.all<{ attempt: string }>(sql`
    SELECT current_attempt_id AS attempt FROM jobs WHERE type = 'conversations.grouping.judge'
      AND state = 'running'`),
    );
  const cuts = () =>
    f.db.read((db) => db.all(sql`SELECT id FROM conversation_grouping_cuts`));
  const pairJudgments = () =>
    f.db.read((db) =>
      db
        .select()
        .from(groupingJudgments)
        .where(eq(groupingJudgments.kind, 'pair'))
        .all(),
    );
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 3500 });
  f.jobs.start();
  try {
    await wait(() => expect(proposals).toBe(1));
    const firstAttempt = attempts()[0]!.attempt;
    expect(pairReads[0]).toEqual(
      expect.arrayContaining([root, bug, confirm, held]),
    );
    f.db.transaction((tx) =>
      f.conversations.reconsiderAfterOutcome(tx, shared, [bug]),
    );
    await wait(() => expect(cuts()).toHaveLength(1));
    const bugAddress = f.address(bug);
    const bugComponent = f.conversation(bug);
    releasePrior();
    await wait(() =>
      expect(attempts().map(({ attempt }) => attempt)).not.toContain(
        firstAttempt,
      ),
    );
    expect(pairJudgments()).toEqual([]);
    expect(f.conversation(held)).not.toBe(shared);
    f.write(edits(message('Held', '4.000000'), 'Proposal withdrawn'));
    releaseFresh();

    ready = true;
    f.db.transaction((tx) => {
      for (const anchor of [root, bug]) {
        const part = tx.db
          .select()
          .from(groupingParts)
          .where(eq(groupingParts.anchor, anchor))
          .get()!;
        f.conversations.grouping!.vectorChanged(tx, part.id);
      }
    });
    await wait(() =>
      expect(pairWorks(f)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            state: 'guarded',
            guards: ['cut'],
            raw: [expect.objectContaining({ code: 'similarity' })],
          }),
        ]),
      ),
    );
    expect(
      pairReads.some(
        (ids) => ids.includes(bug) && ids.includes(root) && !ids.includes(held),
      ),
    ).toBe(false);

    const draft = citing('Bridge', '5.000000', 'A/1.000000');
    const bridge = f.write(draft);
    await wait(() => expect(f.conversation(bridge)).toBe(shared));
    const extra = citing('Bridge', '5.000000', 'A/2.000000').markup
      .references[0]!;
    f.write(
      edits(
        {
          ...draft,
          markup: {
            ...draft.markup,
            references: [...draft.markup.references, { ...extra, position: 1 }],
          },
        },
        'A would-be bridge',
      ),
    );
    await wait(() =>
      expect(pairWorks(f)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            state: 'guarded',
            guards: ['cut'],
            raw: [expect.objectContaining({ code: 'slack_link' })],
          }),
        ]),
      ),
    );
    expect(
      pairReads.some((ids) => ids.includes(bridge) && ids.includes(bug)),
    ).toBe(false);

    const confirmations = Array.from({ length: 5 }, (_, i) =>
      f.write({
        ...message('A', `${6 + i}.000000`, '1.000000'),
        author,
      }),
    );
    await wait(() =>
      expect(
        f.db.read((db) =>
          db
            .select()
            .from(groupingWork)
            .where(eq(groupingWork.kind, 'split'))
            .all()
            .some((work) => work.watermark?.includes(confirmations.at(-1)!)),
        ),
      ).toBe(true),
    );
    await wait(() =>
      expect(f.read(early)).toMatchObject({
        row: { visibleMessageIds: [root, confirm, bridge, ...confirmations] },
      }),
    );
    expect(cuts()).toHaveLength(1);
    expect(splitCalls).toBe(2);
    expect(f.conversation(root)).toBe(shared);
    expect(f.conversation(bug)).toBe(bugComponent);
    expect(f.read(bugAddress)).toMatchObject({
      row: { visibleMessageIds: [bug], links: [] },
    });
  } finally {
    releasePrior();
    releaseFresh();
    await f.jobs.stop();
  }
}, 12_000);

const groupingIdle = (f: ReturnType<typeof fixture>) =>
  vi.waitFor(
    () => {
      expect(
        f.db.read((db) =>
          db.all(sql`SELECT id FROM jobs
    WHERE type LIKE 'conversations.grouping.%' AND state IN ('pending', 'running')`),
        ),
      ).toEqual([]);
    },
    { timeout: 5000 },
  );

test('live author and place-access changes only schedule discovery for affected parts', async () => {
  let resolved = false;
  let compared = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => same(ids)),
    {
      changed: (() => {
        let position = 0;
        return () => ++position;
      })(),
      compare: (_db, a, b) => {
        if (a === b)
          return {
            status: 'ready',
            score: 1,
            space: 'test-serving',
            versions: [1, 1],
            support: [],
          };
        compared++;
        return { status: 'none' };
      },
    },
    (db, ref) => {
      if (
        ref.identifier !== 'previous-author' &&
        (!resolved || ref.identifier !== 'new-author')
      )
        return;
      const entry = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.identifier, 'new-author'))
        .get();
      return (
        entry && {
          id: entry.id,
          kind: 'person',
          material: ['source-account:' + entry.id],
        }
      );
    },
  );
  const author = identity('new-author');
  f.db.transaction((tx) =>
    f.records.account(
      tx,
      { ...author, link: null, sourceVersion: version(1) },
      Date.now(),
    ),
  );
  f.channel('A');
  f.channel('B');
  const a = f.write({ ...message('A', '1.000000'), author });
  f.write({ ...message('B', '2.000000'), author: identity('previous-author') });
  const after = () =>
    f.db.read(
      (db) => db.get<{ id: number }>(sql`SELECT max(id) AS id FROM jobs`)!.id,
    );
  const affected = () =>
    f.db.read(
      (db) =>
        db
          .select()
          .from(groupingParts)
          .where(eq(groupingParts.anchor, a))
          .get()!.id,
    );
  const jobsAfter = (baseline: number) =>
    f.db.read((db) =>
      db.all<{
        type: string;
        part: string;
      }>(sql`SELECT type, json_extract(payload, '$.id') AS part
      FROM jobs WHERE id > ${baseline} AND type IN ('conversations.grouping.seed', 'conversations.grouping.discover')`),
    );
  f.jobs.start();
  try {
    await groupingIdle(f);
    let baseline = after();
    resolved = true;
    f.db.transaction((tx) => f.conversations.authorsChanged(tx, [author]));
    await groupingIdle(f);
    expect(jobsAfter(baseline)).toEqual([
      { type: 'conversations.grouping.discover', part: affected() },
    ]);
    expect(compared).toBeGreaterThan(0);

    baseline = after();
    f.access('A', false, 2);
    f.access('A', true, 3);
    await groupingIdle(f);
    expect(jobsAfter(baseline)).toEqual([
      { type: 'conversations.grouping.discover', part: affected() },
    ]);

    // An unchanged scoped wake completes without comparing the neighborhood.
    baseline = after();
    compared = 0;
    f.db.transaction((tx) => f.conversations.authorsChanged(tx, [author]));
    await groupingIdle(f);
    expect(jobsAfter(baseline)).toHaveLength(1);
    expect(compared).toBe(0);

    const flip = (sourceId: string) => {
      f.db.transaction((tx) =>
        f.records.setSourceGate(tx, sourceId, true, null, null),
      );
      f.db.transaction((tx) =>
        f.records.setSourceGate(
          tx,
          sourceId,
          false,
          Date.now(),
          Number(process.hrtime.bigint() / 1_000_000n),
        ),
      );
    };
    baseline = after();
    flip('unrelated-source');
    await groupingIdle(f);
    expect(jobsAfter(baseline)).toEqual([]);

    baseline = after();
    flip(author.sourceId);
    await groupingIdle(f);
    expect(jobsAfter(baseline)).toEqual([]);
    expect(compared).toBe(0);
  } finally {
    await f.jobs.stop();
  }
});

test.each([false, true])(
  'an unchanged grouping pair wakes only for its route (enqueue before park = %s)',
  async (successor) => {
    vi.useFakeTimers();
    const clock: WorkerClock = {
      now: Date.now,
      timer(ms, fn) {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    };
    const reason = 'needs-setup:route:grouping-judge';
    let ready = false;
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const revisions: (string | undefined)[] = [];
    const decide = scripted((_prompt, ids) => {
      calls++;
      return same(ids);
    });
    const judge: GroupingJudge = async (...args) => {
      revisions.push(args[3].inputFingerprint);
      if (ready) return decide(...args);
      await gate;
      return blocked(reason);
    };
    const f = groupingFixture(judge, undefined, undefined, clock);
    f.channel('A');
    f.channel('B');
    f.write(message('A', '1.000000'));
    f.write(citing('B', '2.000000', 'A/1.000000'));
    const attempts = () =>
      f.db.read((db) =>
        db.all<{
          key: string;
          state: string;
          reason: string | null;
          outcome: string | null;
          claims: number;
        }>(sql`
          SELECT j.key, j.state, j.blocked_reason AS reason, j.last_error AS outcome, count(a.id) AS claims
          FROM jobs j LEFT JOIN job_attempts a ON a.job_id = j.id
          WHERE j.type = 'conversations.grouping.judge' AND json_extract(j.payload, '$.kind') = 'pair'
          GROUP BY j.id ORDER BY j.id
        `),
      );
    f.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(1000);
      const [work] = pairWorks(f);
      if (work?.operands.kind !== 'pair')
        throw new Error('Missing grouping pair');
      const key = workKey('pair', ...work.operands.parts);
      expect(work.key).toBe(key);
      expect(work.revision).toBeTruthy();
      expect(revisions).toEqual([work.revision]);
      expect(attempts()).toMatchObject([{ key, state: 'running', claims: 1 }]);
      const sameKeyTrigger = () =>
        f.db.transaction((tx) =>
          f.jobs.enqueue(tx, {
            type: 'conversations.grouping.judge',
            key,
            payload: work.operands,
          }),
        );
      if (successor) {
        sameKeyTrigger();
        expect(attempts()).toMatchObject([
          { key, state: 'running', claims: 1 },
          { key, state: 'pending', claims: 0 },
        ]);
      }
      release();
      await vi.advanceTimersByTimeAsync(1000);
      const parked = attempts();
      expect(parked).toEqual([
        ...(successor
          ? [
              {
                key,
                state: 'done',
                reason: null,
                outcome: 'coalesced',
                claims: 1,
              },
            ]
          : []),
        {
          key,
          state: 'blocked',
          reason,
          outcome: null,
          claims: successor ? 0 : 1,
        },
      ]);
      if (!successor) {
        sameKeyTrigger();
        await vi.advanceTimersByTimeAsync(1000);
        expect(attempts()).toEqual(parked);
      }
      f.db.transaction((tx) => f.jobs.unblock(tx, 'needs-setup:route:summary'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(attempts()).toEqual(parked);
      expect(revisions).toEqual([work.revision]);
      expect(calls).toBe(0);
      ready = true;
      f.db.transaction((tx) => f.jobs.unblock(tx, reason));
      await vi.advanceTimersByTimeAsync(1000);
      const finished = attempts();
      expect(
        finished.every((row) => row.key === key && row.state === 'done'),
      ).toBe(true);
      expect(finished.reduce((sum, row) => sum + row.claims, 0)).toBe(2);
      expect(revisions).toEqual([work.revision, work.revision]);
      expect(calls).toBe(1);
      expect(pairWorks(f)).toMatchObject([
        { key, revision: work.revision, state: 'judged', generation: 1 },
      ]);
      expect(
        f.db.read((db) =>
          db
            .select()
            .from(groupingJudgments)
            .where(eq(groupingJudgments.kind, 'pair'))
            .all(),
        ),
      ).toHaveLength(1);
    } finally {
      release();
      const stopping = f.jobs.stop();
      await vi.advanceTimersByTimeAsync(3_000);
      await stopping;
      vi.useRealTimers();
    }
  },
);

test('recurrence does not resolve unrelated authors when a similarity pair is reconsidered', async () => {
  let ready = false,
    unrelatedReads = 0,
    position = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => same(ids)),
    {
      changed: () => ++position,
      compare: (db, a, b) => {
        if (!ready) return { status: 'pending' };
        const support = [...new Set([a, b])].map((id) => {
          const anchor = db
            .select()
            .from(groupingParts)
            .where(eq(groupingParts.id, id))
            .get()!.anchor;
          return readMaterialEvidence(db, 'source-message:' + anchor);
        });
        return {
          status: 'ready',
          score: 0.8,
          space: 'test-serving',
          versions: [1, 1],
          support,
        };
      },
    },
    (db, ref) => {
      if (ref.identifier === 'other') unrelatedReads++;
      const entry = db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.identifier, ref.identifier))
        .get();
      return (
        entry && {
          id: entry.id,
          kind: 'person',
          material: ['source-account:' + entry.id],
        }
      );
    },
  );
  f.db.transaction((tx) => {
    for (const name of ['peer', 'other'])
      f.records.account(
        tx,
        { ...identity(name), link: null, sourceVersion: version(1) },
        Date.now(),
      );
  });
  f.channel('A');
  f.channel('B');
  f.channel('Other');
  const a = f.write({ ...message('A', '1.000000'), author: identity('peer') });
  const b = f.write({ ...message('B', '2.000000'), author: identity('peer') });
  for (let i = 0; i < 24; i++)
    f.write({
      ...message('Other', `${500000 + 300_000 * i}.000000`),
      author: identity('other'),
    });
  f.jobs.start();
  try {
    await groupingIdle(f);
    expect(similarityStates(f)).toContain('pending_vectors');
    expect(pairWorks(f)).toEqual([]);
    unrelatedReads = 0;
    ready = true;
    f.db.transaction((tx) => {
      const part = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, a))
        .get()!;
      f.conversations.grouping!.vectorChanged(tx, part.id);
    });
    await vi.waitFor(() => expect(f.conversation(a)).toBe(f.conversation(b)), {
      timeout: 3500,
    });
    expect(unrelatedReads).toBe(0);
  } finally {
    await f.jobs.stop();
  }
});

test('split windows make bounded progress through sustained appends and retry only an edited window', async () => {
  const open = new Map<number, () => void>();
  const incremental: string[][] = [];
  let watching = false;
  const f = groupingFixture(
    scripted(async (_input, ids) => {
      if (watching) {
        incremental.push(ids);
        if (incremental.length <= 3)
          await new Promise<void>((resolve) =>
            open.set(incremental.length, resolve),
          );
      }
      return {
        segments: [{ messageIds: ids, outcome: 'Same ongoing outcome' }],
      };
    }),
  );
  f.db.transaction((tx) =>
    expect(
      f.config.putInTransaction(
        tx,
        'conversations',
        'promptSideChars',
        1500,
        Date.now(),
      ).ok,
    ).toBe(true),
  );
  f.channel('LONG');
  const draft = (n: number) => {
    const row = message('LONG', `${n}.000000`, n > 1 ? '1.000000' : undefined);
    return {
      ...row,
      markup: {
        ...row.markup!,
        text: 'Synthetic long update ' + 'x'.repeat(1500),
      },
    };
  };
  const history = Array.from({ length: 14 }, (_, i) => f.write(draft(i + 1)));
  const reviewed = () =>
    new Set(
      f.db
        .read((db) =>
          db.all<{ id: string }>(
            sql`SELECT message_id AS id FROM conversation_grouping_reviewed`,
          ),
        )
        .map(({ id }) => id),
    );
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
  f.jobs.start();
  try {
    await wait(() => expect(reviewed().size).toBe(history.length));
    await groupingIdle(f);
    watching = true;

    const fresh = Array.from({ length: 5 }, (_, i) => f.write(draft(i + 15)));
    await wait(() => expect(open.has(1)).toBe(true));
    expect(incremental[0]![0]).toBe(history.at(-1));
    expect(incremental[0]).toContain(fresh[0]);
    fresh.push(f.write(draft(20)));
    open.get(1)!();

    await wait(() => expect(open.has(2)).toBe(true));
    expect(reviewed().has(fresh[0]!)).toBe(true);
    const retried = incremental[1]!.at(-1)!;
    const ordinal = fresh.indexOf(retried);
    expect(ordinal).toBeGreaterThan(0);
    f.write(
      edits(draft(ordinal + 15), 'Edited in-flight window ' + 'y'.repeat(1500)),
    );
    fresh.push(f.write(draft(21)));
    open.get(2)!();

    await wait(() => expect(open.has(3)).toBe(true));
    expect(incremental[2]).toEqual(incremental[1]);
    fresh.push(f.write(draft(22)));
    open.get(3)!();

    await wait(() =>
      expect(reviewed().size).toBe(history.length + fresh.length),
    );
    await groupingIdle(f);
    expect(fresh.every((id) => reviewed().has(id))).toBe(true);
    expect(incremental.flat().filter((id) => history.includes(id))).toEqual([
      history.at(-1),
    ]);
    expect(incremental.length).toBeLessThanOrEqual(fresh.length + 1);
    expect(
      f.db.read((db) =>
        db
          .select()
          .from(groupingWork)
          .where(eq(groupingWork.kind, 'split'))
          .get(),
      ),
    ).toMatchObject({
      cursor: null,
      watermark: expect.arrayContaining([fresh.at(-1)]),
    });
  } finally {
    watching = false;
    for (const resolve of open.values()) resolve();
    await f.jobs.stop();
  }
}, 18_000);

test.each(['unrelated', 'related'] as const)(
  'the second full split check separates a %s tangent without a link',
  async (relation) => {
    const windows: string[][] = [];
    const f = groupingFixture(
      scripted((_prompt, ids) => {
        windows.push(ids);
        if (windows.length === 1)
          return { segments: [{ messageIds: ids, outcome: 'Rollout' }] };
        return {
          segments: [
            { messageIds: ids.slice(0, 5), outcome: 'Rollout' },
            {
              messageIds: ids.slice(5),
              outcome: 'Hiring',
              relation,
              supportingMessageIds: relation === 'related' ? [ids[5]] : [],
            },
          ],
        };
      }),
    );
    f.channel('A');
    const rollout = Array.from({ length: 5 }, (_, i) =>
      f.write(message('A', `${i + 1}.000000`)),
    );
    const saved = f.address(rollout[0]!);
    const original = f.conversation(rollout[0]!);
    f.jobs.start();
    try {
      await groupingIdle(f);
      expect(windows).toEqual([rollout]);
      expect(f.read(saved)).toMatchObject({
        row: { visibleMessageIds: rollout, links: [] },
      });

      const hiring = Array.from({ length: 5 }, (_, i) =>
        f.write(message('A', `${i + 6}.000000`)),
      );
      await groupingIdle(f);
      expect(windows).toEqual([rollout, [...rollout, ...hiring]]);
      expect(f.conversation(rollout[0]!)).toBe(original);
      expect(f.conversation(hiring[0]!)).not.toBe(original);
      expect(f.read(saved)).toMatchObject({
        row: { visibleMessageIds: rollout, links: [] },
      });
      expect(f.read(f.address(hiring[0]!))).toMatchObject({
        row: { visibleMessageIds: hiring, links: [] },
      });
    } finally {
      await f.jobs.stop();
    }
  },
);

test('an unsupported partial partition keeps its window pending until the evidence changes', async () => {
  let stage: 'seed' | 'reject' | 'resolve' = 'seed';
  let attempts = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      if (stage !== 'seed') attempts++;
      if (stage === 'reject')
        return {
          segments: [
            { messageIds: ids.slice(0, 1), outcome: 'Rollout' },
            {
              messageIds: ids.slice(1),
              outcome: 'Hiring',
              relation: 'related',
              supportingMessageIds: [ids[1]],
            },
          ],
        };
      return { segments: [{ messageIds: ids, outcome: 'Rollout' }] };
    }),
  );
  f.db.transaction((tx) =>
    expect(
      f.config.putInTransaction(
        tx,
        'conversations',
        'promptSideChars',
        1500,
        Date.now(),
      ).ok,
    ).toBe(true),
  );
  f.channel('LONG');
  const post = (n: number) => {
    const draft = message('LONG', `${n}.000000`);
    return {
      ...draft,
      markup: {
        ...draft.markup!,
        text: 'Synthetic update ' + 'x'.repeat(1500),
      },
    };
  };
  const history = Array.from({ length: 5 }, (_, i) => f.write(post(i + 1)));
  const saved = f.address(history[0]!);
  const reviewed = () =>
    f.db
      .read((db) =>
        db.all<{ id: string }>(
          sql`SELECT message_id AS id FROM conversation_grouping_reviewed`,
        ),
      )
      .map(({ id }) => id)
      .sort();
  f.jobs.start();
  try {
    await groupingIdle(f);
    expect(reviewed()).toEqual([...history].sort());

    stage = 'reject';
    const fresh = Array.from({ length: 5 }, (_, i) => f.write(post(i + 6)));
    await groupingIdle(f);
    expect(attempts).toBe(1);
    expect(reviewed()).toEqual([...history].sort());
    expect(f.read(saved)).toMatchObject({
      row: { visibleMessageIds: [...history, ...fresh], links: [] },
    });

    f.db.transaction((tx) => f.conversations.grouping!.seed(tx));
    await groupingIdle(f);
    expect(attempts).toBe(1);

    stage = 'resolve';
    f.write(edits(post(6), 'Edited boundary evidence ' + 'y'.repeat(1500)));
    await groupingIdle(f);
    expect(attempts).toBeGreaterThan(1);
    expect(reviewed()).toEqual([...history, ...fresh].sort());
  } finally {
    await f.jobs.stop();
  }
});

function model(
  script: (task: string, prompt: string) => unknown | Promise<unknown>,
): GeneratedOptions {
  return {
    priority: () => 0,
    async generate(_job, task, prompt, schema) {
      return {
        kind: 'result',
        value: schema.parse(await script(task, prompt)),
        provenance: {
          task,
          provider: 'scripted',
          model: 'test',
          profileId: task === summaryTask ? 'stronger' : 'fast',
          profileRevision: 1,
        },
      };
    },
  };
}
const shortOutput = {
  title: 'Rollout',
  state: 'Discussion continues',
  mover: [],
  outcome: null,
  progress: null,
};
const generatedSlots = (f: ReturnType<typeof fixture>, address: string) => {
  const result = f.db.transaction((tx) =>
    f.conversations.readInstallation(tx, address, true),
  );
  if (result.kind !== 'row') throw new Error('Expected a readable row');
  return result.row.properties as Record<string, unknown>;
};

test('a staged live cut releases targeted observers and generated jobs without an import event', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const generate = vi.fn((task: string) =>
    task === summaryTask ? { summary: 'Live synopsis' } : shortOutput,
  );
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model(generate),
    undefined,
    {},
  );
  const introduced = new Set<string>();
  const ready = new Set<string>();
  f.conversations.observeProjection('live-test', {
    reconcile(tx, changes) {
      for (const address of changes.changed) {
        expect(changes.deferRefresh).not.toBe(true);
        forbidReplay(tx);
        ready.add(address);
      }
    },
    admitNewMessages(tx, ids) {
      for (const id of ids) {
        expect(
          currentConversationMessage(
            tx.db,
            currentConversationBinding(tx.db)!,
            id,
          ),
        ).toMatchObject({ id, deleted: false });
        introduced.add(id);
      }
    },
    seed() {},
    wakeSource() {},
    project: () => ({}),
  });
  f.jobs.start();
  try {
    f.channel('LIVE');
    const id = f.write(message('LIVE', '1.000000'));
    const read = f.conversations.waitForLiveProjection(
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(100);
    await read;
    const address = f.address(id);
    expect(address).toBeDefined();
    expect(ready.has(address)).toBe(true);
    expect([...introduced]).toEqual([id]);
    expect(generate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generatedSlots(f, address).summary).toMatchObject({ state: 'set' });

    const tail = f.write(message('LIVE', '2.000000', '1.000000'));
    const checked = f.conversations.waitForLiveProjection(
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(100);
    await checked;
    expect([...introduced]).toEqual([id, tail]);
    expect(generatedSlots(f, address).summary).toMatchObject({ stale: true });
    activeHistory(f);
    writeHistory(f, message('LIVE', '3.000000', '1.000000'));
    // A bulk import must not inherit the live read barrier.
    await f.conversations.waitForLiveProjection(new AbortController().signal);
    expect(f.db.read((db) => viewerHead(db, viewer)?.position)).toBeLessThan(
      f.db.read(projectionLedgerHead),
    );
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('a live read waits for authorized replacement after a retained merge loses its only proof', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    { ...model(vi.fn()), modelConfigured: () => false },
    undefined,
    {},
  );
  const flush = async () => {
    const wait = f.conversations.waitForLiveProjection(
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(100);
    await wait;
  };
  f.jobs.start();
  try {
    for (const place of ['LEFT', 'RIGHT', 'WITNESS']) f.channel(place);
    const left = f.write(message('LEFT', '1.000000'));
    const right = f.write(message('RIGHT', '2.000000'));
    const proof = f.write(message('WITNESS', '3.000000'));
    await flush();
    const address = f.address(left);
    const a = f.conversation(left);
    const b = f.conversation(right);
    f.conversations.merge(
      [a, b],
      [{ left: a, right: b, bundles: f.proof(proof) }],
    );
    await flush();
    expect(f.read(address)).toMatchObject({
      kind: 'row',
      row: { visibleMessageIds: [left, right] },
    });
    f.access('WITNESS', false, 2);
    // Leak neither the old proof nor the reference from its old generation.
    expect(f.read(address)).toEqual({ kind: 'not_found' });
    await flush();
    expect(f.read(address)).toMatchObject({
      kind: 'row',
      row: { visibleMessageIds: [left], mergeExplanations: [] },
    });
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test.each([false, true])(
  'debounces ten stored messages per task with split burst = %s',
  async (split) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10_000);
    const calls = vi.fn((task: string) =>
      task === summaryTask ? { summary: 'Rollout synopsis' } : shortOutput,
    );
    const f = fixture(
      ':memory:',
      true,
      true,
      Date.now,
      undefined,
      undefined,
      undefined,
      model(calls),
    );
    f.jobs.start();
    try {
      f.channel('C1');
      let address: string | undefined;
      const ids: string[] = [];
      for (let n = 1; n <= 10; n++) {
        const id = f.write(
          message('C1', n + '.000001', n > 1 ? '1.000001' : undefined),
        );
        ids.push(id);
        address ??= f.address(id);
        await vi.advanceTimersByTimeAsync(
          split && n === 5 ? generatedTuning.pauseMs + 10 : 300,
        );
      }
      expect(calls).toHaveBeenCalledTimes(split ? 2 : 0);
      expect(generatedSlots(f, address!).summary).toMatchObject({
        state: split ? 'set' : 'pending',
        stale: split,
      });
      await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
      expect(
        calls.mock.calls.filter(([task]) => task === shortTask),
      ).toHaveLength(split ? 2 : 1);
      expect(
        calls.mock.calls.filter(([task]) => task === summaryTask),
      ).toHaveLength(split ? 2 : 1);
      const slots = generatedSlots(f, address!);
      expect(slots.summary).toMatchObject({
        state: 'set',
        stale: false,
        provenance: {
          messagesRead: ids.map((id) => ({ id, version: 1 })),
          profileId: 'stronger',
        },
      });
      for (const name of ['mover', 'outcome', 'progress'])
        expect(slots[name]).toMatchObject({
          state: 'empty',
          stale: false,
          provenance: { profileId: 'fast' },
        });
      expect(
        f.db.read((db) =>
          f.properties.searchText(db, 'synopsis', { itemKind: 'conversation' }),
        ),
      ).toEqual([{ itemKind: 'conversation', itemId: 'r-' + address }]);
    } finally {
      const stopped = f.jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stopped;
      vi.useRealTimers();
    }
  },
);

test('the cap admits a continuous burst; a held, authorized result commits stale without overlapping its successor', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  let releaseFirst!: () => void;
  let releaseSuccessor!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const successor = new Promise<void>((resolve) => {
    releaseSuccessor = resolve;
  });
  let summaryCalls = 0;
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model(async (task) => {
      if (task !== summaryTask) return shortOutput;
      if (++summaryCalls === 1) await first;
      else await successor;
      return { summary: 'Snapshot ' + summaryCalls };
    }),
  );
  f.jobs.start();
  try {
    f.channel('C1');
    const id = f.write(message('C1', '1.000001'));
    const address = f.address(id);
    for (let n = 2; n <= 13; n++) {
      await vi.advanceTimersByTimeAsync(49_000);
      f.write(message('C1', n + '.000001', '1.000001'));
    }
    expect(summaryCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(summaryCalls).toBe(1);
    f.write(message('C1', '14.000001', '1.000001'));
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(summaryCalls).toBe(1);
    releaseFirst();
    // Keep the replacement in its own held call long enough to observe the commit log.
    await vi.advanceTimersByTimeAsync(5);
    expect(summaryCalls).toBe(2);
    const commits = f.db.read((db) =>
      db.all<{ outcome: string }>(sql`
      SELECT a.outcome FROM job_attempts a JOIN jobs j ON a.job_id=j.id
      WHERE j.type='conversations.conversation-summary' ORDER BY a.job_id`),
    );
    expect(commits.map(({ outcome }) => outcome)).toContain('committed-stale');
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: true,
      value: 'Snapshot 1',
    });
    releaseSuccessor();
    await vi.advanceTimersByTimeAsync(5);
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: false,
      value: 'Snapshot 2',
    });
  } finally {
    releaseFirst();
    releaseSuccessor();
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('access loss clears all consumed results and search and fences an in-flight summary across regain', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  let release!: () => void;
  let holdNext = false;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prompts: string[] = [];
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model(async (task, prompt) => {
      prompts.push(prompt);
      const privateInput = prompt.includes('classified private text');
      if (task === summaryTask && holdNext) {
        holdNext = false;
        await held;
      }
      if (task === summaryTask && prompt.includes('unrelated marker'))
        return { summary: 'Independent synopsis' };
      if (task === summaryTask)
        return {
          summary: privateInput ? 'Classified synopsis' : 'Public synopsis',
        };
      return {
        ...shortOutput,
        outcome: privateInput ? 'Classified goal' : null,
      };
    }),
  );
  f.jobs.start();
  try {
    f.channel('PUBLIC');
    f.channel('PRIVATE', 'private-channel');
    f.channel('OTHER');
    const other = message('OTHER', '3.000001');
    const unrelatedAddress = f.address(
      f.write({
        ...other,
        markup: { ...other.markup!, text: 'unrelated marker' },
      }),
    );
    const visible = { ...message('PUBLIC', '1.000001') };
    const secret = message('PRIVATE', '2.000001');
    const a = f.write(visible);
    const b = f.write({
      ...secret,
      markup: { ...secret.markup!, text: 'classified private text' },
    });
    const address = f.address(a);
    const ai = f.conversation(a),
      bi = f.conversation(b);
    f.conversations.merge(
      [ai, bi],
      [{ left: ai, right: bi, bundles: f.proof(a) }],
    );
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    const initial = generatedSlots(f, address);
    expect(initial.summary).toMatchObject({ value: 'Classified synopsis' });
    expect(initial.outcome).toMatchObject({ value: 'Classified goal' });
    const search = (word: string) =>
      f.db.read((db) =>
        f.properties.searchText(db, word, { itemKind: 'conversation' }),
      );
    expect(search('Classified')).toHaveLength(1);
    const unrelated = generatedSlots(f, unrelatedAddress);

    holdNext = true;
    const revise = (version: string, text: string) =>
      f.write({
        ...secret,
        sourceVersion: { kind: 'edited', edited: version },
        markup: { ...secret.markup!, text },
      });
    revise('3.000001', 'classified private text revised');
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: true,
      value: 'Classified synopsis',
    });
    expect(search('Classified')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(holdNext).toBe(false);
    f.access('PRIVATE', false, 2);
    expect(generatedSlots(f, address).summary).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(generatedSlots(f, address).outcome).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(search('Classified')).toEqual([]);
    expect(generatedSlots(f, unrelatedAddress)).toEqual(unrelated);
    expect(search('Independent')).toEqual([
      { itemKind: 'conversation', itemId: 'r-' + unrelatedAddress },
    ]);
    const log = () =>
      f.db.read((db) =>
        db.all<{ data: string; withdrawal: number }>(sql`
      SELECT data, withdrawal FROM change_log WHERE kind='property.changed' AND subject_id=${'r-' + address}`),
      );
    expect(
      log().some(
        (row) => row.withdrawal && JSON.stringify(row.data).includes('summary'),
      ),
    ).toBe(true);
    expect(JSON.stringify(log())).not.toContain('Classified');
    f.access('PRIVATE', true, 3);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(generatedSlots(f, address).summary).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(search('Classified')).toEqual([]);

    f.access('PRIVATE', false, 4);
    const promptCount = prompts.length;
    revise('4.000001', 'classified private text that must never be sent');
    // The historical eligibility repair is a separate refresh turn now.
    await vi.advanceTimersByTimeAsync(251);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(prompts.slice(promptCount)).toHaveLength(2);
    expect(
      prompts
        .slice(promptCount)
        .every((prompt) => !prompt.includes('classified private text')),
    ).toBe(true);
    expect(generatedSlots(f, address).summary).toMatchObject({
      value: 'Public synopsis',
      stale: false,
      provenance: { messagesRead: [{ id: a, version: 1 }] },
    });
    expect(search('Public')).toHaveLength(1);
    revise('5.000001', 'classified private text again');
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(prompts.slice(promptCount)).toHaveLength(2);

    f.write({
      ...visible,
      sourceVersion: { kind: 'deleted' },
      markup: undefined,
    });
    expect(generatedSlots(f, address).summary).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(search('Public')).toEqual([]);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(prompts.slice(promptCount)).toHaveLength(2);
  } finally {
    release();
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('a continuing split keeps permitted stale results, does not copy them, and replaces set text with empty', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model((task, prompt) => {
      const joined = prompt.includes('secondary marker');
      return task === summaryTask
        ? { summary: joined ? 'Joint synopsis' : 'Single synopsis' }
        : { ...shortOutput, outcome: joined ? 'Enjoined goal' : null };
    }),
  );
  f.jobs.start();
  try {
    f.channel('MAIN');
    f.channel('SIDE');
    const a = f.write(message('MAIN', '1.000001'));
    const secondary = message('SIDE', '2.000001');
    const b = f.write({
      ...secondary,
      markup: { ...secondary.markup!, text: 'secondary marker' },
    });
    const address = f.address(a);
    const retired = f.address(b);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(generatedSlots(f, retired).summary).toMatchObject({ state: 'set' });
    const ai = f.conversation(a),
      bi = f.conversation(b);
    f.conversations.merge(
      [ai, bi],
      [{ left: ai, right: bi, bundles: f.proof(a) }],
    );
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: true,
      value: 'Single synopsis',
    });
    const search = (word: string) =>
      f.db.read((db) =>
        f.properties.searchText(db, word, { itemKind: 'conversation' }),
      );
    expect(search('Single')).not.toContainEqual({
      itemKind: 'conversation',
      itemId: 'r-' + retired,
    });
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: false,
      value: 'Joint synopsis',
    });

    f.conversations.split(ai, [b], f.proof(a));
    const next = f.address(b);
    expect(next).not.toBe(retired);
    expect(next).not.toBe(address);
    expect(generatedSlots(f, next).summary).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: true,
      value: 'Joint synopsis',
      provenance: {
        messagesRead: [
          { id: a, version: 1 },
          { id: b, version: 1 },
        ],
      },
    });
    expect(search('Enjoined')).toContainEqual({
      itemKind: 'conversation',
      itemId: 'r-' + address,
    });
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(generatedSlots(f, address).outcome).toMatchObject({
      state: 'empty',
      stale: false,
    });
    expect(search('Enjoined')).not.toContainEqual({
      itemKind: 'conversation',
      itemId: 'r-' + address,
    });
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('an edit outside coverage marks the old summary stale but leaves its exact support unchanged', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model((task) =>
      task === summaryTask ? { summary: 'Long summary' } : shortOutput,
    ),
  );
  f.jobs.start();
  try {
    f.channel('LONG');
    const records = Array.from({ length: 20 }, (_, i) => {
      const msg = message(
        'LONG',
        i + 1 + '.000001',
        i ? '1.000001' : undefined,
      );
      return {
        ...msg,
        markup: { ...msg.markup!, text: 'Support '.repeat(350) + i },
      };
    });
    const ids = records.map(f.write);
    const address = f.address(ids[0]!);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    const before = generatedSlots(f, address).summary as {
      provenance: { messagesRead: { id: string; version: number }[] };
    };
    const covered = before.provenance.messagesRead;
    const omitted = ids.findIndex((id) => !covered.some((m) => m.id === id));
    expect(omitted).toBeGreaterThan(0);
    const msg = records[omitted]!;
    f.write({
      ...msg,
      sourceVersion: { kind: 'edited', edited: '50.000001' },
      markup: { ...msg.markup!, text: 'More evidence '.repeat(250) },
    });
    expect(generatedSlots(f, address).summary).toMatchObject({
      state: 'set',
      stale: true,
      provenance: { messagesRead: covered },
    });
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test('generated provenance keeps proof-only witnesses internal but still withdraws on their access loss', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model((task) =>
      task === summaryTask ? { summary: 'Joined discussion' } : shortOutput,
    ),
  );
  f.jobs.start();
  try {
    f.channel('A');
    f.channel('B');
    f.channel('PROOF', 'private-channel');
    const a = f.write(message('A', '1.000001'));
    const b = f.write(message('B', '2.000001'));
    const witness = f.write(message('PROOF', '3.000001'));
    const fact = f.db.transaction((tx) => {
      f.records.evidence(tx, {
        sourceId: identity('PROOF').sourceId,
        subject: identity('work-item'),
        subjectKind: 'work-item',
        factKey: 'grouping-reference',
        visibility: { viewer, place: identity('PROOF') },
        sourceVersion: version(1),
        assertion: {
          state: 'asserted',
          value: { kind: 'grouping', identifier: 'join-proof' },
        },
      });
      return tx.db
        .select({ id: sourceEvidence.id })
        .from(sourceEvidence)
        .where(eq(sourceEvidence.factKey, 'grouping-reference'))
        .get()!.id;
    });
    const [left, right] = [f.conversation(a), f.conversation(b)];
    f.conversations.merge(
      [left, right],
      [
        {
          left,
          right,
          bundles: [
            [
              ...f.proof(witness)[0]!,
              ...f.proof(a, evidenceMaterial(fact))[0]!,
            ],
          ],
        },
      ],
    );
    const address = f.address(a);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    const value = f.db.read((db) =>
      f.properties.readValue(
        db,
        { itemKind: 'conversation', itemId: 'r-' + address },
        'summary',
      ),
    );
    expect(value.provenance?.support).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ materialRef: 'source-message:' + witness }),
        expect.objectContaining({ materialRef: evidenceMaterial(fact) }),
      ]),
    );
    const summary = generatedSlots(f, address).summary as {
      provenance: { support: { kind: string; id: string; version: number }[] };
    };
    expect(summary).toMatchObject({
      state: 'set',
      provenance: {
        messagesRead: [a, b].map((id) => ({ id, version: 1 })),
      },
    });
    expect(
      new Set(
        summary.provenance.support.filter(
          ({ kind }) => kind === 'message' || kind === 'evidence',
        ),
      ),
    ).toEqual(
      new Set([a, b].map((id) => ({ kind: 'message', id, version: 1 }))),
    );

    f.access('PROOF', false, 2);
    expect(
      f.db.transaction((tx) =>
        f.conversations.readInstallation(tx, address, true),
      ),
    ).toMatchObject({ kind: 'not_found' });
    await vi.advanceTimersByTimeAsync(251);
    expect(generatedSlots(f, address).summary).toEqual({
      state: 'pending',
      stale: false,
    });
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

test.each(['hold', 'expiry'] as const)(
  'a Slack %s keeps every saved slot and only wakes work that already exists',
  async (offline) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10_000);
    const calls = vi.fn((task: string) =>
      task === summaryTask ? { summary: 'Gate synopsis' } : shortOutput,
    );
    const f = fixture(
      ':memory:',
      true,
      true,
      Date.now,
      undefined,
      undefined,
      undefined,
      model(calls),
    );
    f.jobs.start();
    try {
      f.channel('C1');
      const first = message('C1', '1.000001');
      const address = f.address(f.write(first));
      await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
      const read = () =>
        f.db.transaction((tx) =>
          f.conversations.readInstallation(tx, address, true),
        );
      const search = () =>
        f.db.read((db) =>
          f.properties.searchText(db, 'Gate', { itemKind: 'conversation' }),
        );
      const jobs = () =>
        f.db.read((db) =>
          db.all<{ id: number; state: string; blocked_reason: string }>(sql`
        SELECT id, state, blocked_reason FROM jobs WHERE type IN
        ('conversations.conversation-properties', 'conversations.conversation-summary') ORDER BY id`),
        );
      const gate = (held = false) =>
        f.db.transaction((tx) => {
          const sourceId = identity('C1').sourceId;
          const wall = Date.now();
          const mono = Number(process.hrtime.bigint() / 1_000_000n);
          const patch = {
            held,
            opening: held ? null : wall,
            confirmed: held ? null : wall,
            confirmedMono: held ? null : mono,
          };
          tx.db
            .insert(slackLiveState)
            .values({
              sourceId,
              binding: 'synthetic-binding',
              connectionGeneration: 1,
              accessGeneration: 0,
              membershipFence: 0,
              stopped: false,
              ...patch,
            })
            .onConflictDoUpdate({ target: slackLiveState.sourceId, set: patch })
            .run();
          f.records.setSourceGate(
            tx,
            sourceId,
            held,
            patch.confirmed,
            patch.confirmedMono,
          );
        });
      gate();
      const saved = read();
      const originalJobs = jobs();
      const originalLog = f.db.changeLog.head();
      expect(saved).toMatchObject({
        row: {
          messages: [{ text: 'synthetic' }],
          properties: { summary: { state: 'set', stale: false } },
        },
      });
      const goOffline = async () => {
        if (offline === 'hold') gate(true);
        else await vi.advanceTimersByTimeAsync(20_001);
      };
      await goOffline();
      await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
      expect(read()).toEqual(saved);
      expect(search()).toHaveLength(1);
      gate();
      await vi.advanceTimersByTimeAsync(10);
      expect(read()).toEqual(saved);
      expect(jobs()).toEqual(originalJobs);
      expect(f.db.changeLog.head()).toBe(originalLog);
      expect(calls).toHaveBeenCalledTimes(2);

      await goOffline();
      f.write({
        ...first,
        sourceVersion: { kind: 'edited', edited: '2.000001' },
        markup: { ...first.markup!, text: 'edited while held' },
      });
      expect(read()).toMatchObject({
        row: {
          messages: [{ text: 'edited while held' }],
          properties: { summary: { state: 'set', stale: true } },
        },
      });
      await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
      const parked = jobs().slice(-2);
      expect(parked).toHaveLength(2);
      if (offline === 'expiry') {
        expect(parked.every(({ state }) => state === 'done')).toBe(true);
        expect(calls).toHaveBeenCalledTimes(4);
        gate();
        await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
        expect(calls).toHaveBeenCalledTimes(4);
        return;
      }
      expect(
        parked.every(
          ({ state, blocked_reason }) =>
            state === 'blocked' &&
            blocked_reason === 'conversation-source-held:test-source',
        ),
      ).toBe(true);
      expect(calls).toHaveBeenCalledTimes(2);
      gate();
      await vi.advanceTimersByTimeAsync(10);
      expect(
        jobs()
          .slice(-2)
          .map(({ id, state }) => ({ id, state })),
      ).toEqual(parked.map(({ id }) => ({ id, state: 'done' })));
      expect(calls).toHaveBeenCalledTimes(4);
      expect(read()).toMatchObject({
        row: { properties: { summary: { state: 'set', stale: false } } },
      });
    } finally {
      const stopped = f.jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stopped;
      vi.useRealTimers();
    }
  },
);

function activeHistory(
  f: ReturnType<typeof fixture>,
  sourceId = 'test-source',
) {
  f.db.transaction((tx) =>
    tx.db
      .insert(slackHistoryRuns)
      .values({
        id: 'cut-fixture',
        sourceId,
        from: 0,
        to: 10,
        depth: 30,
        phase: 'history',
        window: 0,
        windowTo: 10,
        discoveryComplete: true,
      })
      .run(),
  );
}
function writeHistory(
  f: ReturnType<typeof fixture>,
  row: z.input<typeof messageInput>,
) {
  return f.db.transaction((tx) => {
    f.records.markHistoryPage(tx);
    return f.records.message(tx, row, Date.now(), viewer).id;
  });
}

function forbidReplay(
  tx: Parameters<Parameters<ApplicationDatabase['transaction']>[0]>[0],
) {
  const { $client } = tx.db as typeof tx.db & {
    $client: { prepare(query: string): unknown };
  };
  const prepare = $client.prepare.bind($client);
  // Queries for the ledger sequence or the persisted action/frontier metadata
  // are allowed. Neither of the two reducer inputs may be read on this path.
  $client.prepare = (query) => {
    if (
      /^select .*"delta".*from "conversation_history"/i.test(query) ||
      /^select .*"(rows|basis)".*from "conversation_replay"/i.test(query)
    )
      throw new Error('Unexpected synchronous replay: ' + query);
    return prepare(query);
  };
}

test('ordinary history debt does not fence a certified other place or slide a cut deadline', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    {
      ...model(vi.fn()),
      modelConfigured: () => false,
    },
  );
  f.channel('KEEP');
  f.channel('HISTORY');
  const keep = f.write(message('KEEP', '1.000001'));
  const local = f.write(message('HISTORY', '1.000001'));
  const keepAddress = f.address(keep);
  const otherAddress = f.address(local);
  const structural = vi.fn();
  f.conversations.observeProjection('structural-fixture', {
    observeImportPrefix: true,
    reconcile: structural,
    admitNewMessages() {},
    project: () => ({}),
    wakeSource() {},
    seed() {},
  });
  const observed = () =>
    f.db.read((db) => db.select().from(conversationStructuralCheckpoint).get());
  const projected = () =>
    f.db.read((db) =>
      db.select().from(conversationProjectionGeneration).get()!,
    );
  const cut = () =>
    f.db.read((db) => db.select().from(conversationRefreshCuts).get());
  activeHistory(f);
  f.jobs.start();
  try {
    const before = projected().position;
    writeHistory(f, message('HISTORY', '2.000001', '1.000001'));
    const first = cut()!;
    expect(first).toMatchObject({ closeAt: 12_000, target: null });
    const beforeStructural = observed()?.through ?? 0;
    structural.mockClear();
    f.db.transaction((tx) => {
      forbidReplay(tx);
      expect(f.conversations.prepareProjection(tx, viewer)).toBe(false);
      expect(
        f.conversations.prepareActionScope(tx, viewer, {
          addresses: [keepAddress],
        }),
      ).toBe(true);
      expect(
        f.conversations.prepareActionScope(tx, viewer, {
          addresses: [otherAddress],
        }),
      ).toBe(false);
      expect(f.conversations.materializeViewRules(tx, keepAddress)).toBe(true);
      const binding = currentConversationBinding(tx.db)!;
      expect(
        currentConversationViewLookups(tx.db, binding).visible(keepAddress),
      ).toBe(true);
      expect(
        f.conversations.readInstallation(tx, keepAddress, true),
      ).toMatchObject({ kind: 'row' });
    });
    const scope = (address: string) =>
      f.db.transaction((tx) =>
        f.conversations.currentScope(tx, address, viewer),
      );
    expect(scope(keepAddress)).toMatchObject({
      kind: 'row',
      scope: { messageIds: [keep] },
    });
    expect(scope(otherAddress)).toEqual({ kind: 'catching_up' });
    expect(projected().position).toBe(before);
    await vi.advanceTimersByTimeAsync(1000);
    writeHistory(f, message('HISTORY', '3.000001', '1.000001'));
    expect(cut()).toMatchObject({ closeAt: first.closeAt, target: null });
    expect(cut()!.queuedThrough).toBeGreaterThan(first.queuedThrough);
    await vi.advanceTimersByTimeAsync(999);
    expect(projected().position).toBe(before);
    expect(observed()?.through ?? 0).toBe(beforeStructural);
    await vi.advanceTimersByTimeAsync(2);
    expect(projected().position).toBeGreaterThan(before);
    expect(scope(otherAddress)).toMatchObject({ kind: 'row' });
    expect(observed()).toMatchObject({
      consumer: 'structural-fixture',
      through: projected().position,
    });
    expect(structural).toHaveBeenCalledTimes(1);
    expect(cut()).toBeUndefined();
  } finally {
    const stop = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stop;
    vi.useRealTimers();
  }
});

test('a live own reply commits its obligation rather than replaying in the intake transaction', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    {
      ...model(vi.fn()),
      modelConfigured: () => false,
    },
  );
  const replies: string[] = [];
  f.conversations.observeProjection('reply-spy', {
    reconcile(_tx, changes) {
      for (const event of changes.acceptedMessages ?? [])
        if (event.live && event.replyContentChanged) replies.push(event.id);
    },
    project: () => ({}),
    admitNewMessages() {},
    seed() {},
    wakeSource() {},
  });
  f.channel('THREAD');
  f.write(message('THREAD', '1.000001'));
  replies.length = 0;
  activeHistory(f);
  const position = () =>
    f.db.read(
      (db) =>
        db.select().from(conversationProjectionGeneration).get()!.position,
    );
  const obligations = () =>
    f.db.read((db) => db.select().from(conversationLiveReplies).all());
  const reply = (at: string) =>
    f.db.transaction((tx) => {
      forbidReplay(tx);
      return f.records.message(
        tx,
        { ...message('THREAD', at, '1.000001'), author: identity(viewer) },
        Date.now(),
        viewer,
      ).id;
    });
  f.jobs.start();
  try {
    const before = position();
    const id = reply('2.000001');
    expect(obligations()).toMatchObject([{ messageId: id, viewer }]);
    expect(position()).toBe(before);
    expect(replies).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(position()).toBeGreaterThan(before);
    expect(obligations()).toEqual([]);
    expect(replies).toEqual([id]);
    reply('3.000001');
    f.access('THREAD', false, 100);
    await vi.advanceTimersByTimeAsync(20);
    expect(obligations()).toEqual([]);
    expect(replies).toEqual([id]);
  } finally {
    const stop = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stop;
    vi.useRealTimers();
  }
});

test.each(['blocked', 'paused', 'cancelled'] as const)(
  'a %s import releases committed model work without finishing history',
  async (stopReason) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10_000);
    const calls = vi.fn((task: string) =>
      task === summaryTask ? { summary: 'Stopped history' } : shortOutput,
    );
    const events: JobEvent[] = [];
    const f = fixture(
      ':memory:',
      true,
      true,
      Date.now,
      undefined,
      undefined,
      undefined,
      model(calls),
      undefined,
      { log: (event) => events.push(event) },
    );
    f.channel('HISTORY');
    activeHistory(f);
    writeHistory(f, message('HISTORY', '1.000001'));
    const claims = () =>
      events.filter(
        ({ event, type }) =>
          event === 'claim' && !!type && type.startsWith('conversations.'),
      );
    f.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).not.toHaveBeenCalled();
      f.db.transaction((tx) => {
        forbidReplay(tx);
        expect(f.conversations.prepareProjection(tx, viewer)).toBe(true);
        expect(f.conversations.prepareModelProjection(tx, viewer)).toBe(false);
      });
      const heldClaims = claims().length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).not.toHaveBeenCalled();
      expect(claims()).toHaveLength(heldClaims);
      f.db.transaction((tx) => {
        if (stopReason === 'blocked') {
          tx.db.update(slackHistoryRuns).set({ accessBlocked: true }).run();
          f.records.historyAccessBlocked(tx, 'test-source');
        } else {
          tx.db
            .update(slackHistoryRuns)
            .set({ admission: stopReason, admissionRevision: 1 })
            .run();
          f.records.historyAdmissionStopped(tx, 'test-source');
        }
      });
      await vi.advanceTimersByTimeAsync(2_001 + generatedTuning.pauseMs + 10);
      expect(calls).toHaveBeenCalledTimes(2);
      expect(
        f.db.read((db) => db.select().from(slackHistoryRuns).get()!.phase),
      ).toBe('history');
      expect(
        f.db.read((db) => db.select().from(conversationModelBacklog).all()),
      ).toEqual([]);
      const through = claims().length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(claims()).toHaveLength(through);
      expect(calls).toHaveBeenCalledTimes(2);
    } finally {
      const stop = f.jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stop;
      vi.useRealTimers();
    }
  },
);

test('a paused cut resumes model drain after its last committed consumer', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const dir = mkdtempSync(join(tmpdir(), 'conversation-model-cursors-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const options = { ...model(vi.fn()), modelConfigured: () => false };
  const names = Array.from(
    { length: 40 },
    (_, index) => 'reader-' + String(index).padStart(2, '0'),
  );
  const open = (install: boolean) =>
    fixture(
      path,
      install,
      true,
      Date.now,
      undefined,
      undefined,
      undefined,
      options,
    );
  const installObservers = (f: ReturnType<typeof fixture>, fail: boolean) => {
    for (const name of names)
      f.conversations.observeProjection(name, {
        reconcile() {},
        reconcileModel(tx, { changed }) {
          if (!changed.size) return;
          if (fail && name === 'reader-35')
            throw new Error('Fixture model observer failed');
          tx.db.run(
            sql`INSERT INTO test_model_observers(name) VALUES (${name})`,
          );
        },
        admitNewMessages() {},
        seed() {},
        wakeSource() {},
        project: () => ({}),
      });
  };
  const observed = (f: ReturnType<typeof fixture>) =>
    f.db.read((db) =>
      db
        .all<{ name: string }>(
          sql`SELECT name FROM test_model_observers ORDER BY name`,
        )
        .map(({ name }) => name),
    );
  const first = open(true);
  const stop = async (f: ReturnType<typeof fixture>) => {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
  };
  try {
    first.db.transaction((tx) =>
      tx.db.run(sql`CREATE TABLE test_model_observers(name TEXT PRIMARY KEY)`),
    );
    first.channel('HISTORY');
    activeHistory(first);
    writeHistory(first, message('HISTORY', '1.000001'));
    installObservers(first, true);
    first.jobs.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(observed(first)).toEqual([]);
    first.db.transaction((tx) => {
      tx.db
        .update(slackHistoryRuns)
        .set({ admission: 'paused', admissionRevision: 1 })
        .run();
      first.records.historyAdmissionStopped(tx, 'test-source');
    });
    await vi.advanceTimersByTimeAsync(2_500);
    const prefix = observed(first);
    expect(prefix.length).toBeGreaterThan(0);
    expect(prefix.length).toBeLessThan(names.length);
    expect(prefix).toEqual(names.slice(0, prefix.length));
    expect(
      first.db.read(
        (db) => db.select().from(conversationModelBacklog).get()?.consumerAfter,
      ),
    ).toBe(prefix.at(-1));
    await stop(first);
    cleanup.pop()!();
    const restarted = open(false);
    installObservers(restarted, false);
    restarted.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(observed(restarted)).toEqual(names);
      expect(
        restarted.db.read((db) =>
          db.select().from(conversationModelBacklog).all(),
        ),
      ).toEqual([]);
    } finally {
      await stop(restarted);
    }
  } finally {
    await stop(first);
    vi.useRealTimers();
  }
});

test('history pages can publish a Browse prefix but defer generation to the quiet refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const calls = vi.fn((task: string) =>
    task === summaryTask ? { summary: 'Imported synopsis' } : shortOutput,
  );
  const f = fixture(
    ':memory:',
    true,
    true,
    Date.now,
    undefined,
    undefined,
    undefined,
    model(calls),
  );
  f.jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(1);
    f.channel('HISTORY');
    await vi.advanceTimersByTimeAsync(251);
    const first = message('HISTORY', '1.000001');
    f.db.transaction((tx) =>
      tx.db
        .insert(slackHistoryRuns)
        .values({
          id: 'synthetic-history',
          sourceId: first.sourceId,
          from: 0,
          to: 10,
          depth: 30,
          phase: 'history',
          window: 0,
          windowTo: 10,
          discoveryComplete: true,
        })
        .run(),
    );
    const readJobs = () =>
      f.db.read(
        (db) =>
          db.all<{ n: number }>(
            sql`SELECT count(*) AS n FROM jobs WHERE type IN ('conversations.conversation-properties','conversations.conversation-summary')`,
          )[0]!.n,
      );
    const projectedRows = () =>
      f.db.read((db) => db.select().from(conversationProjectedRows).all());
    const id = f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      const { id } = f.records.message(tx, first, Date.now(), viewer);
      for (let i = 2; i <= 10; i++)
        f.records.message(
          tx,
          message('HISTORY', i + '.000001', '1.000001'),
          Date.now(),
          viewer,
        );
      return id;
    });
    expect(readJobs()).toBe(0);
    expect(projectedRows()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(251);
    f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      f.records.message(
        tx,
        message('HISTORY', '11.000001', '1.000001'),
        Date.now(),
        viewer,
      );
    });
    await vi.advanceTimersByTimeAsync(251);
    expect(projectedRows()).toHaveLength(1);
    expect(readJobs()).toBe(0);
    expect(
      f.db.read((db) =>
        db.all<{ state: string }>(
          sql`SELECT state FROM jobs WHERE type = 'conversations.refresh' AND state IN ('pending','running','blocked')`,
        ),
      ),
    ).toEqual([{ state: 'pending' }]);
    f.db.transaction((tx) => {
      tx.db.update(slackHistoryRuns).set({ phase: 'done' }).run();
      f.records.historyFinished(tx);
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(projectedRows()).toHaveLength(1);
    expect(readJobs()).toBe(2);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(calls).toHaveBeenCalledTimes(2);

    const address = projectedRows()[0]!.address;
    const scope = () =>
      f.db.transaction((tx) =>
        f.conversations.currentScope(tx, address, viewer),
      );
    expect(scope()).toMatchObject({
      kind: 'row',
      scope: { address, messageIds: expect.arrayContaining([id]) },
    });
    f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      f.records.message(
        tx,
        {
          ...first,
          sourceVersion: { kind: 'edited', edited: '11.000001' },
          markup: { ...first.markup!, text: 'Edited historical input' },
        },
        Date.now(),
        viewer,
      );
    });
    expect(readJobs()).toBe(2);
    const marker = () =>
      f.db.read(
        (db) =>
          db.select().from(conversationProjectionGeneration).get()!.position,
      );
    const before = marker();
    expect(scope()).toEqual({ kind: 'catching_up' });
    expect(
      f.db.transaction((tx) =>
        f.conversations.currentScope(tx, address, viewer, 'read'),
      ),
    ).toMatchObject({
      kind: 'row',
      scope: { address, messageIds: expect.arrayContaining([id]) },
    });
    expect(f.read(address)).toMatchObject({
      kind: 'row',
      row: { visibleMessageIds: expect.arrayContaining([id]) },
    });
    expect(marker()).toBe(before);
    await vi.advanceTimersByTimeAsync(251);
    expect(marker()).toBeGreaterThan(before);
    expect(scope()).toMatchObject({ kind: 'row', scope: { address } });
    expect(readJobs()).toBe(4);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(calls).toHaveBeenCalledTimes(4);
    expect(generatedSlots(f, address).summary).toMatchObject({
      state: 'set',
      stale: false,
      provenance: {
        messagesRead: expect.arrayContaining([{ id, version: 2 }]),
      },
    });
    f.access('HISTORY', false, 100);
    const afterRevocation = marker();
    expect(f.read(address)).toEqual({ kind: 'not_found' });
    expect(marker()).toBe(afterRevocation);
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});
