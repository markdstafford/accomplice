import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs, continueWith, type JobContext } from '@accomplice/jobs';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  conversationCutScope,
  conversationHistory,
} from '../schema/conversations.js';
import {
  conversationServingMembers,
  conversationServingRetirements,
  conversationServingRetiredMembers,
  conversationServingRows,
  conversationVersionedFacts,
  conversationVersionedRows,
} from '../schema/replay.js';
import { captureRetainedGeneration } from './replay.js';
import {
  abandonReplayBuild,
  acknowledgeReplayTransition,
  activeReplayBuild,
  addressedReplayStructureReady,
  beginReplayBuild,
  commitReplayPage,
  invalidateReplayAuthority,
  nextReplayTransition,
  promoteReplayBuild,
  reclaimAbandonedReplay,
  reclaimOldReplayIntervals,
  registerRetainedGeneration,
  replayBuildCurrent,
  replayStepRecords,
  viewerHead,
  type ReplayBuild,
  type ReplayRecord,
} from './replay-store.js';

const binding = { viewer: 'U1', sourceId: 'test-source' };
const permission = createHash('sha256')
  .update(JSON.stringify(['stored-permissions-merge-origins-v1', true]))
  .digest('hex');

function bind(tx: DatabaseTransaction) {
  writeSlackConnection(
    tx,
    binding.sourceId,
    {
      workspaceId: 'T1',
      workspaceName: 'Test',
      workspaceDomain: 'test',
      slackUserId: binding.viewer,
      slackUserDisplayName: null,
      appId: 'A1',
      grantedScopes: [],
    },
    1,
    false,
  );
  writeSourceHealth(tx, binding.sourceId, initialHealth(1), 1);
}

function append(tx: DatabaseTransaction, position: number) {
  tx.db
    .insert(conversationHistory)
    .values({
      sequence: position,
      id: 'op-' + position,
      time: position,
      logPosition: position,
      kind: 'visibility',
      reason: 'fixture',
      affected: [],
      support: [],
      delta: {},
    })
    .run();
}

function installLegacy(tx: DatabaseTransaction) {
  bind(tx);
  append(tx, 1);
  tx.db
    .run(sql`INSERT INTO conversation_projection_generation(viewer, position, permission)
    VALUES (${binding.viewer}, 1, ${permission})`);
  tx.db.run(
    sql`INSERT INTO conversation_projected_rows VALUES (${binding.viewer}, 'old', 1, '[]')`,
  );
  tx.db.run(sql`INSERT INTO conversation_projected_members
    (viewer, message_id, address, ordinal, merge_origin)
    VALUES (${binding.viewer}, 'm', 'old', 0, 'original-merge')`);
  tx.db.run(
    sql`INSERT INTO conversation_addresses VALUES (${binding.viewer}, 'saved', 1)`,
  );
  tx.db.run(
    sql`INSERT INTO conversation_address_members VALUES (${binding.viewer}, 'saved', 1, 'm')`,
  );
}

function copyMigrationsThrough(directory: string, last: number) {
  const input = new URL('../../../store/migrations/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', input), 'utf8'),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx <= last);
  mkdirSync(join(directory, 'meta'), { recursive: true });
  writeFileSync(
    join(directory, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  for (const { tag } of entries)
    copyFileSync(new URL(tag + '.sql', input), join(directory, tag + '.sql'));
}

test('upgrade indexes the installed cut owner, not the historical replay blob', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cut-scope-upgrade-'));
  const db = new ApplicationDatabase(join(directory, 'db'));
  try {
    copyMigrationsThrough(join(directory, 'old'), 38);
    db.migrate(join(directory, 'old'));
    registerSourceChanges(db);
    db.transaction((tx) => {
      bind(tx);
      tx.db.run(sql`INSERT INTO source_messages
        (id,source_id,identifier,source_version,material_version,place_id,
         timestamp,source_time_ms,mentions,links,reactions,attachment_names,deleted)
        VALUES ('member',${binding.sourceId},'1','{}',1,'C1','1.000000',1000,
          '[]','[]','[]','[]',0)`);
      tx.db.run(sql`INSERT INTO conversation_grouping_cuts VALUES
        ('cut','["member"]','[["member"]]')`);
      tx.db.run(sql`INSERT INTO conversation_grouping_work
        (work_key,kind,operands,generation,state,raw,admitted,guards)
        VALUES ('owner','split','{"kind":"split","conversation":"row","cut":"cut"}',
          1,'judged','[]','[]','[]')`);
      tx.db.run(
        sql`INSERT INTO conversation_grouping_effects VALUES ('owner','cut','cut')`,
      );
      tx.db.run(sql`INSERT INTO conversation_grouping_support
        (work_key,role,material_ref,observed_version)
        VALUES ('owner','proof','source-message:witness',1),
               ('owner','input','source-message:unrelated',1)`);
      append(tx, 1);
      tx.db.run(sql`UPDATE conversation_history SET delta='not a replay blob'`);
    });
    db.migrate();
    expect(
      db.read((read) => read.select().from(conversationCutScope).all()),
    ).toEqual([
      { cut: 'cut', role: 'proof', reference: 'source-message:witness' },
      {
        cut: 'cut',
        role: 'anchor',
        reference: JSON.stringify([binding.sourceId, 'C1']),
      },
    ]);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function ready(build: ReplayBuild) {
  return {
    phase: 'ready' as const,
    completed: build.target,
    operation: null,
    historicalCutoff: null,
    substep: '',
    after: '',
  };
}

const oldRemoved: ReplayRecord = {
  kind: 'row',
  row: { address: 'old', born: 1, explanations: [], removed: true },
};

test('a placed address is action-ready while other addresses still drain after transfer', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    registerSourceChanges(db);
    db.transaction((tx) => {
      bind(tx);
      append(tx, 1);
      const build = beginReplayBuild(tx, binding, 1, true)!;
      const transition = (
        address: string,
        kind: 'transfer' | 'placement',
      ): ReplayRecord => ({
        kind: 'transition',
        row: {
          consumer: 'structure',
          address,
          kind,
          key: (kind === 'transfer' ? '0:' : '2:') + address,
          sequence: build.target,
          members: [],
        },
      });
      commitReplayPage(
        tx,
        build,
        [
          transition('later', 'transfer'),
          transition('first', 'placement'),
          transition('later', 'placement'),
        ].map((record) => ({ record, next: ready(build) })),
      );
      expect(
        promoteReplayBuild(tx, activeReplayBuild(tx.db, binding.viewer)!),
      ).toBe(true);
      const head = viewerHead(tx.db, binding.viewer)!;
      const ack = () =>
        acknowledgeReplayTransition(
          tx,
          head,
          nextReplayTransition(tx.db, head)!,
        );
      expect(head.actionPosition).toBe(0);
      expect(addressedReplayStructureReady(tx.db, head, ['first'])).toBe(false);
      ack();
      expect(addressedReplayStructureReady(tx.db, head, ['first'])).toBe(false);
      ack();
      expect(addressedReplayStructureReady(tx.db, head, ['first'])).toBe(true);
      expect(
        addressedReplayStructureReady(tx.db, head, ['first', 'later']),
      ).toBe(false);
      invalidateReplayAuthority(tx, binding.sourceId);
      expect(addressedReplayStructureReady(tx.db, head, ['first'])).toBe(false);
    });
  } finally {
    db.close();
  }
});
const changed: ReplayRecord[] = [
  oldRemoved,
  { kind: 'row', row: { address: 'new', born: 2, explanations: [] } },
  {
    kind: 'member',
    row: {
      messageId: 'm',
      address: 'new',
      ordinal: 0,
      mergeOrigin: 'original-merge',
      sourceId: binding.sourceId,
      placeId: 'C1',
    },
  },
  {
    kind: 'fact',
    row: {
      kind: 'member',
      key: 'm',
      place: 'C1',
      proof: null,
      value: { address: 'new' },
    },
  },
  { kind: 'retirement', row: { address: 'old', sequence: 2, messageId: 'm' } },
];

const read = (db: ApplicationDatabase) =>
  db.read((r) => ({
    rows: r
      .select()
      .from(conversationServingRows)
      .all()
      .map(({ address }) => address),
    members: r
      .select()
      .from(conversationServingMembers)
      .all()
      .map(({ messageId, address, mergeOrigin }) => [
        messageId,
        address,
        mergeOrigin,
      ]),
    retired: r
      .select()
      .from(conversationServingRetirements)
      .all()
      .map(({ address, retired }) => [address, retired])
      .sort(),
    cohorts: r
      .select()
      .from(conversationServingRetiredMembers)
      .all()
      .map(({ address, messageId }) => [address, messageId])
      .sort(),
  }));

test('registers an installed warm marker without reading its replay blob, and keeps private pages hidden after reopen', () => {
  const directory = mkdtempSync(join(tmpdir(), 'accomplice-replay-head-'));
  const filename = join(directory, 'db.sqlite');
  let db = new ApplicationDatabase(filename);
  try {
    copyMigrationsThrough(join(directory, 'old'), 32);
    db.migrate(join(directory, 'old'));
    registerSourceChanges(db);
    db.transaction(installLegacy);
    db.migrate();
    const capture = db.read((r) =>
      captureRetainedGeneration(r, binding.viewer, binding.sourceId),
    );
    expect(capture).toEqual({ authority: 0, position: 1, permission });
    // The serving rows and saved addresses are usable before registration or conversion.
    expect(read(db)).toEqual({
      rows: ['old'],
      members: [['m', 'old', 'original-merge']],
      retired: [['saved', 1]],
      cohorts: [['saved', 'm']],
    });
    const base = read(db);
    db.transaction((tx) => {
      const { $client } = tx.db as typeof tx.db & {
        $client: { prepare(query: string): unknown };
      };
      const sqlPrepare = $client.prepare.bind($client);
      $client.prepare = (query) => {
        if (
          /\bconversation_replay\b|\bconversation_projected_(rows|members)\b/.test(
            query,
          )
        )
          throw new Error('Warm registration must use indexed markers only');
        return sqlPrepare(query);
      };
      expect(registerRetainedGeneration(tx, binding, capture!)).toBe(true);
      append(tx, 2);
    });
    const build = db.transaction((tx) => beginReplayBuild(tx, binding, 2))!;
    const cursor = {
      phase: 'historical-prefix' as const,
      completed: 1,
      operation: 2,
      historicalCutoff: 2,
      substep: 'members',
      after: 'old',
    };
    expect(
      db.transaction((tx) =>
        commitReplayPage(tx, build, [{ record: oldRemoved, next: cursor }]),
      ),
    ).toBe(1);
    expect(read(db)).toEqual(base);
    db.close();
    db = new ApplicationDatabase(filename);
    const resumed = db.read((r) => activeReplayBuild(r, binding.viewer))!;
    expect(resumed).toMatchObject({ ...cursor, target: 2, id: build.id });
    // A newer append is a suffix and may not restart this fixed build.
    db.transaction((tx) => append(tx, 3));
    expect(db.read((r) => replayBuildCurrent(r, resumed))).toBe(true);
    expect(
      db.transaction((tx) =>
        commitReplayPage(tx, build, [{ record: oldRemoved, next: cursor }]),
      ),
    ).toBe(0);
    const page = changed.slice(1).map((record, i, all) => ({
      record,
      next: i + 1 === all.length ? ready(resumed) : cursor,
    }));
    expect(db.transaction((tx) => commitReplayPage(tx, resumed, page))).toBe(
      page.length,
    );
    expect(read(db)).toEqual(base);
    expect(
      db.transaction((tx) =>
        promoteReplayBuild(tx, activeReplayBuild(tx.db, binding.viewer)!),
      ),
    ).toBe(true);
    expect(read(db)).toEqual({
      rows: ['new'],
      members: [['m', 'new', 'original-merge']],
      retired: [
        ['old', 2],
        ['saved', 1],
      ],
      cohorts: [
        ['old', 'm'],
        ['saved', 'm'],
      ],
    });
    expect(db.read((r) => viewerHead(r, binding.viewer))).toMatchObject({
      position: 2,
      actionPosition: 1,
      activeBuild: null,
      serving: build.id,
    });
    expect(
      db.read((r) => r.select().from(conversationVersionedFacts).all()),
    ).toMatchObject([{ key: 'm', place: 'C1', start: build.id }]);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an authority change fences publication and reclaims staged intervals in bounded turns', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    registerSourceChanges(db);
    db.transaction(installLegacy);
    db.transaction((tx) => {
      const capture = captureRetainedGeneration(
        tx.db,
        binding.viewer,
        binding.sourceId,
      )!;
      expect(registerRetainedGeneration(tx, binding, capture)).toBe(true);
      append(tx, 2);
    });
    const first = db.transaction((tx) => beginReplayBuild(tx, binding, 2))!;
    const row = (address: string, born: number): ReplayRecord => ({
      kind: 'row',
      row: { address, born, explanations: [] },
    });
    db.transaction((tx) => {
      commitReplayPage(tx, first, [
        { record: row('persist', 2), next: ready(first) },
      ]);
      expect(
        promoteReplayBuild(tx, activeReplayBuild(tx.db, binding.viewer)!),
      ).toBe(true);
      append(tx, 3);
    });
    const second = db.transaction((tx) => beginReplayBuild(tx, binding, 3))!;
    db.transaction((tx) => {
      expect(() =>
        commitReplayPage(
          tx,
          second,
          Array.from({ length: replayStepRecords + 1 }, () => ({
            record: row('never-visible', 3),
            next: ready(second),
          })),
        ),
      ).toThrow('Oversized replay step');
      commitReplayPage(tx, second, [
        { record: row('persist', 3), next: ready(second) },
      ]);
      const planned = activeReplayBuild(tx.db, binding.viewer)!;
      invalidateReplayAuthority(tx, binding.sourceId);
      expect(promoteReplayBuild(tx, planned)).toBe(false);
      expect(abandonReplayBuild(tx, planned)).toBe(true);
    });
    const abandoned = db.read((r) => activeReplayBuild(r, binding.viewer))!;
    expect(read(db).rows).toEqual(['old', 'persist']);
    expect(
      db.transaction((tx) => beginReplayBuild(tx, binding, 3)),
    ).toBeUndefined();
    for (let i = 0; i < 3; i++) {
      db.transaction((tx) => reclaimAbandonedReplay(tx, abandoned));
      expect(read(db).rows).toEqual(['old', 'persist']);
    }
    const cold = db.transaction((tx) =>
      beginReplayBuild(tx, binding, 3, true),
    )!;
    expect(read(db).rows).toEqual([]);
    db.transaction((tx) => {
      commitReplayPage(tx, cold, [
        { record: row('authorized', 3), next: ready(cold) },
      ]);
      expect(
        promoteReplayBuild(tx, activeReplayBuild(tx.db, binding.viewer)!),
      ).toBe(true);
    });
    expect(read(db).rows).toEqual(['authorized']);
    while (
      db.transaction((tx) => reclaimOldReplayIntervals(tx, binding.viewer))
    ) {
      expect(read(db).rows).toEqual(['authorized']);
    }
    expect(
      db
        .read((r) => r.select().from(conversationVersionedRows).all())
        .map(({ address }) => address),
    ).toEqual(['authorized']);
  } finally {
    db.close();
  }
});

test('a leased continuation resumes the last staged key and publishes once', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const db = new ApplicationDatabase(':memory:');
  const total = 1_500;
  const type = 'fixture.stage';
  const obligation = { type, key: 'fixture.stage:viewer', payload: {} };
  const work = (ctx: JobContext) => {
    const build = ctx.read((r) => activeReplayBuild(r, binding.viewer));
    if (!build) return;
    const guards = {
      accessIntact: () => true,
      inputsUnchanged: () => true,
      notSuperseded: (r: Parameters<typeof replayBuildCurrent>[0]) =>
        replayBuildCurrent(r, build),
    };
    if (build.phase === 'ready') {
      ctx.commitIfCurrent(guards, (tx) => {
        expect(promoteReplayBuild(tx, build)).toBe(true);
      });
      return;
    }
    const cursor = Number(build.after || 0);
    const size = Math.min(replayStepRecords, total - cursor);
    ctx.signal.throwIfAborted();
    const records = Array.from({ length: size }, (_, index) => {
      const count = cursor + index + 1;
      return {
        record: {
          kind: 'row' as const,
          row: { address: 'draft-' + count, born: 2, explanations: [] },
        },
        next:
          count === total
            ? ready(build)
            : {
                phase: 'stage' as const,
                completed: build.completed,
                operation: 2,
                historicalCutoff: null,
                substep: 'rows',
                after: String(count),
              },
      };
    });
    ctx.signal.throwIfAborted();
    ctx.commitIfCurrent(guards, (tx) => {
      expect(commitReplayPage(tx, build, records)).toBeGreaterThan(0);
      return continueWith({});
    });
  };
  const clock = {
    now: Date.now,
    timer(ms: number, fn: () => void) {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
  };
  const start = () => {
    const jobs = new Jobs(db, { clock });
    jobs.defineJobType({
      type,
      payload: z.strictObject({}),
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'never' },
      onLeaseExpired: 'reclaim',
      handler: work,
    });
    jobs.registerRecovery((tx) => {
      if (
        activeReplayBuild(tx.db, binding.viewer) &&
        !jobs.hasObligation(tx, obligation.key)
      )
        jobs.enqueue(tx, obligation);
    });
    jobs.start();
    return jobs;
  };
  let jobs: Jobs | undefined;
  const stop = async () => {
    const ended = jobs?.stop();
    await vi.advanceTimersByTimeAsync(1);
    await ended;
    jobs = undefined;
  };
  try {
    db.migrate();
    registerSourceChanges(db);
    db.transaction((tx) => {
      installLegacy(tx);
      const capture = captureRetainedGeneration(
        tx.db,
        binding.viewer,
        binding.sourceId,
      )!;
      registerRetainedGeneration(tx, binding, capture);
      append(tx, 2);
      beginReplayBuild(tx, binding, 2);
    });
    jobs = start();
    await vi.advanceTimersByTimeAsync(1);
    await stop();
    const partial = db.read((r) => activeReplayBuild(r, binding.viewer))!;
    expect(partial.phase).toBe('stage');
    expect(Number(partial.after)).toBeGreaterThan(0);
    expect(read(db).rows).toEqual(['old']);
    jobs = start();
    await vi.advanceTimersByTimeAsync(500);
    expect(read(db).rows).toHaveLength(total + 1);
    expect(db.read((r) => viewerHead(r, binding.viewer))).toMatchObject({
      serving: partial.id,
      position: 2,
      activeBuild: null,
    });
  } finally {
    await stop();
    db.close();
    vi.useRealTimers();
  }
});
