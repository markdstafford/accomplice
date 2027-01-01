import {
  blocked,
  Jobs,
  modelInputKey,
  modelInputWait,
  type JobEvent,
} from '@accomplice/jobs';
import { Properties, readMaterialEvidence } from '@accomplice/properties';
import {
  CommonRecords,
  ensureSourceIdentity,
  registerSourceChanges,
  initialHealth,
  writeSlackConnection,
  writeSourceHealth,
  sourceMessages,
  sourceMessageBodies,
  sourcePlaceAccess,
  sourceAccounts,
  slackLiveState,
  slackHistoryRuns,
  sourceEvidence,
  evidenceMaterial,
  type messageInput,
  type MessageWriteInput,
  type RecordIdentity,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { eq, sql } from 'drizzle-orm';
import { copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { z } from 'zod';
import {
  Conversations,
  currentConversationBinding,
  conversationLeadBlocks,
  currentConversationMessage,
  currentConversationPlace,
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
  conversationMembership,
  conversationUnits,
  conversationHistoryMembers,
  conversationNeighborhoods,
  browseRoutingEntries,
  conversations as sharedConversations,
  conversationPropertyRows,
} from './schema/conversations.js';
import { grouped } from './units/partition.js';
import { componentOf } from './identity/grouping.js';
import { aiGroupingChannels, aiOrderClock } from './schema/ai-order.js';
import * as partitioning from './units/partition.js';
import * as extension from './units/extension.js';
import * as groupingInputs from './grouping/inputs.js';
import { groupingDirtyUnits } from './schema/grouping.js';
import { conversationIntroductionPosition } from './visibility/read-port.js';
import { conversationEvents } from './identity/storage.js';
import { readTuning } from './tuning.js';
import {
  groupingSupport,
  groupingWork,
  groupingAfterOutcome,
  groupingJudgments,
  groupingParts,
} from './schema/grouping.js';
import { project } from './visibility/replay.js';
import { workKey } from './candidates/signals.js';
import type { VectorPair } from './grouping/ports.js';
import type { AuthorLookup } from './visibility/properties.js';
import type { GeneratedOptions } from './generated/jobs.js';
import { shortTask } from './generated/definitions.js';
import { generatedTuning } from './tuning.js';

const viewer = 'U1';
const version = (sequence: number) => ({ kind: 'snapshot', sequence }) as const;
const identity = (identifier: string): RecordIdentity => ({
  sourceId: 'test-source',
  identifier,
});
const now = () => 1_000_000;
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture(
  file: string | { path: string; through: number } = ':memory:',
  bind = true,
  startFormation = true,
  clock = now,
  judge?: GroupingJudge,
  vectors?: GroupingVectors,
  authors: AuthorLookup = () => undefined,
  generated?: GeneratedOptions,
  rebuild?: {
    options?: ConstructorParameters<typeof Jobs>[1];
    trace?: ConstructorParameters<typeof Conversations>[9];
    beforeWrite?: () => () => void;
  },
) {
  const db = new ApplicationDatabase(
    typeof file === 'string' ? file : file.path,
    Date.now,
    rebuild?.beforeWrite ? { beforeWrite: rebuild.beforeWrite } : {},
  );
  db.migrate(undefined, typeof file === 'string' ? undefined : file.through);
  registerSourceChanges(db);
  cleanup.push(() => db.close());
  const jobs = new Jobs(
    db,
    rebuild?.options ??
      (generated
        ? {
            clock: {
              now: () => Date.now(),
              timer(ms, fn) {
                const handle = setTimeout(fn, ms);
                return () => clearTimeout(handle);
              },
            },
          }
        : {}),
  );
  const properties = new Properties(db, jobs, {
    onMaterialLost: (tx, refs) => conversations?.ruleMaterialLost(tx, refs),
  });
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
        rebuild?.trace,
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
  function writeStored(
    tx: DatabaseTransaction,
    row: z.input<typeof messageInput>,
    normalized?: MessageWriteInput['body'] | null,
  ) {
    const body =
      normalized === null
        ? undefined
        : (normalized ?? {
            original: {},
            normalize: (input: { text?: string }) => ({
              markdown: input.text ?? '',
              context: {},
              translation: { occurrences: [] },
            }),
          });
    return records.message(
      tx,
      { ...row, ...(body && { body }) },
      clock(),
      viewer,
    );
  }
  function write(
    row: z.input<typeof messageInput>,
    normalized?: MessageWriteInput['body'] | null,
  ) {
    return db.transaction((tx) => writeStored(tx, row, normalized)).id;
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
    writeStored,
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

const longRunJudge: GroupingJudge = async () => {
  throw new Error('The intake fixture must not dispatch models');
};

test.each(['newest', 'oldest'] as const)(
  'bounded %s-first placement and grouping wake, with proportional checkpointed bytes',
  (order) => {
    const dir = mkdtempSync(join(tmpdir(), 'conversation-extension-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const partition = vi.spyOn(partitioning, 'partition');
    const unitParts = vi.spyOn(groupingInputs, 'unitParts');
    const owner = vi.spyOn(extension, 'closedUncutOwner');
    const size = (count: number) => {
      const path = join(dir, `${count}.sqlite`);
      const f = fixture(path, true, true, now, longRunJudge);
      f.channel('GROW');
      partition.mockClear();
      unitParts.mockClear();
      owner.mockClear();
      let unit: string | undefined;
      for (let i = 0; i < count; i++) {
        const offset = order === 'newest' ? count - i : i + 1;
        const input = message('GROW', `${offset * 60}.000000`);
        const id = f.db.transaction((tx) => {
          f.records.markHistoryPage(tx);
          return f.writeStored(tx, input);
        }).id;
        const member = f.db.read((db) =>
          db
            .select()
            .from(conversationMembership)
            .where(eq(conversationMembership.messageId, id))
            .get()!,
        );
        unit ??= member.unitId;
        expect(member.unitId).toBe(unit);
      }
      expect(partition).toHaveBeenCalledTimes(count ? 1 : 0);
      expect(unitParts).toHaveBeenCalledTimes(count ? 1 : 0);
      expect(owner).toHaveBeenCalledTimes(Math.max(0, count - 1));
      expect(owner.mock.results.map(({ value }) => typeof value)).toEqual(
        Array(Math.max(0, count - 1)).fill('string'),
      );
      f.db.read((db) => {
        const history = db.select().from(conversationHistoryMembers).all();
        expect(history).toHaveLength(count);
        expect(
          history.every(
            (row) =>
              row.beforeConversation === null &&
              row.beforeUnit === null &&
              row.afterUnit === unit,
          ),
        ).toBe(true);
        expect(db.select().from(conversationUnits).all()).toHaveLength(
          count ? 1 : 0,
        );
        expect(db.select().from(conversationMembership).all()).toHaveLength(
          count,
        );
        expect(db.select().from(groupingDirtyUnits).all()).toEqual(
          unit ? [{ unit }] : [],
        );
        if (!unit) return;
        const probes = extension.extensionProbes(
          unit,
          history[0]!.afterConversation,
        );
        const ranges = [
          'part>?',
          'conversation_id<?',
          'conversation_id>?',
          'unit_id<?',
          'unit_id>?',
        ];
        for (const [i, probe] of probes.entries()) {
          const plan = db.all<{ detail: string }>(
            sql`EXPLAIN QUERY PLAN ${probe}`,
          );
          expect(plan).toHaveLength(1);
          expect(plan[0]!.detail).toContain(
            'SEARCH conversation_membership USING COVERING INDEX',
          );
          expect(plan[0]!.detail).toContain(ranges[i]);
        }
      });
      f.db.close(); // Checkpoint the last connection before measuring.
      return statSync(path).size;
    };
    const empty = size(0);
    const small = size(64) - empty;
    const large = size(256) - empty;
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThanOrEqual(4 * small + 64 * 4096);
  },
);

function placementSnapshot(f: ReturnType<typeof fixture>) {
  return f.db.read((db) => {
    const ids = new Map(
      db
        .select()
        .from(sourceMessages)
        .all()
        .map(({ id, identifier }) => [id, identifier]),
    );
    const owners = new Map(
      db
        .select()
        .from(sharedConversations)
        .all()
        .map(({ id, creationOrder }) => [id, creationOrder]),
    );
    const units = db
      .select()
      .from(conversationUnits)
      .orderBy(conversationUnits.key)
      .all();
    const keys = new Map(units.map(({ id, key }) => [id, key]));
    return {
      units: units.map(({ key, kind, start, end, startMs, endMs }) => ({
        key,
        kind,
        start,
        end,
        startMs,
        endMs,
      })),
      members: db
        .select()
        .from(conversationMembership)
        .all()
        .map((m) => [
          ids.get(m.messageId),
          keys.get(m.unitId),
          owners.get(m.conversationId),
          m.part,
        ])
        .sort(),
      lineage: db
        .select()
        .from(sharedConversations)
        .orderBy(sharedConversations.creationOrder)
        .all()
        .map((r) => [
          r.creation,
          r.retired,
          owners.get(r.mergedInto ?? ''),
          owners.get(r.splitFrom ?? ''),
        ]),
      history: db
        .select()
        .from(conversationHistoryMembers)
        .all()
        .map((r) => [
          r.sequence,
          ids.get(r.messageId),
          owners.get(r.beforeConversation ?? ''),
          owners.get(r.afterConversation),
        ])
        .sort(),
      facts: db
        .select()
        .from(conversationHistory)
        .orderBy(conversationHistory.sequence)
        .all()
        .map((op) => ({
          kind: op.kind,
          reason: op.reason,
          affected: op.affected.map((id) => owners.get(id)).sort(),
          delta: {
            ...op.delta,
            ...(op.delta.facts && {
              facts: op.delta.facts.map(({ id, ...fact }) => ({
                ...fact,
                id: ids.get(id),
              })),
            }),
          },
        })),
      dirty: db
        .select()
        .from(groupingDirtyUnits)
        .all()
        .flatMap(({ unit }) =>
          keys.has(unit) ? [keys.get(unit)] : ['removed'],
        )
        .sort(),
    };
  });
}

test.each([17, 8128])(
  'indexed placement agrees with full placement after each input (seed %i)',
  (seed) => {
    const fast = fixture(':memory:', true, true, now, longRunJudge);
    const full = fixture(':memory:', true, true, now, longRunJudge);
    const prove = extension.closedUncutOwner;
    const probe = vi.spyOn(extension, 'closedUncutOwner');
    const partition = vi.spyOn(partitioning, 'partition');
    let state = seed;
    let extensions = 0;
    let fallbacks = 0;
    for (const [place, kind, gap] of [
      ['CHAN', 'channel', 2700],
      ['DIRECT', 'dm', 14400],
    ] as const) {
      for (const f of [fast, full]) f.channel(place, kind);
      const first = 10 * gap;
      const tick = (value: number) => `${value}.000000`;
      const make = (value: number) => message(place, tick(value));
      const inputs = [
        make(first),
        make(first + gap),
        make(first - gap),
        make(first - gap + 1),
        { ...make(first + gap), identifier: place + '/tie' },
        message(place, `${first + 2 * gap}.000000000001`),
        make(first + gap + 10), // bridges the just-over-gap unit
        message(place, tick(first + 6 * gap + 1), tick(first + 6 * gap)),
        make(first + 6 * gap),
        message(place, tick(first + 2), tick(first + gap)),
        {
          ...make(first),
          sourceVersion: { kind: 'original' as const, observation: 2 },
          markup: { text: 'edited', mentions: [], links: [], references: [] },
        },
        {
          ...make(first),
          sourceVersion: { kind: 'deleted' as const },
          markup: undefined,
        },
      ];
      let low = first - 2 * gap;
      let high = first + 7 * gap;
      for (let i = 0; i < 12; i++) {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        inputs.push(make((state >>> 16) & 1 ? ++high : --low));
      }
      for (const [i, input] of inputs.entries()) {
        probe.mockImplementation(prove);
        partition.mockClear();
        fast.write(input);
        if (partition.mock.calls.length) fallbacks++;
        else extensions++;
        probe.mockReturnValue(undefined);
        full.write(input);
        expect(
          placementSnapshot(fast),
          `seed ${seed}, ${place}, input ${i}`,
        ).toEqual(placementSnapshot(full));
      }
    }
    expect(extensions).toBeGreaterThan(5);
    expect(fallbacks).toBeGreaterThan(5);
  },
);

test('ordinary growth leaves other rows alone, but losing a place revokes its dependent rows', () => {
  for (const enabled of [true, false]) {
    const f = fixture();
    const proof = vi.spyOn(extension, 'closedUncutOwner');
    if (!enabled) proof.mockReturnValue(undefined);
    for (const place of ['GROW', 'UNRELATED', 'OTHER', 'HIDDEN'])
      f.channel(place);
    const placed = f.write(message('GROW', '100.000000'));
    const unrelated = f.write(message('UNRELATED', '100.000000'));
    const placePeer = f.write(message('GROW', '4000.000000'));
    const other = f.write(message('OTHER', '100.000000'));
    const hidden = f.write(message('HIDDEN', '100.000000'));
    // This separate joined row uses the extended place as a hidden proof
    // input, not as a visible member. Ordinary growth must not invalidate it.
    f.conversations.merge(
      [f.conversation(other), f.conversation(hidden)],
      [
        {
          left: f.conversation(other),
          right: f.conversation(hidden),
          bundles: f.proof(placed),
        },
      ],
    );
    f.access('HIDDEN', false, 2);
    const addresses = [placed, unrelated, other, placePeer].map(f.address);
    for (const address of addresses) expect(f.read(address).kind).toBe('row');
    const dirty = () =>
      f.db.read((db) =>
        db
          .select()
          .from(conversationPropertyRows)
          .all()
          .filter((row) => row.dirty)
          .map((row) => row.itemId)
          .sort(),
      );
    // Other cached rows may be dirty from setup; compare these known rows.
    const ids = addresses.map((address) => 'r-' + address);
    expect(dirty().filter((id) => ids.includes(id))).toEqual([]);
    f.write(message('GROW', '101.000000'));
    expect(dirty().filter((id) => ids.includes(id))).toEqual([]);
    expect(f.read(addresses[0]!).kind).toBe('row');
    f.access('GROW', false, 2);
    expect(dirty().filter((id) => ids.includes(id))).toEqual(
      [ids[0], ids[2], ids[3]].sort(),
    );
    expect(f.read(addresses[0]!).kind).toBe('not_found');
    proof.mockRestore();
  }
});

test('a retained unit wakes the old anchor on append and refresh retires it on prepend', () => {
  const f = fixture(':memory:', true, true, now, longRunJudge);
  f.channel('ANCHOR');
  const anchor = f.write(message('ANCHOR', '100.000000'));
  const unit = f.db.read((db) => db.select().from(conversationUnits).get()!.id);
  const refresh = () =>
    f.db.transaction((tx) =>
      f.conversations.grouping!.unitsChanged(tx, [unit], false, false),
    );
  const part = () => f.db.read((db) => db.select().from(groupingParts).all());
  refresh();
  const original = groupingInputs.partId(unit, anchor);
  expect(part()).toMatchObject([{ id: original, anchor, unit }]);
  const operands = { kind: 'pair', parts: [original, 'peer-part'] } as const;
  f.db.transaction((tx) => {
    tx.db
      .insert(groupingWork)
      .values({
        key: 'anchored-pair',
        kind: 'pair',
        operands: { ...operands, parts: [...operands.parts] },
        generation: 0,
        state: 'none',
        raw: [],
        admitted: [],
        guards: [],
      })
      .run();
    tx.db
      .insert(groupingSupport)
      .values({
        key: 'anchored-pair',
        role: 'input',
        ref: groupingInputs.partRef(original),
      })
      .run();
  });
  const enqueue = vi.spyOn(f.jobs, 'enqueue');
  f.write(message('ANCHOR', '101.000000'));
  expect(
    enqueue.mock.calls
      .filter(([, job]) => job.type === 'conversations.grouping.judge')
      .map(([, job]) => job.payload),
  ).toEqual([operands]);
  refresh();
  expect(part()).toMatchObject([{ id: original, anchor, unit }]);
  const earlier = f.write(message('ANCHOR', '99.000000'));
  expect(part()).toMatchObject([{ id: original, anchor, unit }]);
  refresh();
  expect(part()).toMatchObject([
    { id: groupingInputs.partId(unit, earlier), anchor: earlier, unit },
  ]);
});

test('a matching retained thread key blocks a DM segment extension', () => {
  const f = fixture();
  f.channel('DIRECT', 'dm');
  const anchor = f.write(message('DIRECT', '100.000000'));
  // DM partitioning never creates threads. Seed the competing persisted key
  // directly to exercise the guard independently of the tuning/reflow gate.
  f.db.transaction((tx) => {
    const segment = tx.db.select().from(conversationUnits).get()!;
    tx.db
      .insert(conversationUnits)
      .values({
        ...segment,
        id: 'retained-thread',
        kind: 'thread',
        key: 'DIRECT/101.000000',
      })
      .run();
  });
  const partition = vi.spyOn(partitioning, 'partition');
  const proof = vi.spyOn(extension, 'closedUncutOwner');
  const reply = f.write(message('DIRECT', '101.000000'));
  expect(partition).toHaveBeenCalledTimes(1);
  expect(proof).not.toHaveBeenCalled();
  expect(f.conversation(reply)).toBe(f.conversation(anchor));
});

test('cross-unit owners, explicit cuts and stale revisions take full placement', () => {
  const f = fixture();
  for (const place of ['LOCAL', 'EXTERNAL', 'CUT', 'STALE']) f.channel(place);
  const local = f.write(message('LOCAL', '100.000000'));
  const external = f.write(message('EXTERNAL', '101.000000'));
  const first = f.write(message('CUT', '100.000000'));
  const second = f.write(message('CUT', '101.000000'));
  f.write(message('STALE', '100.000000'));
  const left = f.conversation(local);
  const right = f.conversation(external);
  f.conversations.merge(
    [left, right],
    [{ left, right, bundles: f.proof(local) }],
  );
  f.conversations.split(f.conversation(first), [second], f.proof(first));
  f.db.transaction((tx) =>
    tx.db
      .update(conversationNeighborhoods)
      .set({ revision: 1 })
      .where(eq(conversationNeighborhoods.placeId, 'STALE'))
      .run(),
  );
  const proof = vi.spyOn(extension, 'closedUncutOwner');
  const full = vi.spyOn(partitioning, 'partition');
  for (const place of ['LOCAL', 'CUT', 'STALE']) {
    full.mockClear();
    proof.mockClear();
    f.write(message(place, '102.000000'));
    expect(full).toHaveBeenCalledTimes(1);
    if (place === 'STALE') expect(proof).not.toHaveBeenCalled();
    else {
      expect(proof).toHaveBeenCalledTimes(1);
      expect(proof.mock.results[0]?.value).toBeUndefined();
    }
  }
});

test('index-only upgrade retains mixed-format introduction, commit time and growth answers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-history-upgrade-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const old = fixture({ path, through: 43 });
  old.channel('OLD');
  const proof = vi
    .spyOn(extension, 'closedUncutOwner')
    .mockReturnValue(undefined);
  const first = old.write(message('OLD', '100.000000'));
  const second = old.write(message('OLD', '101.000000'));
  // Reproduce the old writer's redundant unchanged-member audit entry.
  old.db.transaction((tx) => {
    const [a, b] = tx.db
      .select()
      .from(conversationHistoryMembers)
      .orderBy(conversationHistoryMembers.sequence)
      .all();
    tx.db
      .insert(conversationHistoryMembers)
      .values({
        ...a!,
        sequence: b!.sequence,
        beforeUnit: a!.afterUnit,
        beforeConversation: a!.afterConversation,
      })
      .run();
  });
  const oldAddress = old.address(first);
  const kept = old.conversation(first);
  old.conversations.split(kept, [second], old.proof(first));
  expect(old.conversation(first)).toBe(kept);
  expect(old.conversation(second)).not.toBe(kept);
  const growth = vi.fn();
  old.db.transaction((tx) => project(tx, viewer, growth));
  expect(growth).toHaveBeenCalled();
  expect(growth.mock.lastCall?.[5]).toEqual([]); // A split move is not growth.
  const answers = (f: ReturnType<typeof fixture>) =>
    f.db.read((db) => ({
      introductions: [first, second].map((id) =>
        conversationIntroductionPosition(db, id),
      ),
      commit: f.conversations.latestSourceCommit(db, [first, second]),
      members: db.select().from(conversationHistoryMembers).all(),
    }));
  const expected = answers(old);
  expect(expected.members).toHaveLength(4);
  expect(
    expected.members.filter(
      (r) =>
        r.beforeConversation !== null &&
        r.beforeConversation !== r.afterConversation,
    ),
  ).toHaveLength(1);
  old.db.close();

  proof.mockRestore();
  const upgraded = fixture(path, false);
  expect(answers(upgraded)).toEqual(expected);
  expect(upgraded.read(oldAddress).kind).toBe('row');
  const newId = upgraded.write(message('OLD', '102.000000'));
  const fresh = answers(upgraded);
  expect(fresh.introductions).toEqual(expected.introductions);
  expect(fresh.commit).toBe(expected.commit);
  expect(fresh.members.slice(0, 4)).toEqual(expected.members);
  const introduction = upgraded.db.read((db) =>
    conversationIntroductionPosition(db, newId),
  );
  expect(introduction).toBeGreaterThan(
    Math.max(...expected.introductions.map((i) => i!)),
  );
  growth.mockClear();
  upgraded.db.transaction((tx) => project(tx, viewer, growth));
  expect(growth.mock.lastCall?.[5]).toMatchObject([{ messageId: newId }]);
});

test('resume a committed history page, retry it, and roll back a proven prepend atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-history-resume-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const page = (f: ReturnType<typeof fixture>, times: string[]) =>
    f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      return times.map((time) => f.writeStored(tx, message('IMPORT', time)).id);
    });
  const before = fixture(path, true, true, now, longRunJudge);
  before.channel('IMPORT');
  const [known] = page(before, ['240.000000', '180.000000']);
  const address = before.address(known!);
  const identityId = before.conversation(known!);
  before.db.close();

  const resumed = fixture(path, false, true, now, longRunJudge);
  const snapshot = () => ({
    placement: placementSnapshot(resumed),
    durable: resumed.db.read((db) => ({
      source: db.select().from(sourceMessages).all(),
      routing: db.select().from(browseRoutingEntries).all(),
      jobs: db.all(sql`SELECT * FROM jobs ORDER BY id`),
    })),
  });
  const committed = snapshot();
  expect(committed.durable.routing.length).toBeGreaterThan(0);
  page(resumed, ['240.000000', '180.000000']);
  expect(snapshot()).toEqual(committed);
  expect(() =>
    resumed.db.transaction((tx) => {
      resumed.records.markHistoryPage(tx);
      resumed.writeStored(tx, message('IMPORT', '120.000000'));
      throw new Error('abort after placement');
    }),
  ).toThrow('abort after placement');
  expect(snapshot()).toEqual(committed);

  page(resumed, ['120.000000', '60.000000', '300.000000']);
  const uninterrupted = fixture(':memory:', true, true, now, longRunJudge);
  uninterrupted.channel('IMPORT');
  page(uninterrupted, ['240.000000', '180.000000']);
  page(uninterrupted, ['120.000000', '60.000000', '300.000000']);
  expect(placementSnapshot(resumed)).toEqual(placementSnapshot(uninterrupted));
  expect(resumed.conversation(known!)).toBe(identityId);
  expect(resumed.read(address)).toMatchObject({
    kind: 'row',
    row: { properties: { messageCount: { value: 5 } } },
  });
});

test('a reference-only place with access stays provisional until typed promotion', () => {
  const f = fixture();
  const native = identity('CREFERENCE');
  const id = f.db.transaction((tx) =>
    ensureSourceIdentity(f.records, tx, 'place', native, now(), viewer),
  );
  f.access(native.identifier, true, 1);
  f.write(message(native.identifier, '100.000000'));
  f.write(message(native.identifier, '101.000000'));
  expect(canonical(f).units).toEqual([
    'provisional::CREFERENCE/100.000000',
    'provisional::CREFERENCE/101.000000',
  ]);
  const place = () =>
    f.db.read((db) => {
      const current = currentConversationBinding(db)!;
      return currentConversationPlace(db, current, native.identifier);
    });
  expect(place()).toBeUndefined();
  f.channel(native.identifier);
  expect(place()).toMatchObject({ id, kind: 'channel' });
  expect(canonical(f).units).toEqual([
    'run::CREFERENCE/100.000000:CREFERENCE/101.000000',
  ]);
});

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

test('recomputing rules adds only new reverse inputs for an appended member', () => {
  const f = fixture();
  f.channel('A');
  const first = f.write(message('A', '10.000000'));
  const address = f.address(first);
  expect(f.read(address)).toMatchObject({
    kind: 'row',
    row: { properties: { messageCount: { value: 1 } } },
  });
  f.db.transaction(({ db }) => {
    db.run(
      sql`CREATE TEMP TABLE input_writes (operation TEXT, dependency TEXT)`,
    );
    db.run(sql`CREATE TEMP TRIGGER track_input_insert AFTER INSERT ON conversation_property_inputs
      BEGIN INSERT INTO input_writes VALUES ('insert', NEW.dependency); END`);
    db.run(sql`CREATE TEMP TRIGGER track_input_delete AFTER DELETE ON conversation_property_inputs
      BEGIN INSERT INTO input_writes VALUES ('delete', OLD.dependency); END`);
  });
  const appended = f.write(message('A', '11.000000'));
  expect(f.address(appended)).toBe(address);
  expect(f.read(address)).toMatchObject({
    kind: 'row',
    row: { properties: { messageCount: { value: 2 } } },
  });
  expect(f.db.read((db) => db.all(sql`SELECT * FROM input_writes`))).toEqual([
    { operation: 'insert', dependency: appended },
  ]);
});

test('deleting a separate join witness withdraws the joined values in the accepting write', () => {
  const f = fixture();
  for (const place of ['LEFT', 'RIGHT', 'WITNESS']) f.channel(place);
  const left = f.write(message('LEFT', '1.000000'));
  const right = f.write(message('RIGHT', '2.000000'));
  const witness = message('WITNESS', '3.000000');
  const id = f.write(witness);
  const a = f.conversation(left);
  const b = f.conversation(right);
  f.conversations.merge([a, b], [{ left: a, right: b, bundles: f.proof(id) }]);
  const joined = f.address(left);
  expect(f.address(right)).toBe(joined);
  const value = () =>
    f.db.read((db) =>
      f.properties.readValue(
        db,
        {
          itemKind: 'conversation',
          itemId: 'r-' + joined,
        },
        'messageCount',
      ),
    );
  expect(value()).toMatchObject({ state: 'set', value: 2 });
  f.write({
    ...witness,
    sourceVersion: { kind: 'deleted' },
    markup: undefined,
  });
  expect(value()).toMatchObject({
    state: 'pending',
    pendingReason: 'withdrawn',
  });
  expect(f.address(left)).not.toBe(f.address(right));
});

test('member material denial still withdraws compact conversation values', () => {
  const f = fixture();
  f.channel('A');
  const member = f.write(message('A', '1.000000'));
  const peer = f.write(message('A', '2.000000'));
  const address = f.address(member);
  const item = { itemKind: 'conversation', itemId: 'r-' + address };
  f.db.transaction((tx) =>
    f.properties.materialAccessLost(tx, ['source-message:' + member]),
  );
  expect(
    f.db.read((db) => f.properties.readValue(db, item, 'startedAt')),
  ).toMatchObject({ state: 'pending', pendingReason: 'withdrawn' });
  expect(
    f.db.transaction((tx) => f.conversations.materializeViewRules(tx, address)),
  ).toBe(false);
  expect(f.address(peer)).toBe(address);
});

test.each([
  ['append', false],
  ['append', true],
  ['prepend', false],
  ['prepend', true],
] as const)(
  '%s has constant rule-publication writes at 160 and 1,500 members (new author: %s)',
  (direction, newAuthor) => {
    const measures = [160, 1500].map((size) => {
      const f = fixture(
        ':memory:',
        true,
        true,
        now,
        undefined,
        undefined,
        (_, ref) => ({
          id: ref.identifier,
          kind: 'person',
          material: ['source-account:' + ref.identifier],
        }),
      );
      f.channel('LONG');
      const first = f.write(
        { ...message('LONG', '10.000000'), author: identity('account-a') },
        null,
      );
      const address = f.address(first);
      // Populate the indexed membership directly: this test counts only
      // rule-publication writes, not the separate formation ledger.
      const put = (
        tx: DatabaseTransaction,
        second: number,
        ordinal: number,
        author: string,
      ) => {
        const db = tx.db;
        const anchor = db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, first))
          .get()!;
        const timestamp = second.toFixed(6);
        const id = 'synthetic-member-' + second;
        db.insert(sourceMessages)
          .values({
            ...anchor,
            id,
            author: identity(author),
            timestamp,
            identifier: 'LONG/' + timestamp,
            sourceTime: second * 1000,
          })
          .run();
        db.insert(conversationProjectedMembers)
          .values({ viewer, address, messageId: id, ordinal })
          .run();
      };
      f.db.transaction((tx) => {
        for (const author of ['account-a', 'account-b']) {
          const ref = 'source-account:' + author;
          f.properties.materialAccessGained(tx, [ref]);
          f.properties.materialChanged(tx, ref, 1);
        }
        for (let i = 1; i < size; i++) put(tx, i + 10, i, 'account-a');
        expect(f.conversations.materializeViewRules(tx, address)).toBe(true);
      });
      f.db.transaction(({ db }) => {
        db.run(sql`CREATE TEMP TABLE counted_writes (table_name TEXT)`);
        for (const table of [
          'conversation_property_rows',
          'conversation_property_inputs',
          'material_state',
          'property_values_shared',
          'property_provenance',
          'supporting_material',
          'change_log',
        ])
          for (const kind of ['INSERT', 'UPDATE', 'DELETE']) {
            // Names come only from these test-local literals.
            db.run(
              sql.raw(`CREATE TEMP TRIGGER count_${kind}_${table}
              AFTER ${kind} ON ${table}
              BEGIN INSERT INTO counted_writes VALUES ('${table}'); END`),
            );
          }
      });
      f.db.transaction((tx) => {
        if (direction === 'prepend')
          tx.db
            .update(conversationProjectedMembers)
            .set({ ordinal: sql`${conversationProjectedMembers.ordinal} + 1` })
            .where(eq(conversationProjectedMembers.address, address))
            .run();
        put(
          tx,
          direction === 'append' ? size + 10 : 9,
          direction === 'append' ? size : 0,
          newAuthor ? 'account-b' : 'account-a',
        );
        expect(f.conversations.materializeViewRules(tx, address)).toBe(true);
      });
      expect(
        f.db.read((db) =>
          f.properties.readValue(
            db,
            { itemKind: 'conversation', itemId: 'r-' + address },
            'messageCount',
          ),
        ),
      ).toMatchObject({ state: 'set', value: size + 1 });
      return f.db.read((db) =>
        db.all(sql`SELECT table_name, count(*) AS writes
        FROM counted_writes GROUP BY table_name ORDER BY table_name`),
      );
    });
    expect(measures[0]?.length).toBeGreaterThan(4);
    expect(measures[1]).toEqual(measures[0]);
    if (process.env.ACCOMPLICE_MEASURE_GROUPS === '1')
      console.info(
        JSON.stringify({ direction, newAuthor, writes: measures[0] }),
      );
  },
);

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

test('view lookups distinguish row visibility from eligible normalized-body identity', () => {
  const f = fixture();
  f.channel('A');
  const id = f.write(message('A', '1.000000'));
  const address = f.address(id);
  f.db.transaction(({ db }) => {
    const binding = currentConversationBinding(db)!;
    const lookups = currentConversationViewLookups(db, binding);
    const lead = () =>
      conversationLeadBlocks(db, binding, [{ address, after: -1 }])[0];
    expect(lookups.visible(address)).toBe(true);
    expect(lead()?.eligible).toBe(JSON.stringify([id, 'A']));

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
    expect(lead()).toMatchObject({ eligible: null, firstPlace: 'A' });
    markMissing(false);

    db.update(sourcePlaceAccess).set({ visible: false }).run();
    expect(lookups.visible(address)).toBe(false);
    expect(lead()).toMatchObject({ eligible: null, firstPlace: null });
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
) {
  const f = fixture(':memory:', true, true, Date.now, judge, vectors, authors);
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

const channelFrontiers = (f: ReturnType<typeof fixture>) =>
  f.db.read((db) =>
    db
      .select()
      .from(aiGroupingChannels)
      .orderBy(aiGroupingChannels.place)
      .all(),
  );
const groupingClock = (f: ReturnType<typeof fixture>) =>
  f.db.read((db) => db.select().from(aiOrderClock).get()!);
const groupingType = (name: string) => 'conversations.grouping.' + name;
function groupingCarriers(f: ReturnType<typeof fixture>, type: string) {
  return f.db.read((db) =>
    db.all<{ id: number; payload: string; state: string }>(sql`
      SELECT id, payload, state FROM jobs WHERE type = ${groupingType(type)}
        AND state IN ('pending', 'running', 'blocked') ORDER BY id
    `),
  );
}

function timedGrouping(
  judge: GroupingJudge,
  log?: (event: JobEvent) => void,
  file = ':memory:',
  bind = true,
  generated?: GeneratedOptions,
  {
    vectors,
    authors,
    beforeWrite,
  }: {
    vectors?: GroupingVectors;
    authors?: AuthorLookup;
    beforeWrite?: () => () => void;
  } = {},
) {
  const f = fixture(
    file,
    bind,
    true,
    () => Date.now(),
    judge,
    vectors,
    authors,
    generated,
    {
      ...(beforeWrite && { beforeWrite }),
      options: {
        random: () => 0,
        ...(log && { log }),
        clock: {
          now: () => Date.now(),
          timer(ms, task) {
            const id = setTimeout(task, ms);
            return () => clearTimeout(id);
          },
        },
      },
    },
  );
  f.db.transaction((tx) => {
    for (const name of ['groupingQuietMs', 'groupingMaxWaitMs'])
      expect(
        f.config.putInTransaction(tx, 'conversations', name, 5, Date.now()).ok,
      ).toBe(true);
  });
  return f;
}
function groupingTime() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(5_000_000_000);
}
async function stopGrouping(f: ReturnType<typeof fixture>) {
  const stopped = f.jobs.stop();
  await vi.advanceTimersByTimeAsync(50);
  await stopped;
}

test('an unfinished grouping seed resumes its exact page after restart; a settled restart needs no seed', async () => {
  groupingTime();
  const dir = mkdtempSync(join(tmpdir(), 'grouping-seed-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'db');
  const noCall = vi.fn(async () => ({ kind: 'finished' as const }));
  let saved: ReturnType<typeof groupingCarriers> = [];
  const first = timedGrouping(
    noCall,
    (event) => {
      if (event.event !== 'commit' || event.type !== groupingType('seed'))
        return;
      const [next] = groupingCarriers(first, 'seed');
      if (!next || !JSON.parse(next.payload).before) return;
      saved = [next];
      void first.jobs.stop();
    },
    file,
  );
  first.channel('PAGED');
  for (let i = 1; i <= 33; i++)
    first.write(message('PAGED', `${i * 3000}.000000`));
  first.jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]!.payload)).toMatchObject({ before: 6_000_000 });
    expect(groupingClock(first).seeded).toBe(false);
  } finally {
    await stopGrouping(first);
  }
  cleanup.pop()!();

  const resumedClaims: (number | undefined)[] = [];
  const second = timedGrouping(
    noCall,
    (event) => {
      if (event.event === 'claim' && event.type === groupingType('seed'))
        resumedClaims.push(event.jobId);
    },
    file,
    false,
  );
  second.jobs.start();
  let covered: ReturnType<typeof channelFrontiers>;
  try {
    expect(groupingCarriers(second, 'seed')).toEqual(saved);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(resumedClaims).toEqual([saved[0]!.id]);
    expect(groupingClock(second).seeded).toBe(true);
    expect(groupingCarriers(second, 'seed')).toEqual([]);
    covered = channelFrontiers(second);
    expect(covered).toEqual([
      {
        source: 'test-source',
        place: 'PAGED',
        inputFrontier: 33,
        coveredFrontier: 33,
      },
    ]);
  } finally {
    await stopGrouping(second);
  }
  cleanup.pop()!();

  const third = timedGrouping(
    noCall,
    (event) => {
      if (event.event === 'claim' && event.type === groupingType('seed'))
        resumedClaims.push(event.jobId);
    },
    file,
    false,
  );
  third.jobs.start();
  try {
    expect(groupingCarriers(third, 'seed')).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(resumedClaims).toEqual([saved[0]!.id]);
    expect(channelFrontiers(third)).toEqual(covered);
    expect(noCall).not.toHaveBeenCalled();

    third.db.transaction((tx) => {
      const key = 'referenceWindowMs';
      expect(
        third.config.putInTransaction(
          tx,
          'conversations',
          key,
          60_000,
          Date.now(),
        ).ok,
      ).toBe(true);
      third.conversations.tuningChanged(tx, key);
    });
    expect(groupingClock(third).seeded).toBe(false);
    expect(groupingCarriers(third, 'seed')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(groupingClock(third).seeded).toBe(true);
    expect(channelFrontiers(third)).toEqual(covered);
  } finally {
    await stopGrouping(third);
  }
});

test('refresh, scope, and reference-removal pages commit their remaining obligations', async () => {
  groupingTime();
  const refresh: {
    frontiers: ReturnType<typeof channelFrontiers>;
    pending: number;
  }[] = [];
  const scope: unknown[] = [];
  const removed: unknown[] = [];
  const noCall = vi.fn(async () => ({ kind: 'finished' as const }));
  const f = timedGrouping(noCall, (event) => {
    if (event.event !== 'commit' || event.outcome !== 'committed-current')
      return;
    if (event.type === groupingType('refresh')) {
      refresh.push({
        frontiers: channelFrontiers(f),
        pending: groupingCarriers(f, 'refresh').length,
      });
    } else if (event.type === groupingType('scope')) {
      const committed = f.db.read((db) =>
        db.get<{ payload: string }>(
          sql`SELECT payload FROM jobs WHERE id = ${event.jobId}`,
        ),
      );
      const input = JSON.parse(committed!.payload);
      if (input.place || input.dependency) return;
      const pages = groupingCarriers(f, 'scope').map(({ payload }) =>
        JSON.parse(payload),
      );
      const broad = pages.find((page) => !page.place && !page.dependency);
      scope.push(broad ?? null);
    } else if (event.type === groupingType('reference-removed')) {
      const [next] = groupingCarriers(f, 'reference-removed');
      removed.push(next ? JSON.parse(next.payload) : null);
    }
  });
  function shared(place: string, time: number) {
    const row = message(place, `${time}.000000`);
    return {
      ...row,
      markup: {
        ...row.markup!,
        references: [
          {
            namespace: 'linear' as const,
            identifier: 'SHARED-1',
            position: 0,
            label: null,
            resolution: 'unresolved' as const,
            nativeEvent: null,
          },
        ],
      },
    };
  }
  f.db.transaction((tx) =>
    expect(
      f.config.putInTransaction(
        tx,
        'conversations',
        'referenceWindowMs',
        1_000,
        Date.now(),
      ).ok,
    ).toBe(true),
  );
  f.channel('A');
  f.channel('B');
  const a = Array.from({ length: 33 }, (_, i) =>
    f.write(shared('A', (i + 1) * 3000)),
  );
  f.write(shared('B', 102_000));
  expect(channelFrontiers(f)).toEqual([
    {
      source: 'test-source',
      place: 'A',
      inputFrontier: 33,
      coveredFrontier: 0,
    },
    { source: 'test-source', place: 'B', inputFrontier: 1, coveredFrontier: 0 },
  ]);
  f.jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refresh.map(({ pending }) => pending)).toEqual([1, 1, 0]);
    expect(refresh[0]!.frontiers).toMatchObject([
      { place: 'A', coveredFrontier: 0 },
      { place: 'B', coveredFrontier: 1 },
    ]);
    expect(refresh[1]!.frontiers).toEqual(refresh[0]!.frontiers);
    expect(refresh[2]!.frontiers).toMatchObject([
      { place: 'A', coveredFrontier: 33 },
      { place: 'B', coveredFrontier: 1 },
    ]);

    f.db.transaction((tx) =>
      f.conversations.grouping!.accessChanged(
        tx,
        { sourceId: 'test-source' },
        true,
      ),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(scope).toEqual([
      expect.objectContaining({ source: 'test-source', before: 9_000_000 }),
      null,
    ]);
    expect(groupingCarriers(f, 'scope')).toEqual([]);

    f.write(
      edits(
        message('B', '102000.000000'),
        'Removed the shared citation',
        '102100.000000',
      ),
    );
    expect(groupingCarriers(f, 'reference-removed')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(removed).toEqual([
      {
        namespace: 'linear',
        identifier: 'SHARED-1',
        after: { id: a.sort()[31], position: 0 },
      },
      null,
    ]);
    expect(groupingCarriers(f, 'reference-removed')).toEqual([]);
    expect(noCall).not.toHaveBeenCalled();
  } finally {
    await stopGrouping(f);
  }
});

test('joining across channels commits the replacement split with the join', async () => {
  groupingTime();
  const calls: string[] = [];
  const joined: { owner: string; carriers: unknown[] }[] = [];
  const f = timedGrouping(
    scripted((prompt, ids) => {
      const pair = prompt.startsWith('grouping-pair');
      calls.push(pair ? 'pair' : 'split');
      return pair
        ? same(ids)
        : { segments: [{ messageIds: ids, outcome: 'Rollout' }] };
    }),
    (event) => {
      if (event.event !== 'commit' || event.type !== groupingType('judge'))
        return;
      if (!calls.includes('split') && f.conversation(a) === f.conversation(b))
        joined.push({
          owner: f.conversation(a),
          carriers: groupingCarriers(f, 'judge').map(({ payload }) =>
            JSON.parse(payload),
          ),
        });
    },
  );
  f.channel('A');
  f.channel('B');
  const a = f.write(message('A', '1.000000'));
  f.write(message('A', '2.000000', '1.000000'));
  f.write(message('A', '3.000000', '1.000000'));
  const b = f.write(citing('B', '4.000000', 'A/1.000000'));
  f.write(message('B', '5.000000', '4.000000'));
  f.write(message('B', '6.000000', '4.000000'));
  expect(f.conversation(a)).not.toBe(f.conversation(b));
  f.jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual(['pair', 'split']);
    expect(joined[0]).toEqual({
      owner: f.conversation(a),
      carriers: [{ kind: 'split', conversation: f.conversation(a) }],
    });
    expect(groupingCarriers(f, 'judge')).toEqual([]);
  } finally {
    await stopGrouping(f);
  }
});

test('a new message on a finished outcome holds the channel through intake, refresh, and its required check', async () => {
  groupingTime();
  const checked: string[][] = [];
  const refreshed: {
    frontiers: ReturnType<typeof channelFrontiers>;
    judges: unknown[];
  }[] = [];
  const f = timedGrouping(
    scripted((_prompt, ids) => {
      checked.push(ids);
      return { segments: [{ messageIds: ids, outcome: 'Rollout' }] };
    }),
    (event) => {
      if (event.event === 'commit' && event.type === groupingType('refresh'))
        refreshed.push({
          frontiers: channelFrontiers(f),
          judges: groupingCarriers(f, 'judge').map(({ payload }) =>
            JSON.parse(payload),
          ),
        });
    },
    ':memory:',
    true,
    inertGeneration,
  );
  f.channel('A');
  const root = f.write(message('A', '1.000000'));
  const owner = f.conversation(root);
  // Stand in for Lifecycle's finished-outcome gate at the writer observer seam.
  f.conversations.observeProjection({
    admitNewMessages(tx, messages) {
      for (const id of messages)
        if (componentOf(tx.db, id) === owner)
          f.conversations.reconsiderAfterOutcome(tx, owner, [id]);
    },
    seed() {},
    reconcile() {},
    project: () => ({}),
    wakeSource() {},
  });
  f.jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(checked).toHaveLength(0);
    const [before] = channelFrontiers(f);
    expect(before).toMatchObject({ inputFrontier: 1, coveredFrontier: 1 });

    // Keep the real recheck pending until after the refresh so we can observe
    // the same obligation on either side of advancing the input frontier.
    f.db.transaction((tx) => {
      for (const key of ['groupingQuietMs', 'groupingMaxWaitMs'])
        expect(
          f.config.putInTransaction(tx, 'conversations', key, 500, Date.now())
            .ok,
        ).toBe(true);
    });
    const late = f.write(message('A', '2.000000', '1.000000'));
    expect(channelFrontiers(f)).toEqual([{ ...before, inputFrontier: 2 }]);
    const obligation = { kind: 'split', conversation: owner };
    expect(
      groupingCarriers(f, 'judge').map(({ payload }) => JSON.parse(payload)),
    ).toEqual([obligation]);
    await vi.advanceTimersByTimeAsync(300);
    expect(checked).toHaveLength(0);
    expect(refreshed.at(-1)).toEqual({
      frontiers: [{ ...before, inputFrontier: 2, coveredFrontier: 2 }],
      judges: [obligation],
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(checked).toHaveLength(1);
    expect(groupingCarriers(f, 'judge')).toEqual([]);
    expect(
      f.db.read((db) => db.select().from(groupingAfterOutcome).all()),
    ).toEqual([{ message: late, checked: true }]);
  } finally {
    await stopGrouping(f);
  }
});

test.each(['timeout', 'unusable', 'no-change'] as const)(
  'the grouping writer records judge progress only for a saved usable answer (%s)',
  async (answer) => {
    groupingTime();
    const readClock: ReturnType<typeof groupingClock>[] = [];
    const respond = scripted(() => ({
      relation: 'neither',
      confidence: 'high',
      supportingMessageIds: [],
    }));
    const f = timedGrouping(async (...args) => {
      readClock.push(groupingClock(f));
      if (answer === 'timeout') throw new Error('fixture timeout');
      if (answer === 'unusable')
        return blocked(modelInputWait(modelInputKey(args[0].job.key)));
      return respond(...args);
    });
    f.channel('A');
    f.channel('B');
    const a = f.write(message('A', '1.000000'));
    const b = f.write(citing('B', '2.000000', 'A/1.000000'));
    f.db.transaction((tx) =>
      tx.db.run(
        sql`UPDATE ai_order_clock SET judge_ms = 5000, vector_ms = 9000 WHERE id = 1`,
      ),
    );
    const before = groupingClock(f);
    f.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(readClock[0]).toMatchObject({ judgeMs: 5000, judgeProgress: 0 });
      const after = groupingClock(f);
      expect(after).toMatchObject({
        judgeMs: answer === 'no-change' ? 0 : before.judgeMs,
        judgeProgress: answer === 'no-change' ? 1 : 0,
        vectorMs: before.vectorMs,
        vectorProgress: 0,
      });
      expect(f.conversation(a)).not.toBe(f.conversation(b));
      expect(
        f.db.read((db) => db.select().from(groupingJudgments).all()),
      ).toHaveLength(answer === 'no-change' ? 1 : 0);
      if (answer === 'timeout')
        expect(groupingCarriers(f, 'judge')).toEqual([
          expect.objectContaining({ state: 'pending' }),
        ]);
      else if (answer === 'unusable')
        expect(groupingCarriers(f, 'judge')).toEqual([
          expect.objectContaining({ state: 'blocked' }),
        ]);
      else expect(groupingCarriers(f, 'judge')).toEqual([]);
    } finally {
      await stopGrouping(f);
    }
  },
);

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

test('an impossible prompt settles without an AI call, and a larger budget makes exactly one', async () => {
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
  // Under load, wakes that usually combine can evaluate the pair more than once.
  // Settling and the number of AI calls are the contract, not that count.
  const settled = (expected: object) =>
    vi.waitFor(
      () => {
        expect(
          f.db.read((db) =>
            db.all(sql`SELECT type FROM jobs
              WHERE type LIKE 'conversations.grouping.%'
                AND state IN ('pending', 'running', 'blocked')`),
          ),
        ).toEqual([]);
        expect(pairWorks(f)).toMatchObject([expected]);
      },
      { timeout: 10_000 },
    );
  f.jobs.start();
  try {
    const guarded = { state: 'guarded', guards: ['witness_budget'] };
    await settled(guarded);
    f.db.transaction((tx) => f.conversations.grouping!.seed(tx));
    await settled(guarded);
    expect(dispatched).toBe(0);
    expect(
      f.db.read((db) => db.select().from(groupingJudgments).all()),
    ).toEqual([]);
    budget(12_000);
    await settled({ state: 'judged', guards: [] });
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

test('older history pages leave no dependency rows for the parts they replace', async () => {
  let position = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => same(ids)),
    { changed: () => ++position, compare: () => ({ status: 'pending' }) },
  );
  f.channel('LONG');
  f.jobs.start();
  try {
    for (const time of [103, 102, 101, 100]) {
      f.write(message('LONG', time + '.000000'));
      f.db.transaction((tx) => {
        const { id } = tx.db.select().from(conversationUnits).get()!;
        f.conversations.grouping!.unitsChanged(tx, [id]);
      });
      await groupingIdle(f);
    }
    const { live, owners, copies } = f.db.read((db) => {
      const support = db.select().from(groupingSupport).all();
      return {
        live: db.select().from(groupingParts).all(),
        owners: new Set(support.map(({ key }) => key)),
        copies: support.filter(({ ref }) => ref.startsWith('source-message:')),
      };
    });
    expect(live).toHaveLength(1);
    expect(owners.size).toBe(1);
    expect(copies).toHaveLength(4);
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
        if (
          db.get(sql`
          SELECT 1 FROM conversation_grouping_parts p
          JOIN conversation_units u ON u.id = p.unit_id
          WHERE p.id IN (${a}, ${b}) AND u.place_id = 'UNRELATED'
        `)
        )
          return { status: 'none' };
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
        kind: 'person',
        link: null,
        sourceVersion: version(1),
      },
      Date.now(),
    ),
  );
  f.channel('A');
  f.channel('B');
  f.channel('UNRELATED');
  const author = identity('person');
  const a = f.write({ ...message('A', '1.000000'), author });
  const b = f.write({ ...message('B', '259201.000000'), author });
  const unrelated = f.write(message('UNRELATED', '2.000000'));
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(similarityStates(f).sort()).toEqual([
        'none',
        'pending_vectors',
        'pending_vectors',
      ]),
    );
    await groupingIdle(f);
    // Each unit holds its own obligation; no pair exists until a vector does.
    expect(pairWorks(f)).toEqual([]);
    expect(dispatched).toBe(0);
    f.db.transaction((tx) =>
      tx.db.run(
        sql`UPDATE ai_order_clock SET vector_ms = 5000, judge_ms = 9000 WHERE id = 1`,
      ),
    );
    const publish = (anchor: string) =>
      f.db.transaction((tx) => {
        const row = tx.db
          .select()
          .from(groupingParts)
          .where(eq(groupingParts.anchor, anchor))
          .get()!;
        f.conversations.grouping!.vectorChanged(tx, row.id);
      });
    publish(unrelated);
    expect(groupingClock(f)).toMatchObject({
      vectorMs: 5000,
      vectorProgress: 0,
    });
    ready = true;
    publish(a);
    expect(groupingClock(f)).toMatchObject({
      vectorMs: 0,
      vectorProgress: 1,
      judgeMs: 9000,
      judgeProgress: 0,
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

const recheckRef = 'grouping:similarity-readiness-recheck';

function readinessPair(judge: GroupingJudge, explicit = false) {
  groupingTime();
  let result: VectorPair = { status: 'pending' };
  let position = 0;
  const f = timedGrouping(judge, undefined, ':memory:', true, undefined, {
    vectors: {
      changed: () => ++position,
      compare: () => result,
    },
    authors: (db, ref) => {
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
          accounts: [account.id],
        }
      );
    },
  });
  f.db.transaction((tx) => {
    for (const name of ['person', 'other'])
      f.records.account(
        tx,
        {
          ...identity(name),
          kind: 'person',
          link: null,
          sourceVersion: version(1),
        },
        Date.now(),
      );
  });
  f.channel('A');
  f.channel('B', 'private-channel');
  const author = identity('person');
  const first = { ...message('A', '1.000000'), author };
  const second = {
    ...(explicit
      ? citing('B', '2.000000', 'A/1.000000')
      : message('B', '2.000000')),
    author,
  };
  const a = f.write(first),
    b = f.write(second);
  const tick = () => vi.advanceTimersByTimeAsync(1_000);
  const vector = (score: number, generation = 1): VectorPair => ({
    status: 'ready',
    score,
    space: 'serving-' + generation,
    versions: [generation, generation],
    support: [],
  });
  const wake = () =>
    f.db.transaction((tx) => f.conversations.grouping!.similarityReady(tx));
  const setVector = (value: VectorPair) => {
    result = value;
  };
  const change = async (value: VectorPair) => {
    setVector(value);
    f.db.transaction((tx) => {
      const p = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, a))
        .get()!;
      f.conversations.grouping!.vectorChanged(tx, p.id);
    });
    await tick();
  };
  const pair = () => pairWorks(f)[0]!;
  const support = (role: 'proof' | 'input') => {
    const { key } = pair();
    return f.db.read((db) =>
      db
        .select()
        .from(groupingSupport)
        .where(eq(groupingSupport.key, key))
        .all()
        .filter((row) => row.role === role),
    );
  };
  const marker = () => support('input').find((item) => item.ref === recheckRef);
  const effects = () => {
    const { key } = pair();
    return f.db.read((db) =>
      db.all(sql`
      SELECT * FROM conversation_grouping_effects WHERE work_key = ${key}`),
    );
  };
  const joined = () => {
    const view = f.read(f.address(a));
    return view.kind === 'row' && view.row.visibleMessageIds.includes(b);
  };
  f.jobs.start();
  return {
    f,
    a,
    b,
    first,
    second,
    tick,
    vector,
    wake,
    setVector,
    change,
    pair,
    support,
    marker,
    effects,
    joined,
  };
}

test.each([
  ['explicit, same', true, 'same'],
  ['explicit, neither', true, 'neither'],
  ['similarity only', false, 'same'],
] as const)(
  'keeps the last answer independently of admission and proof: %s',
  async (_label, explicit, relation) => {
    const prompts: string[] = [];
    const r = readinessPair(
      scripted((prompt, ids) => {
        prompts.push(prompt);
        return { ...same(ids), relation };
      }),
      explicit,
    );
    try {
      await r.tick();
      if (!explicit) {
        expect(pairWorks(r.f)).toEqual([]);
        expect(prompts).toEqual([]);
        await r.change(r.vector(0.2));
        expect(pairWorks(r.f)).toEqual([]);
        await r.change({ status: 'pending' });
        r.setVector(r.vector(0.8));
        r.wake();
        await r.tick();
      }
      const { judgment, revision, cursor } = r.pair();
      const effects = r.effects();
      const proof = r.support('proof');
      expect(JSON.parse(cursor!)).toEqual({ answeredQuestion: revision });
      expect(r.joined()).toBe(relation === 'same');

      await r.change(r.vector(0.9, 2));
      expect(r.pair()).toMatchObject({
        judgment,
        revision,
        admitted: expect.arrayContaining([
          expect.objectContaining({
            space: 'serving-2',
            score: 0.9,
            versions: [2, 2],
          }),
        ]),
      });
      expect(r.effects()).toEqual(effects);
      await r.change({ status: 'pending' });
      expect(r.pair()).toMatchObject({
        state: 'judged',
        judgment,
        revision,
        cursor,
      });
      expect(r.marker()).toMatchObject({ version: null, accessEpoch: null });
      expect(r.effects()).toEqual(effects);
      expect(r.support('proof')).toEqual(proof);

      for (const disqualified of [r.vector(0.2), { status: 'none' } as const]) {
        await r.change(disqualified);
        expect(r.pair()).toMatchObject({ judgment, revision, cursor });
        expect(r.marker()).toBeUndefined();
        expect(r.joined()).toBe(explicit && relation === 'same');
        await r.change({ status: 'pending' });
        expect(r.joined()).toBe(explicit && relation === 'same');
        r.setVector(r.vector(0.95, 3));
        r.wake();
        await r.tick();
        expect(r.pair()).toMatchObject({
          state: 'judged',
          judgment,
          revision,
          cursor,
        });
        expect(r.joined()).toBe(relation === 'same');
      }
      expect(prompts).toHaveLength(1);
      expect(groupingClock(r.f).judgeProgress).toBe(1);
    } finally {
      await stopGrouping(r.f);
    }
  },
);

test.each(['ready', 'pending', 'below'] as const)(
  'a sent question publishes only under current or still-confirmed admission: %s',
  async (transition) => {
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = vi.fn(async (_prompt: string, ids: string[]) => {
      await barrier;
      return same(ids);
    });
    const r = readinessPair(scripted(calls));
    try {
      await r.tick();
      r.setVector(r.vector(0.8));
      r.wake();
      await r.tick();
      expect(calls).toHaveBeenCalledTimes(1);
      await r.change(
        transition === 'pending'
          ? { status: 'pending' }
          : r.vector(transition === 'below' ? 0.1 : 0.9, 2),
      );
      release();
      await r.tick();
      expect(r.joined()).toBe(transition !== 'below');
      expect(!!r.marker()).toBe(transition === 'pending');
      expect(calls).toHaveBeenCalledTimes(1);
      if (transition === 'pending') {
        const judgment = r.pair().judgment;
        r.setVector(r.vector(0.9, 3));
        r.wake();
        await r.tick();
        expect(r.pair().judgment).toBe(judgment);
        expect(r.marker()).toBeUndefined();
        expect(calls).toHaveBeenCalledTimes(1);
      }
    } finally {
      release();
      await stopGrouping(r.f);
    }
  },
);

test('handoff cannot send a similarity-only question that became pending during preparation', async () => {
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prepares = vi.fn();
  const sends = vi.fn((_input: string, ids: string[]) => same(ids));
  const answer = scripted(sends);
  const judge: GroupingJudge = async (
    ctx,
    input,
    schema,
    guards,
    payload,
    validate,
    recipe,
  ) => {
    prepares();
    await barrier;
    if (!ctx.read(guards.inputsUnchanged)) {
      ctx.commitIfCurrent(guards, () => {});
      return { kind: 'finished' };
    }
    return answer(ctx, input, schema, guards, payload, validate, recipe);
  };
  const r = readinessPair(judge);
  try {
    await r.tick();
    r.setVector(r.vector(0.8));
    r.wake();
    await r.tick();
    expect(prepares).toHaveBeenCalledTimes(1);
    await r.change({ status: 'pending' });
    release();
    await r.tick();
    expect(sends).not.toHaveBeenCalled();
    expect(r.pair().state).toBe('pending_vectors');
    r.setVector(r.vector(0.9));
    r.wake();
    await r.tick();
    expect(sends).toHaveBeenCalledTimes(1);
    expect(r.joined()).toBe(true);
  } finally {
    release();
    await stopGrouping(r.f);
  }
});

test.each(['input-parked', 'provider-parked', 'sent'] as const)(
  'exact edit revert settles the saved question (newer attempt: %s)',
  async (attempt) => {
    const sent = attempt === 'sent';
    const prompts: string[] = [];
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = scripted(async (input, ids) => {
      prompts.push(input);
      if (input.includes('changed topic')) {
        await barrier;
        return { ...same(ids), relation: 'neither' };
      }
      return same(ids);
    });
    const judge: GroupingJudge = (ctx, input, ...args) =>
      !sent && input.includes('changed topic')
        ? Promise.resolve(
            blocked(
              attempt === 'provider-parked'
                ? 'fixture-provider-wait'
                : modelInputWait(modelInputKey(ctx.job.key)),
            ),
          )
        : answer(ctx, input, ...args);
    const r = readinessPair(judge, true);
    try {
      await r.tick();
      const { judgment, revision, cursor } = r.pair();
      expect(r.marker()).toBeDefined();
      r.f.write(edits(r.second, 'changed topic'));
      await r.tick();
      expect(r.pair()).toMatchObject({ judgment, cursor, state: 'dirty' });
      expect(r.pair().revision).not.toBe(revision);
      expect(r.marker()).toBeDefined();
      if (attempt === 'provider-parked') {
        const parked = groupingCarriers(r.f, 'judge');
        expect(parked).toMatchObject([{ state: 'blocked' }]);
        await r.change(r.vector(0.9));
        expect(groupingCarriers(r.f, 'judge')).toEqual(parked);
        await r.change({ status: 'pending' });
        expect(groupingCarriers(r.f, 'judge')).toEqual(parked);
      }
      r.f.write(edits(r.second, r.second.markup!.text!, '121.000000'));
      release();
      await r.tick();
      expect(r.pair()).toMatchObject({
        judgment,
        revision,
        cursor,
        state: 'judged',
      });
      expect(r.joined()).toBe(true);
      expect(r.marker()).toBeDefined();
      expect(prompts.filter((text) => text === prompts[0])).toHaveLength(1);
      expect(prompts).toHaveLength(sent ? 2 : 1);
      expect(groupingClock(r.f).judgeProgress).toBe(1);
      expect(groupingCarriers(r.f, 'judge')).toEqual([]);
    } finally {
      release();
      await stopGrouping(r.f);
    }
  },
);

test('pending similarity captures changed text, membership, authors and authority before judging again', async () => {
  const calls = vi.fn((_input: string, ids: string[]) => same(ids));
  const r = readinessPair(scripted(calls));
  try {
    r.f.write({
      ...message('B', '2.500000', '2.000000'),
      author: identity('other'),
    });
    await r.tick();
    r.setVector(r.vector(0.8));
    r.wake();
    await r.tick();
    const initial = r.pair();
    await r.change({ status: 'pending' });
    r.f.write(edits(r.second, 'edited topic'));
    await r.tick();
    expect(r.pair().revision).not.toBe(initial.revision);
    expect(r.pair().judgment).toBe(initial.judgment);
    const edited = r.pair().revision;

    const reply = {
      ...message('B', '3.000000', '2.000000'),
      author: identity('other'),
    };
    r.f.write(reply);
    await r.tick();
    expect(r.pair().revision).not.toBe(edited);
    const appended = r.pair().revision;
    r.f.write({
      ...edits(reply, reply.markup!.text!),
      author: identity('person'),
    });
    await r.tick();
    expect(r.pair().revision).not.toBe(appended);
    expect(r.marker()).toMatchObject({ version: null, accessEpoch: null });
    expect(calls).toHaveBeenCalledTimes(1);

    r.f.access('B', false, 2);
    expect(r.joined()).toBe(false);
    const scrubbed = r.f.db.read((db) =>
      db
        .select()
        .from(groupingJudgments)
        .where(eq(groupingJudgments.id, initial.judgment!))
        .get()!,
    );
    expect(scrubbed.decision).toBeNull();
    r.f.access('B', true, 3);
    await r.tick();
    expect(calls).toHaveBeenCalledTimes(1);
    r.setVector(r.vector(0.9));
    r.wake();
    await r.tick();
    expect(r.pair().judgment).not.toBe(initial.judgment);
    expect(r.marker()).toBeUndefined();
    expect(calls).toHaveBeenCalledTimes(2);
  } finally {
    const stopped = r.f.jobs.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    await stopped;
  }
});

test('an unchanged answer picks up changed vector-only proof without rewriting its manifest', async () => {
  const calls = vi.fn((_input: string, ids: string[]) => same(ids));
  const r = readinessPair(scripted(calls));
  try {
    r.f.channel('PROOF');
    const witness = r.f.write(message('PROOF', '3.000000'));
    await r.tick();
    r.setVector(r.vector(0.8));
    r.wake();
    await r.tick();
    const { judgment, revision } = r.pair();
    const saved = () =>
      r.f.db.read((db) =>
        db
          .select()
          .from(groupingJudgments)
          .where(eq(groupingJudgments.id, judgment!))
          .get(),
      );
    const historical = saved();
    const edge = r.effects();
    const ready = r.vector(0.9, 2);
    if (ready.status !== 'ready') throw new Error('Expected fake vector');
    await r.change({ ...ready, support: r.f.proof(witness)[0]! });
    expect(r.pair()).toMatchObject({ judgment, revision });
    expect(saved()).toEqual(historical);
    expect(r.effects()).not.toEqual(edge);
    expect(r.support('proof').map(({ ref }) => ref)).toContain(
      'source-message:' + witness,
    );
    expect(calls).toHaveBeenCalledTimes(1);
    expect(groupingClock(r.f).judgeProgress).toBe(1);
  } finally {
    await stopGrouping(r.f);
  }
});

function readinessBacklog(f: ReturnType<typeof fixture>, count: number) {
  const rows = Array.from({ length: count }, (_, i) => {
    const id = 'waiting-part-' + i;
    return {
      id,
      key: workKey('similarity', id),
      latest: i === 0 ? -1 : Math.floor(i / 2),
    };
  });
  f.db.transaction(({ db }) => {
    db.run(
      sql`UPDATE ai_order_clock SET seeded = 1, vector_ms = 9000, judge_ms = 7000`,
    );
    for (const { id, key, latest } of [
      ...rows,
      {
        id: 'settled',
        key: workKey('similarity', 'settled'),
        latest: count,
      },
    ]) {
      if (latest >= 0) {
        db.run(sql`INSERT INTO conversation_units
          (id, source_id, place_id, kind, structural_key, start, end, start_ms, end_ms)
          VALUES (${id}, 'test-source', 'A', 'standalone', ${id}, '0', '0', 0, ${latest})`);
        db.run(
          sql`INSERT INTO conversation_grouping_parts VALUES (${id}, ${id}, ${id}, 0, ${latest})`,
        );
      }
      db.insert(groupingWork)
        .values({
          key,
          kind: 'similarity',
          operands: { kind: 'similarity', part: id },
          generation: 0,
          state: id === 'settled' ? 'none' : 'pending_vectors',
          raw: [],
          admitted: [],
          guards: [],
        })
        .run();
    }
  });
  return rows.sort((a, b) => b.latest - a.latest || a.key.localeCompare(b.key));
}

test.each([false, true])(
  'readiness scope resumes the last committed key (budget exhausted: %s)',
  async (yieldEarly) => {
    groupingTime();
    const dir = mkdtempSync(join(tmpdir(), 'similarity-readiness-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'db');
    const noCall = vi.fn(async () => ({ kind: 'finished' as const }));
    const cap = yieldEarly ? 1 : 32;
    const clock = vi.spyOn(performance, 'now');
    let monotonic = 0;
    clock.mockImplementation(() => (monotonic += yieldEarly ? 11 : 0));
    let next: unknown;
    const f = timedGrouping(
      noCall,
      (event) => {
        if (event.event !== 'commit' || event.type !== groupingType('scope'))
          return;
        next = JSON.parse(groupingCarriers(f, 'scope')[0]!.payload);
        void f.jobs.stop();
      },
      file,
    );
    const rows = readinessBacklog(f, 66);
    f.db.transaction((tx) => f.conversations.grouping!.similarityReady(tx));
    expect(groupingClock(f)).toMatchObject({
      vectorMs: 0,
      vectorProgress: 1,
      judgeMs: 7000,
      judgeProgress: 0,
      seeded: true,
    });
    const discoveries = (db: ApplicationDatabase) =>
      db.read((r) =>
        r
          .all<{ part: string }>(
            sql`SELECT json_extract(payload, '$.id') AS part
      FROM jobs WHERE type = ${groupingType('discover')} ORDER BY id`,
          )
          .map(({ part }) => part),
      );
    f.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(next).toEqual({
        mode: 'similarity-readiness',
        cursor: { key: rows[cap - 1]!.key, latest: rows[cap - 1]!.latest },
      });
      expect(discoveries(f.db)).toEqual(rows.slice(0, cap).map(({ id }) => id));
    } finally {
      await stopGrouping(f);
    }
    cleanup.pop()!();
    clock.mockReturnValue(0);
    const reopened = timedGrouping(noCall, undefined, file, false);
    reopened.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(discoveries(reopened.db)).toEqual(rows.map(({ id }) => id));
      expect(groupingCarriers(reopened, 'scope')).toEqual([]);
      expect(groupingCarriers(reopened, 'seed')).toEqual([]);
      expect(noCall).not.toHaveBeenCalled();

      const currentClock = groupingClock(reopened);
      reopened.db.transaction((tx) =>
        reopened.conversations.grouping!.similarityReady(tx),
      );
      expect(groupingCarriers(reopened, 'scope')).toEqual([]);
      expect(groupingClock(reopened)).toEqual(currentClock);
    } finally {
      await stopGrouping(reopened);
    }
  },
);

test.runIf(process.env.GROUPING_READINESS_TIMINGS === '1')(
  'reports writer-permit hold times for readiness with a synthetic backlog',
  async () => {
    groupingTime();
    const scope: number[] = [];
    const callback: number[] = [];
    let lastMs = 0;
    const f = timedGrouping(
      async () => ({ kind: 'finished' }),
      (event) => {
        if (event.event === 'commit' && event.type === groupingType('scope'))
          scope.push(lastMs);
      },
      ':memory:',
      true,
      undefined,
      {
        beforeWrite: () => {
          const start = process.hrtime.bigint();
          return () => {
            lastMs = Number(process.hrtime.bigint() - start) / 1e6;
          };
        },
      },
    );
    readinessBacklog(f, 1024);
    for (let i = 0; i < 64; i++) {
      f.db.transaction((tx) =>
        f.jobs.retireUnclaimed(
          tx,
          groupingType('scope') + ':similarity-readiness',
        ),
      );
      f.db.transaction((tx) => f.conversations.grouping!.similarityReady(tx));
      callback.push(lastMs);
    }
    f.jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(20_000);
      expect(groupingCarriers(f, 'scope')).toEqual([]);
      for (const [name, samples] of [
        ['readiness transaction', callback],
        ['scope commits', scope],
      ] as const) {
        samples.sort((a, b) => a - b);
        expect(samples.length).toBeGreaterThan(0);
        process.stdout.write(
          `${name} n=${samples.length} p95=${samples[Math.ceil(samples.length * 0.95) - 1]!.toFixed(3)} ms max=${samples.at(-1)!.toFixed(3)} ms\n`,
        );
      }
    } finally {
      await stopGrouping(f);
    }
  },
);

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
      {
        ...identity('person'),
        kind: 'person',
        link: null,
        sourceVersion: version(1),
      },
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
      expect(prompt).toMatch(/^grouping-split:v3/u);
      if (++calls === 1) throw new Error('Synthetic failed split attempt');
      await retryBarrier;
      return { segments: [{ messageIds: ids, outcome: 'one outcome' }] };
    }),
  );
  f.channel('A');
  const drafts = Array.from({ length: 5 }, (_, i) =>
    message('A', `${i + 1}.000000`),
  );
  const ids = drafts.slice(0, 4).map((draft) => f.write(draft));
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
    const currentPair = () =>
      f.db.read((db) =>
        db
          .select({ work: groupingWork, saved: groupingJudgments })
          .from(groupingWork)
          .leftJoin(
            groupingJudgments,
            eq(groupingWork.judgment, groupingJudgments.id),
          )
          .where(eq(groupingWork.kind, 'pair'))
          .all(),
      );
    f.jobs.start();
    try {
      const [initial] = await vi.waitFor(
        () => {
          expect(f.read(ba)).toMatchObject({
            row: { visibleMessageIds: [a, b] },
          });
          const pair = currentPair();
          expect(pair).toMatchObject([
            {
              work: { state: 'judged' },
              saved: { decision: { relation: 'same' } },
            },
          ]);
          return pair;
        },
        { timeout: 3500 },
      );
      expect(f.conversation(a)).toBe(f.conversation(b));
      const { work, saved } = initial!;
      // Run the same obligation again without changing its input. A reused
      // answer advances the work generation without saving a new judgment.
      f.db.transaction((tx) =>
        f.jobs.enqueue(tx, {
          type: groupingType('judge'),
          key: work.key,
          payload: work.operands,
          priority: f.jobs.tuning.maxBasePriority,
        }),
      );
      await vi.waitFor(
        () => {
          const pair = currentPair();
          expect(pair).toMatchObject([
            {
              work: { key: work.key, state: 'judged' },
              saved,
            },
          ]);
          // Discovery can enqueue another repeat before this poll runs.
          expect(pair[0]!.work.generation).toBeGreaterThan(work.generation);
          expect(calls).toBe(1);
        },
        { timeout: 3500 },
      );

      f.write(edits(draft, 'Still cites A, but reconsider the outcome'));
      const { materialRef, observedVersion } = f.db.read((db) =>
        readMaterialEvidence(db, 'source-message:' + b),
      );
      await vi.waitFor(
        () => {
          const pair = currentPair();
          expect(pair).toMatchObject([
            {
              work: { key: work.key, state: 'judged' },
              saved: {
                decision: { relation },
                manifest: expect.arrayContaining([
                  expect.objectContaining({ materialRef, observedVersion }),
                ]),
              },
            },
          ]);
          expect(pair[0]!.saved!.id).not.toBe(saved!.id);
        },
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
      { ...author, kind: 'person', link: null, sourceVersion: version(1) },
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
    { timeout: 20_000 },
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
      { ...author, kind: 'person', link: null, sourceVersion: version(1) },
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

test('an unchanged grouping pair waits for its own route and dispatches once', async () => {
  const reason = 'needs-setup:route:grouping-judge';
  let ready = false;
  let calls = 0;
  const decide = scripted((_prompt, ids) => {
    calls++;
    return same(ids);
  });
  const judge: GroupingJudge = async (...args) =>
    ready ? decide(...args) : blocked(reason);
  const f = groupingFixture(judge);
  f.channel('A');
  f.channel('B');
  f.write(message('A', '1.000000'));
  f.write(citing('B', '2.000000', 'A/1.000000'));
  const pair = () =>
    f.db.read((db) =>
      db.all<{ id: number; state: string; error: string; claims: number }>(sql`
    SELECT j.id, j.state, j.last_error AS error, count(a.id) AS claims FROM jobs j
    LEFT JOIN job_attempts a ON a.job_id = j.id
    WHERE j.type = 'conversations.grouping.judge' AND json_extract(j.payload, '$.kind') = 'pair'
    GROUP BY j.id ORDER BY j.id
  `),
    );
  f.jobs.start();
  try {
    // Discovery can ask for the pair again while its first job is running. The
    // queue then completes that job as coalesced and parks one successor (#97).
    await vi.waitFor(() => expect(pair().at(-1)?.state).toBe('blocked'), {
      timeout: 20_000,
    });
    await groupingIdle(f);
    const parked = pair();
    const waiting = parked.at(-1)!;
    expect(waiting.state).toBe('blocked');
    for (const row of parked.slice(0, -1))
      expect(row).toMatchObject({ state: 'done', error: 'coalesced' });
    f.db.transaction((tx) => {
      f.jobs.unblock(tx, 'needs-setup:route:summary');
      f.conversations.authorsChanged(tx, [identity('author')]);
    });
    await groupingIdle(f);
    expect(pair()).toEqual(parked);
    expect(calls).toBe(0);
    ready = true;
    f.db.transaction((tx) => f.jobs.unblock(tx, reason));
    await groupingIdle(f);
    expect(pair()).toEqual([
      ...parked.slice(0, -1),
      {
        id: waiting.id,
        state: 'done',
        error: null,
        claims: waiting.claims + 1,
      },
    ]);
    expect(calls).toBe(1);
  } finally {
    await f.jobs.stop();
  }
});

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
        {
          ...identity(name),
          kind: 'person',
          link: null,
          sourceVersion: version(1),
        },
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

test('a split window that was answered is not asked again when an outcome finishes', async () => {
  let asked = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      asked++;
      return { segments: [{ messageIds: ids, outcome: 'Rollout' }] };
    }),
  );
  f.channel('A');
  const ids = Array.from({ length: 5 }, (_, i) =>
    f.write(message('A', `${i + 1}.000000`)),
  );
  f.jobs.start();
  try {
    await groupingIdle(f);
    expect(asked).toBe(1);
    f.db.transaction((tx) =>
      f.conversations.reconsiderAfterOutcome(tx, f.conversation(ids[0]!), [
        ids[4]!,
      ]),
    );
    await groupingIdle(f);
    expect(asked).toBe(1);
    expect(
      f.db.read((db) => db.select().from(groupingAfterOutcome).all()),
    ).toEqual([{ message: ids[4], checked: true }]);
  } finally {
    await f.jobs.stop();
  }
});

test('a cut whose messages read the same is not rechecked twice', async () => {
  let asked = 0;
  const f = groupingFixture(
    scripted((_prompt, ids) => {
      asked++;
      return {
        segments: [
          { messageIds: [ids[0]], outcome: 'Rollout' },
          {
            messageIds: [ids[1]],
            outcome: 'Hiring',
            relation: 'unrelated',
            supportingMessageIds: [],
          },
        ],
      };
    }),
  );
  f.channel('A');
  const root = f.write(message('A', '1.000000'));
  const later = f.write(message('A', '2.000000'));
  const shared = f.conversation(root);
  f.db.transaction((tx) =>
    f.conversations.reconsiderAfterOutcome(tx, shared, [later]),
  );
  const refreshBody = async () => {
    f.db.transaction((tx) => f.conversations.messageBodyChanged(tx, later));
    await groupingIdle(f);
  };
  f.jobs.start();
  try {
    await groupingIdle(f);
    expect(asked).toBe(1);
    await refreshBody();
    expect(asked).toBe(2);
    await refreshBody();
    expect(asked).toBe(2);
    expect(f.conversation(later)).not.toBe(shared);
  } finally {
    await f.jobs.stop();
  }
});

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
    expect(
      f.db.read((db) =>
        db
          .select()
          .from(groupingWork)
          .where(eq(groupingWork.kind, 'split'))
          .all(),
      ),
    ).toEqual([expect.objectContaining({ state: 'dirty' })]);
    expect(groupingCarriers(f, 'judge')).toEqual([]);
    const [frontier] = channelFrontiers(f);
    expect(frontier).toMatchObject({ place: 'LONG' });
    expect(frontier!.coveredFrontier).toBe(frontier!.inputFrontier);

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
  bypassValidation = false,
): GeneratedOptions {
  return {
    priority: () => 0,
    async generate(_job, task, prompt, schema) {
      const raw = await script(task, prompt);
      return {
        kind: 'result',
        value: bypassValidation
          ? (raw as z.output<typeof schema>)
          : schema.parse(raw),
        provenance: {
          task,
          provider: 'scripted',
          model: 'test',
          profileId: 'fast',
          profileRevision: 1,
        },
      };
    },
  };
}
const shortOutput = {
  title: 'Rollout',
  summary: 'Rollout synopsis',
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

test.each([false, true])(
  'debounces ten stored messages per task with split burst = %s',
  async (split) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10_000);
    const calls = vi.fn<(task: string) => typeof shortOutput>(() => ({
      ...shortOutput,
      summary: 'Rollout synopsis',
    }));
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
      expect(calls).toHaveBeenCalledTimes(split ? 1 : 0);
      expect(generatedSlots(f, address!).summary).toMatchObject({
        state: split ? 'set' : 'pending',
        stale: split,
      });
      await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
      expect(
        calls.mock.calls.filter(([task]) => task === shortTask),
      ).toHaveLength(split ? 2 : 1);
      const slots = generatedSlots(f, address!);
      expect(slots.summary).toMatchObject({
        state: 'set',
        stale: false,
        provenance: {
          messagesRead: ids.map((id) => ({ id, version: 1 })),
          profileId: 'fast',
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

test('an ordinary update keeps permitted stale text and refreshes through one successor', async () => {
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
    model(async () => {
      if (++summaryCalls === 1) await first;
      else await successor;
      return { ...shortOutput, summary: '**Snapshot** ' + summaryCalls };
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
    const appended = f.write(message('C1', '14.000001', '1.000001'));
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(summaryCalls).toBe(1);
    releaseFirst();
    // Keep the replacement in its own held call long enough to observe the commit log.
    await vi.advanceTimersByTimeAsync(5);
    expect(summaryCalls).toBe(2);
    const commits = f.db.read((db) =>
      db.all<{ outcome: string }>(sql`
      SELECT a.outcome FROM job_attempts a JOIN jobs j ON a.job_id=j.id
      WHERE j.type='conversations.conversation-properties' ORDER BY a.job_id`),
    );
    expect(commits.map(({ outcome }) => outcome)).toContain('committed-stale');
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: true,
      value: '**Snapshot** 1',
      provenance: {
        messagesRead: expect.arrayContaining([{ id, version: 1 }]),
      },
    });
    expect(fts(f, address, 'summary')).toBe('Snapshot 1');
    const captured = privateSummary(f, address).provenance?.details;
    expect(captured).toMatchObject({
      coverage: {
        excerpts: expect.arrayContaining([
          {
            id,
            bodyRevision: { kind: 'original', observation: 1 },
            sourceExtent: 9,
            partial: false,
          },
        ]),
      },
    });
    expect(JSON.stringify(captured)).not.toContain(appended);
    releaseSuccessor();
    await vi.advanceTimersByTimeAsync(5);
    expect(generatedSlots(f, address).summary).toMatchObject({
      stale: false,
      value: '**Snapshot** 2',
    });
    expect(fts(f, address, 'summary')).toBe('Snapshot 2');
    expect(
      JSON.stringify(privateSummary(f, address).provenance?.details),
    ).toContain(appended);
    await modelTurn();
    expect(summaryCalls).toBe(2);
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
    model(async (_task, prompt) => {
      prompts.push(prompt);
      const privateInput = prompt.includes('classified private text');
      if (holdNext) {
        holdNext = false;
        await held;
      }
      if (prompt.includes('unrelated marker'))
        return { ...shortOutput, summary: 'Independent synopsis' };
      return {
        ...shortOutput,
        summary: privateInput ? 'Classified synopsis' : 'Public synopsis',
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
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(prompts.slice(promptCount)).toHaveLength(1);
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
    expect(prompts.slice(promptCount)).toHaveLength(1);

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
    expect(prompts.slice(promptCount)).toHaveLength(1);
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
    model((_task, prompt) => {
      const joined = prompt.includes('secondary marker');
      return {
        ...shortOutput,
        summary: joined ? 'Joint synopsis' : 'Single synopsis',
        outcome: joined ? 'Enjoined goal' : null,
      };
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
    model(() => ({ ...shortOutput, summary: 'Long summary' })),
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
    const ids = records.map((record) => f.write(record));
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
    model(() => ({ ...shortOutput, summary: 'Joined discussion' })),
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
    const calls = vi.fn<(task: string) => typeof shortOutput>(() => ({
      ...shortOutput,
      summary: 'Gate synopsis',
    }));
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
        ('conversations.conversation-properties') ORDER BY id`),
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
      expect(calls).toHaveBeenCalledTimes(1);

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
      const parked = jobs().slice(-1);
      expect(parked).toHaveLength(1);
      if (offline === 'expiry') {
        expect(parked.every(({ state }) => state === 'done')).toBe(true);
        expect(calls).toHaveBeenCalledTimes(2);
        gate();
        await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
        expect(calls).toHaveBeenCalledTimes(2);
        return;
      }
      expect(
        parked.every(
          ({ state, blocked_reason }) =>
            state === 'blocked' &&
            blocked_reason === 'conversation-source-held:test-source',
        ),
      ).toBe(true);
      expect(calls).toHaveBeenCalledTimes(1);
      gate();
      await vi.advanceTimersByTimeAsync(10);
      expect(
        jobs()
          .slice(-1)
          .map(({ id, state }) => ({ id, state })),
      ).toEqual(parked.map(({ id }) => ({ id, state: 'done' })));
      expect(calls).toHaveBeenCalledTimes(2);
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

test('history pages can publish a Browse prefix but defer generation to the quiet refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const calls = vi.fn(() => ({ ...shortOutput, summary: 'Imported synopsis' }));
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
            sql`SELECT count(*) AS n FROM jobs WHERE type IN ('conversations.conversation-properties')`,
          )[0]!.n,
      );
    const projectedRows = () =>
      f.db.read((db) => db.select().from(conversationProjectedRows).all());
    const id = f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      const { id } = f.writeStored(tx, first);
      for (let i = 2; i <= 10; i++)
        f.writeStored(tx, message('HISTORY', i + '.000001', '1.000001'));
      return id;
    });
    expect(readJobs()).toBe(0);
    expect(projectedRows()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(251);
    f.db.transaction((tx) => {
      f.records.markHistoryPage(tx);
      f.writeStored(tx, message('HISTORY', '11.000001', '1.000001'));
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
    ).toEqual([{ state: 'blocked' }]);
    f.db.transaction((tx) => {
      tx.db.update(slackHistoryRuns).set({ phase: 'done' }).run();
      f.records.historyFinished(tx);
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(readJobs()).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(projectedRows()).toHaveLength(1);
    expect(readJobs()).toBe(1);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(calls).toHaveBeenCalledTimes(1);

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
      f.writeStored(tx, {
        ...first,
        sourceVersion: { kind: 'edited', edited: '11.000001' },
        markup: { ...first.markup!, text: 'Edited historical input' },
      });
    });
    expect(readJobs()).toBe(1);
    const marker = () =>
      f.db.read(
        (db) =>
          db.select().from(conversationProjectionGeneration).get()!.position,
      );
    const before = marker();
    expect(scope()).toEqual({ kind: 'catching_up' });
    expect(marker()).toBe(before);
    await vi.advanceTimersByTimeAsync(251);
    expect(marker()).toBeGreaterThan(before);
    expect(scope()).toMatchObject({ kind: 'row', scope: { address } });
    expect(readJobs()).toBe(2);
    await vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(generatedSlots(f, address).summary).toMatchObject({
      state: 'set',
      stale: false,
      provenance: {
        messagesRead: expect.arrayContaining([{ id, version: 2 }]),
      },
    });
  } finally {
    const stopped = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  }
});

const inertGeneration: GeneratedOptions = {
  priority: () => 0,
  modelConfigured: () => false,
  async generate() {
    return blocked('no-provider');
  },
};

function replayTables(f: ReturnType<typeof fixture>) {
  return f.db.read((db) => ({
    replay: db
      .select({
        rows: conversationReplay.rows,
        basis: conversationReplay.basis,
        position: conversationReplay.position,
      })
      .from(conversationReplay)
      .get(),
    generation: db.select().from(conversationProjectionGeneration).get(),
    rows: db
      .select()
      .from(conversationProjectedRows)
      .orderBy(conversationProjectedRows.address)
      .all(),
    members: db
      .select()
      .from(conversationProjectedMembers)
      .orderBy(
        conversationProjectedMembers.address,
        conversationProjectedMembers.ordinal,
      )
      .all(),
    retirements: db.all(
      sql`SELECT * FROM conversation_addresses ORDER BY address`,
    ),
    cohorts: db
      .select()
      .from(conversationAddressMembers)
      .orderBy(
        conversationAddressMembers.position,
        conversationAddressMembers.address,
        conversationAddressMembers.messageId,
      )
      .all(),
  }));
}

function progress(f: ReturnType<typeof fixture>) {
  const encoded = f.db.read(
    (db) =>
      db
        .select({ progress: conversationReplay.workProgress })
        .from(conversationReplay)
        .get()?.progress,
  );
  return encoded
    ? (JSON.parse(encoded) as {
        phase: string;
        target: number;
        ordinal: number;
        cursor: number;
      })
    : null;
}

test('stepped legacy hydration, historical retirement and final observers match synchronous replay', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'prefix-equivalence-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'base.sqlite');
  const copy = join(directory, 'sync.sqlite');
  const seed = fixture(filename);
  seed.channel('PUBLIC-A');
  seed.channel('PUBLIC-B');
  seed.channel('PRIVATE', 'private-channel');
  const a = seed.write(message('PUBLIC-A', '1.000001'));
  const b = seed.write(message('PUBLIC-B', '2.000001'));
  const c = seed.write(message('PRIVATE', '3.000001'));
  const bAddress = seed.address(b);
  const cAddress = seed.address(c);
  const left = seed.conversation(a);
  const right = seed.conversation(b);
  seed.conversations.merge(
    [left, right],
    [{ left, right, bundles: seed.proof(c) }],
  );
  seed.access('PRIVATE', false, 2);
  // Use a pre-basis record with the original row shape on both copies.
  seed.db.transaction((tx) => {
    tx.db.update(conversationReplay).set({ basis: null }).run();
    tx.db.run(sql`UPDATE conversation_replay SET rows = (
      SELECT json_group_array(json_remove(value, '$.mergeOrigins')) FROM json_each(rows)
    )`);
  });
  cleanup.pop()!(); // Close before copying the database; do not copy its WAL.
  copyFileSync(filename, copy);
  const reference = fixture(copy, false);
  const expectedEffects: unknown[] = [];
  reference.db.transaction((tx) =>
    project(
      tx,
      viewer,
      (changed, retired, imported, reshaped, transfers, growth) => {
        expectedEffects.push({
          changed: changed.map(({ id }) => id).sort(),
          retired: retired.map(({ id }) => id).sort(),
          imported,
          reshaped: [...reshaped].sort(),
          transfers,
          growth,
        });
      },
    ),
  );
  const phases: string[] = [];
  const stepped = fixture(
    filename,
    false,
    true,
    now,
    undefined,
    undefined,
    undefined,
    inertGeneration,
    {
      trace(tag, commit) {
        phases.push(tag.phase);
        commit();
      },
    },
  );
  const old = replayTables(stepped);
  const effects: unknown[] = [];
  stepped.conversations.observeProjection({
    reconcile(tx, change) {
      stepped.db.afterCommit(tx, () =>
        effects.push({
          changed: [...change.changed].sort(),
          retired: [...change.retired].sort(),
          imported: [],
          reshaped: [...change.reshaped].sort(),
          transfers: change.transfers,
          growth: change.growth,
        }),
      );
    },
    admitNewMessages() {},
    project: () => ({}),
    wakeSource() {},
    seed() {},
  });
  stepped.jobs.start();
  try {
    await vi.waitFor(() => expect(progress(stepped)?.phase).toBe('basis'));
    expect(replayTables(stepped)).toEqual(old);
    expect(effects).toEqual([]);
    const binding = stepped.db.read(currentConversationBinding)!;
    expect(
      stepped.db.read((db) => currentConversationMessage(db, binding, c)),
    ).toBeUndefined();
    expect(
      stepped.db.read((db) => currentConversationPlace(db, binding, 'PRIVATE')),
    ).toBeUndefined();
    await vi.waitFor(() => expect(phases.at(-1)).toBe('publish'), {
      timeout: 8000,
    });
    expect(phases).toEqual(
      expect.arrayContaining([
        'handoff',
        'basis',
        'hydrate',
        'transition',
        'serving',
      ]),
    );
    expect(progress(stepped)).toBeNull();
    expect(replayTables(stepped)).toEqual(replayTables(reference));
    expect(effects).toEqual(expectedEffects);
    expect(stepped.read(bAddress)).toEqual(reference.read(bAddress));
    expect(stepped.read(cAddress)).toEqual(reference.read(cAddress));
  } finally {
    await stepped.jobs.stop();
  }
});

test('same-head recovery resumes work, fences revocation and retains its target for topology appends', async () => {
  const turns: { ordinal: number; phase: string; target: number }[] = [];
  const directory = mkdtempSync(join(tmpdir(), 'same-head-recovery-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'fixture.sqlite');
  const open = (bind: boolean) =>
    fixture(
      filename,
      bind,
      true,
      now,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        trace(tag, commit) {
          turns.push(tag);
          commit();
        },
      },
    );
  let f = open(true);
  f.channel('PUBLIC-A');
  f.channel('PUBLIC-B');
  f.channel('PRIVATE', 'private-channel');
  const a = f.write(message('PUBLIC-A', '1.000001'));
  const b = f.write(message('PUBLIC-B', '2.000001'));
  const witness = f.write(message('PRIVATE', '3.000001'));
  const left = f.conversation(a),
    right = f.conversation(b);
  f.conversations.merge(
    [left, right],
    [{ left, right, bundles: f.proof(witness) }],
  );
  const merged = f.address(a);
  expect(f.address(b)).toBe(merged);
  // Stored permission changed without a history append. Simulate recovery with
  // position == head; no changed history suffix can trigger this rebuild.
  f.db.transaction((tx) => {
    tx.db
      .update(sourcePlaceAccess)
      .set({ visible: false, epoch: 1 })
      .where(eq(sourcePlaceAccess.place, 'PUBLIC-A'))
      .run();
    f.conversations.bindingChanged(tx, identity('').sourceId);
  });
  f.jobs.start();
  try {
    await vi.waitFor(() => expect(progress(f)?.phase).toBe('timeline'));
    const sameHead = progress(f)!.target;
    expect(replayTables(f).generation?.position).toBe(sameHead);
    const checkpoint = progress(f)!;
    await f.jobs.stop();
    // Remove the scheduled successor so only startup recovery can start it.
    f.db.transaction((tx) =>
      f.jobs.retireUnclaimed(tx, 'conversations.refresh:installation'),
    );
    cleanup.pop()!();
    f = open(false);
    expect(progress(f)).toEqual(checkpoint);
    f.jobs.start();
    await vi.waitFor(() =>
      expect(turns[1]).toMatchObject({
        phase: checkpoint.phase,
        ordinal: checkpoint.ordinal,
        target: checkpoint.target,
      }),
    );
    // Revoke the only join proof between steps. The original work must not
    // publish, even though historical access once admitted the merge.
    f.access('PRIVATE', false, 2);
    const binding = f.db.read(currentConversationBinding)!;
    expect(
      f.db.read((db) => currentConversationMessage(db, binding, witness)),
    ).toBeUndefined();
    expect(
      f.db.read((db) => currentConversationPlace(db, binding, 'PRIVATE')),
    ).toBeUndefined();
    await vi.waitFor(
      () =>
        expect(turns.filter(({ phase }) => phase === 'handoff')).toHaveLength(
          2,
        ),
      { timeout: 3000 },
    );
    const target = progress(f)!.target;
    expect(target).toBeGreaterThan(sameHead);
    const appended = f.write(message('PUBLIC-B', '9000.000001'));
    await vi.waitFor(
      () => expect(turns.some(({ phase }) => phase === 'publish')).toBe(true),
      { timeout: 6000 },
    );
    expect(turns.find(({ phase }) => phase === 'publish')?.target).toBe(target);
    const published = replayTables(f);
    expect(published.generation?.position).toBe(target);
    expect(published.members.map(({ messageId }) => messageId)).toEqual([b]);
    expect(
      published.rows.every(({ explanations }) => explanations.length === 0),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(
        replayTables(f).members.map(({ messageId }) => messageId),
      ).toContain(appended),
    );
  } finally {
    await f.jobs.stop();
  }
});

test('expired rebuild claims and failed publication leave the last committed cursor and effects intact', async () => {
  let offset = 0;
  let expireAdmission = true;
  let observerFault: 'lease' | 'rollback' | undefined = 'lease';
  const events: JobEvent[] = [];
  const attempts: { phase: string; ordinal: number; cursor: number }[] = [];
  const timers = new Set<() => void>();
  const expire = () => {
    offset += 60_000;
    for (const arm of timers) arm();
  };
  const f = fixture(
    ':memory:',
    true,
    true,
    now,
    undefined,
    undefined,
    undefined,
    inertGeneration,
    {
      options: {
        clock: {
          now: () => Date.now() + offset,
          timer(ms, fn) {
            const due = Date.now() + offset + ms;
            let handle: ReturnType<typeof setTimeout>;
            const arm = () => {
              clearTimeout(handle);
              handle = setTimeout(
                () => {
                  timers.delete(arm);
                  fn();
                },
                Math.max(0, due - Date.now() - offset),
              );
            };
            timers.add(arm);
            arm();
            return () => {
              timers.delete(arm);
              clearTimeout(handle);
            };
          },
        },
        log(event) {
          if (event.type !== 'conversations.refresh') return;
          events.push(event);
          if (event.event === 'claim' && expireAdmission) {
            expireAdmission = false;
            expire();
          }
        },
      },
      trace(tag, commit) {
        attempts.push(tag);
        commit();
      },
    },
  );
  f.channel('PUBLIC-A');
  f.channel('PUBLIC-B');
  f.channel('WITNESS');
  const a = f.write(message('PUBLIC-A', '1.000001'));
  const b = f.write(message('PUBLIC-B', '2.000001'));
  const witnessInput = message('WITNESS', '3.000001');
  const witness = f.write(witnessInput);
  const left = f.conversation(a),
    right = f.conversation(b);
  f.conversations.merge(
    [left, right],
    [{ left, right, bundles: f.proof(witness) }],
  );
  expect(f.address(a)).toBe(f.address(b));
  const old = replayTables(f);
  f.db.transaction((tx) => {
    f.records.markHistoryPage(tx);
    f.records.message(
      tx,
      {
        ...witnessInput,
        sourceVersion: { kind: 'edited', edited: '4.000001' },
        markup: { ...witnessInput.markup!, text: 'Edited proof' },
      },
      now(),
      viewer,
    );
  });
  let observerCalls = 0;
  f.conversations.observeProjection({
    reconcile(tx) {
      if (observerFault === 'lease') {
        observerFault = 'rollback';
        expire();
      } else if (observerFault === 'rollback') {
        observerFault = undefined;
        throw new Error('synthetic publication failure');
      }
      f.db.afterCommit(tx, () => {
        observerCalls++;
      });
    },
    admitNewMessages() {},
    project: () => ({}),
    wakeSource() {},
    seed() {},
  });
  f.jobs.start();
  try {
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.event === 'lease-recovery' &&
            event.outcome === 'lease-expired',
        ),
      ).toBe(true),
    );
    expect(attempts).toEqual([]);
    expect(progress(f)).toBeNull();
    await vi.waitFor(() => expect(observerFault).toBe('rollback'), {
      timeout: 9000,
    });
    const saved = progress(f);
    expect(saved?.phase).toBe('publish');
    expect(replayTables(f)).toEqual(old);
    expect(observerCalls).toBe(0);
    await vi.waitFor(
      () => expect(observerFault, JSON.stringify(events)).toBeUndefined(),
      {
        timeout: 5000,
      },
    );
    expect(progress(f)).toEqual(saved);
    expect(replayTables(f)).toEqual(old);
    expect(observerCalls).toBe(0);
    await vi.waitFor(() => expect(progress(f)).toBeNull(), { timeout: 5000 });
    const publications = attempts.filter(({ phase }) => phase === 'publish');
    expect(publications).toHaveLength(3);
    expect(publications[1]).toEqual(publications[0]);
    expect(publications[2]).toEqual(publications[0]);
    expect(observerCalls).toBe(1);
    expect(
      replayTables(f).members.find(({ messageId }) => messageId === a)?.address,
    ).not.toBe(
      replayTables(f).members.find(({ messageId }) => messageId === b)?.address,
    );
  } finally {
    await f.jobs.stop();
  }
}, 25000);

function modelFixture(options: GeneratedOptions) {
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
    options,
  );
  f.jobs.start();
  f.channel('C1');
  return f;
}

async function stopModel(f: ReturnType<typeof fixture>) {
  const stopped = f.jobs.stop();
  await vi.advanceTimersByTimeAsync(1);
  await stopped;
  vi.useRealTimers();
}

const modelTurn = () =>
  vi.advanceTimersByTimeAsync(generatedTuning.pauseMs + 10);
const generatedItem = (address: string) => ({
  itemKind: 'conversation',
  itemId: 'r-' + address,
});
function privateSummary(f: ReturnType<typeof fixture>, address: string) {
  return f.db.read((db) =>
    f.properties.readValue(db, generatedItem(address), 'summary'),
  );
}
function fts(f: ReturnType<typeof fixture>, address: string, name: string) {
  const ref = 'property:conversation:r-' + address + ':' + name;
  return f.db.read(
    (db) =>
      db.get<{ text: string }>(sql`
    SELECT text FROM property_text_fts WHERE property_ref = ${ref}
  `)?.text,
  );
}

test('skips generation when no normalized excerpt is usable', async () => {
  const calls = vi.fn();
  const onSkip = vi.fn();
  const f = modelFixture({ ...model(calls), onSkip });
  try {
    const id = f.write(message('C1', '1.000001'), null);
    f.write(message('C1', '2.000001', '1.000001'), {
      original: {},
      normalize: () => ({
        markdown: '\n  ',
        context: {},
        translation: { occurrences: [] },
      }),
    });
    await modelTurn();
    const address = f.address(id);
    expect(calls).not.toHaveBeenCalled();
    expect(onSkip).toHaveBeenCalledWith(shortTask, {
      missingNormalized: 1,
      unusable: 1,
      omitted: 0,
    });
    expect(generatedSlots(f, address).title).toEqual({
      state: 'pending',
      stale: false,
    });
    expect(privateSummary(f, address)).toMatchObject({
      state: 'pending',
      provenance: null,
    });
    expect(fts(f, address, 'summary')).toBeUndefined();
  } finally {
    await stopModel(f);
  }
});

test('indexes validated generated Markdown as plain text without destinations', async () => {
  const id = 'opaque-id';
  const target = { kind: 'account', id };
  const canonical = 'accomplice://accounts/' + id;
  const citation = 'Ask [account](ac-ref:r1) about **rollout**';
  let summary = citation;
  const prompts: string[] = [];
  const f = modelFixture({
    ...model((_task, prompt) => {
      prompts.push(prompt);
      return {
        ...shortOutput,
        summary,
        title: citation,
        state: 'See [tracking label](https://example.test/find-me-not)',
        outcome: '### Aim\n\n**Launch**',
        progress: '- Initial **testing**',
      };
    }, true),
    referencePermission: (tx, _sourceId, _viewer, target) =>
      target.kind === 'account' && target.id === id
        ? [f.properties.captureLastKnownMaterial(tx, 'test-permission:account')]
        : undefined,
  });
  try {
    f.db.transaction((tx) => {
      f.properties.materialChanged(tx, 'test-permission:account', 1);
      f.properties.materialAccessGained(tx, ['test-permission:account']);
    });
    const messageId = f.write(
      {
        ...message('C1', '1.000001'),
        markup: {
          text: 'Literal **legacy**',
          mentions: [],
          links: [],
          references: [],
        },
      },
      {
        original: {},
        normalize: () => ({
          markdown: '[source label](' + canonical + ')',
          context: {},
          translation: { occurrences: [{ kind: 'account', target }] },
        }),
      },
    );
    const normalizedOnly = f.write(
      { ...message('C1', '1.500001', '1.000001'), markup: undefined },
      {
        original: {},
        normalize: () => ({
          markdown: 'Normalized-only evidence',
          context: {},
          translation: { occurrences: [] },
        }),
      },
    );
    const address = f.address(messageId);
    await modelTurn();
    expect(prompts).toHaveLength(1);
    for (const prompt of prompts) {
      expect(prompt).toContain('Normalized-only evidence');
      expect(prompt).not.toContain('Literal **legacy**');
    }
    const accepted = generatedSlots(f, address).summary;
    expect(accepted).toMatchObject({
      value: 'Ask [@someone](' + canonical + ') about **rollout**',
      provenance: {
        messagesRead: [
          { id: messageId, version: 1 },
          { id: normalizedOnly, version: 1 },
        ],
      },
    });
    expect(accepted).not.toHaveProperty('provenance.coverage');
    expect(fts(f, address, 'summary')).toBe('Ask @someone about rollout');
    expect(fts(f, address, 'title')).toBe('Ask @someone about rollout');
    expect(fts(f, address, 'state')).toBe('See tracking label');
    expect(fts(f, address, 'outcome')).toBe('Aim Launch');
    expect(fts(f, address, 'progress')).toBe('Initial testing');
    const search = (word: string) =>
      f.db.read((db) =>
        f.properties.searchText(db, word, { itemKind: 'conversation' }),
      );
    expect(search('rollout')).toEqual([generatedItem(address)]);
    expect(search('"opaque-id"')).toEqual([]);
    expect(search('"find-me-not"')).toEqual([]);
    expect(
      f.db.read(
        (db) =>
          db.get<{ text: string }>(sql`
      SELECT text FROM property_text_fts
      WHERE property_ref LIKE ${'property:source-message:' + messageId + ':%'}
    `)?.text,
      ),
    ).toBe('Literal **legacy**');

    summary = 'Invalid [fabrication](ac-ref:r9)';
    f.write(message('C1', '2.000001', '1.000001'));
    await modelTurn();
    expect(privateSummary(f, address)).toMatchObject({
      state: 'set',
      stale: true,
    });
    expect(fts(f, address, 'summary')).toBe('Ask @someone about rollout');

    summary = citation;
    f.write(message('C1', '3.000001', '1.000001'));
    await modelTurn();
    expect(privateSummary(f, address).stale).toBe(false);

    // Simulate a previously accepted legacy slot, then use the normal stale
    // rebuild path. Only slots with accepted coverage get Markdown indexing.
    f.db.transaction((tx) =>
      tx.db.run(sql`
      UPDATE property_provenance
      SET details = json_remove(details, '$.coverage')
      WHERE property_ref = ${'property:conversation:r-' + address + ':summary'}
    `),
    );
    f.write(message('C1', '4.000001', '1.000001'));
    summary = '---';
    expect(privateSummary(f, address).stale).toBe(true);
    expect(fts(f, address, 'summary')).toBe(
      'Ask [@someone](' + canonical + ') about **rollout**',
    );
    await modelTurn();
    expect(privateSummary(f, address)).toMatchObject({
      state: 'set',
      stale: false,
    });
    expect(fts(f, address, 'summary')).toBeUndefined();
  } finally {
    await stopModel(f);
  }
});

test.each([
  'edit',
  'same revision',
  'clear',
  'deletion',
  'place loss',
] as const)(
  'a late result cannot restore replaced or withdrawn normalized text',
  async (change) => {
    let releaseOld!: () => void;
    let releaseFresh!: () => void;
    const old = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    const fresh = new Promise<void>((resolve) => {
      releaseFresh = resolve;
    });
    let calls = 0;
    const f = modelFixture({
      ...model(async () => {
        if (++calls === 1)
          return { ...shortOutput, summary: 'Accepted **wording**' };
        if (calls === 2) {
          await old;
          return { ...shortOutput, summary: 'Obsolete **wording**' };
        }
        await fresh;
        return { ...shortOutput, summary: 'Successor **wording**' };
      }),
      modelConfigured: () => true,
    });
    try {
      const initial = message('C1', '1.000001');
      const id = f.write(initial);
      const address = f.address(id);
      await modelTurn();
      expect(fts(f, address, 'summary')).toBe('Accepted wording');
      f.write(message('C1', '2.000001', '1.000001'));
      await modelTurn();
      expect(calls).toBe(2);

      if (change === 'edit')
        f.write({
          ...initial,
          sourceVersion: { kind: 'edited', edited: '3.000001' },
          markup: { ...initial.markup!, text: 'Replacement' },
        });
      else if (change === 'same revision')
        f.db.transaction((tx) =>
          tx.db
            .update(sourceMessageBodies)
            .set({ markdown: 'Replacement' })
            .where(eq(sourceMessageBodies.messageId, id))
            .run(),
        );
      else if (change === 'clear')
        f.db.transaction((tx) =>
          tx.db
            .delete(sourceMessageBodies)
            .where(eq(sourceMessageBodies.messageId, id))
            .run(),
        );
      else if (change === 'deletion')
        f.write({ ...initial, sourceVersion: { kind: 'deleted' } });
      else f.access('C1', false, 2);

      const withdrawn = change === 'deletion' || change === 'place loss';
      const expected = withdrawn ? undefined : 'Accepted wording';
      expect(fts(f, address, 'summary')).toBe(expected);
      releaseOld();
      await vi.advanceTimersByTimeAsync(5);
      expect(fts(f, address, 'summary')).toBe(expected);
      expect(privateSummary(f, address)).toMatchObject(
        withdrawn
          ? { state: 'pending', provenance: null }
          : { state: 'set', value: 'Accepted **wording**', stale: true },
      );
      if (!withdrawn) {
        await modelTurn();
        expect(calls).toBe(3);
        releaseFresh();
        await vi.advanceTimersByTimeAsync(5);
        expect(privateSummary(f, address)).toMatchObject({
          stale: false,
          value: 'Successor **wording**',
        });
        expect(fts(f, address, 'summary')).toBe('Successor wording');
      }
    } finally {
      releaseOld();
      releaseFresh();
      await stopModel(f);
    }
  },
);

test('installation detail is assembled after beforeCommit and synchronous post-commit writes', () => {
  const f = fixture();
  f.channel('CSETTLED');
  const id = f.write(message('CSETTLED', '10.000000'));
  const address = f.address(id);
  const putText = (tx: DatabaseTransaction, text: string) =>
    tx.db
      .update(sourceMessages)
      .set({ text })
      .where(eq(sourceMessages.id, id))
      .run();

  const prepared = f.db.transaction((tx) => {
    const prepared = f.conversations.prepareInstallationRead(tx, address);
    f.db.beforeCommit(tx, () => {
      putText(tx, 'Derived by the before-commit hook');
    });
    f.db.afterCommit(tx, () => {
      f.db.transaction((tx) => {
        const stored = tx.db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, id))
          .get();
        expect(stored?.text).toBe('Derived by the before-commit hook');
        putText(tx, 'Settled on the writer stack');
      });
    });
    return prepared;
  });

  expect(
    f.db.readCommitted((db) =>
      f.conversations.sealInstallationRead(db, address, prepared),
    ),
  ).toMatchObject({
    kind: 'row',
    row: {
      visibleMessageIds: [id],
      properties: { messageCount: { state: 'set', value: 1 } },
      messages: [{ id, text: 'Settled on the writer stack' }],
    },
  });
});

test('grouping keeps reference-only replies structurally but versions only normalized vector inputs', () => {
  let position = 0;
  const f = fixture(
    ':memory:',
    true,
    true,
    now,
    () => {
      throw new Error('Grouping model must stay off');
    },
    {
      changed: () => ++position,
      compare: () => ({ status: 'pending' }),
    },
  );
  const body = (markdown: string) => ({
    original: { blocks: [{ type: markdown }] },
    normalize: () => ({ markdown, context: {}, translation: {} }),
  });
  f.channel('launch');
  f.channel('Direct display', 'dm');
  const root = f.write(
    message('launch', '1.000001'),
    body('The **checkout-service** fails ✅'),
  );
  const reply = f.write(
    message('launch', '2.000001', '1.000001'),
    body('[Opaque](accomplice://accounts/Ufixture)'),
  );
  const dm = f.write(
    message('Direct display', '2.000002'),
    body('<https://example.test/item>'),
  );
  expect(f.conversation(reply)).toBe(f.conversation(root));
  const refresh = (id: string) =>
    f.db.transaction((tx) => {
      const member = tx.db
        .select()
        .from(conversationMembership)
        .where(eq(conversationMembership.messageId, id))
        .get()!;
      f.conversations.grouping!.unitsChanged(tx, [member.unitId], false, false);
      const part = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, id))
        .get()!;
      return f.conversations.grouping!.embeddingInput(tx.db, part.id);
    });
  expect(refresh(root)).toMatchObject({
    status: 'permitted',
    side: {
      places: ['launch'],
      messages: [{ text: 'The checkout-service fails ✅' }],
    },
  });
  const before = refresh(dm);
  expect(before).toMatchObject({
    status: 'permitted',
    side: { places: ['dm'], messages: [] },
  });
  f.db.transaction((tx) =>
    f.records.place(
      tx,
      {
        ...identity('Direct display'),
        type: 'dm',
        name: 'New display',
        sourceVersion: version(2),
      },
      now(),
      viewer,
    ),
  );
  expect(refresh(dm)).toEqual(before);
  const previous = refresh(root);
  f.db.transaction((tx) =>
    f.records.place(
      tx,
      {
        ...identity('launch'),
        type: 'channel',
        name: 'new-launch',
        sourceVersion: version(2),
      },
      now(),
      viewer,
    ),
  );
  const after = refresh(root);
  expect(after).toMatchObject({
    status: 'permitted',
    side: { places: ['new-launch'] },
  });
  expect(after).not.toEqual(previous);
});

test('a production body-only write refreshes generated excerpts and asks without a live reply', async () => {
  const calls = vi.fn<(task: string, prompt: string) => unknown>(
    () => shortOutput,
  );
  const f = modelFixture(model(calls));
  const row = message('C1', '1.000001');
  const write = (observation: number, markdown: string) =>
    f.write(
      { ...row, sourceVersion: { kind: 'original', observation } },
      {
        original: { blocks: [{ type: markdown }] },
        normalize: () => ({ markdown, context: {}, translation: {} }),
      },
    );
  try {
    const id = write(1, '**First**');
    const address = f.address(id);
    await modelTurn();
    expect(calls).toHaveBeenCalledTimes(1);
    calls.mockClear();
    const observed = vi.fn();
    f.conversations.observeProjection({
      admitNewMessages() {},
      seed() {},
      project: () => ({}),
      wakeSource() {},
      reconcile(_tx, changes) {
        if (changes.bodyOnly?.has(address))
          observed(changes.asksChanged?.has(address), changes.acceptedMessages);
      },
    });
    expect(write(2, '**Second**')).toBe(id);
    expect(observed).toHaveBeenCalledExactlyOnceWith(true, []);
    await modelTurn();
    expect(calls).toHaveBeenCalledTimes(1);
    for (const [, prompt] of calls.mock.calls)
      expect(prompt).toContain('**Second**');
    calls.mockClear();
    write(3, '**Second**');
    await modelTurn();
    expect(calls).not.toHaveBeenCalled();
    expect(observed).toHaveBeenCalledTimes(1);
  } finally {
    await stopModel(f);
  }
});
