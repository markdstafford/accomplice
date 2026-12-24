import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { Jobs, type JobEvent } from '@accomplice/jobs';
import { routes, streamEvent } from '@accomplice/contract';
import * as propertyReads from '@accomplice/properties';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  slackHistoryRuns,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  readLogHead,
  type DatabaseTransaction,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { viewMembers, viewOwner, viewSettled } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { attachConversationViews } from './view-writer.js';
import { attentionLive } from './attention-live.js';
import { LiveProviders } from './live/providers.js';
import { renderBatch, WorkBudgetExceeded } from './live/replay.js';
import { PublicationPermit } from './live/permit.js';
import { encodeMarker } from './live/marker.js';
import { RestBody } from './live/rest-body.js';
import { prepareConversationRead } from './view-rest.js';

function fixture() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(Date.UTC(2026, 11, 20));
  const db = new ApplicationDatabase(':memory:');
  let jobOffset = 0;
  const jobEvents: JobEvent[] = [];
  const jobs = new Jobs(db, {
    clock: {
      now: () => Date.now() + jobOffset,
      timer(ms, fn) {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      },
    },
    log: (event) => jobEvents.push(event),
  });
  const tick = (ms = 251) => vi.advanceTimersByTimeAsync(ms);
  db.migrate();
  registerSourceChanges(db);
  const properties = new Properties(db, jobs, {
    onMaterialLost: (tx, refs) => formation.ruleMaterialLost(tx, refs),
  });
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'source-account:' + itemId,
  );
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    new ConfigurationStore(db, namespaces),
    () => undefined,
    Date.now,
    undefined,
    {
      priority: () => 0,
      modelConfigured: () => false,
      async generate() {
        throw new Error('This fixture has AI off');
      },
    },
  );
  const legacyMessageCount = properties.registerRuleProjection(
    'conversation',
    'messageCount',
  );
  const writer = attachConversationViews(db, jobs, formation, records);
  formation.initialize();
  properties.seal();

  const sourceId = 'fixture-source';
  const viewer = 'UFIXTURE';
  const place = { sourceId, identifier: 'CROOM' };
  const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'TFIXTURE',
        workspaceName: 'Fixture',
        workspaceDomain: 'fixture',
        appId: 'AFIXTURE',
        grantedScopes: [],
        slackUserId: viewer,
        slackUserDisplayName: null,
      },
      Date.now(),
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(Date.now()), Date.now());
    records.access(
      tx,
      { place, viewer, sourceVersion, visible: true },
      Date.now(),
    );
    records.place(
      tx,
      { ...place, type: 'channel', name: 'Room', link: null, sourceVersion },
      Date.now(),
      viewer,
    );
  });
  const message = (seconds: number, parent?: string) => {
    const timestamp = seconds.toFixed(6);
    return {
      sourceId,
      identifier: place.identifier + '/' + timestamp,
      place,
      timestamp,
      sourceTime: seconds * 1_000,
      parent: parent ? { sourceId, identifier: parent } : null,
      link: null,
    };
  };
  const original = { kind: 'original', observation: 1 } as const;
  const markup = {
    text: 'Invented message',
    mentions: [],
    links: [],
    references: [],
  };
  return {
    writer,
    formation,
    db,
    jobs,
    properties,
    records,
    viewer,
    place,
    sourceVersion,
    sourceId,
    tick,
    message,
    original,
    markup,
    legacyMessageCount,
    jobEvents,
    expireCurrentLease: () => (jobOffset += jobs.tuning.leaseMs + 1),
    async close() {
      const stopped = jobs.stop();
      await tick(1);
      await stopped;
      vi.useRealTimers();
      db.close();
    },
  };
}

test.each(['forward', 'reverse'])(
  'ungrouped All serves 107 imported dates (%s pages) and uses accepted edits and tombstones',
  async (direction) => {
    const f = fixture();
    const {
      db,
      jobs,
      properties,
      records,
      viewer,
      sourceId,
      tick,
      message,
      original,
      markup,
    } = f;
    try {
      jobs.start();
      await tick();
      db.transaction(({ db }) => {
        db.insert(slackHistoryRuns)
          .values({
            id: 'fixture',
            sourceId,
            from: 0,
            to: 1,
            depth: 30,
            phase: 'history',
            window: 0,
            windowTo: 1,
            discoveryComplete: true,
          })
          .run();
      });
      const expected = Array.from({ length: 107 }, (_, i) => (i + 1) * 3600);
      const ordered =
        direction === 'forward' ? expected : [...expected].reverse();
      const read = (name: string) =>
        db.read((db) => {
          expect(viewSettled(db, viewOwner)).toBe(true);
          return viewMembers(db, 'local-all').map(({ itemId }) => {
            const value = properties.readValue(
              db,
              { itemKind: 'conversation', itemId },
              name,
            );
            expect(value.state).toBe('set');
            return value.state === 'set' ? value.value : undefined;
          });
        });
      for (const [index, page] of [
        ordered.slice(0, 54),
        ordered.slice(54),
      ].entries()) {
        db.transaction((tx) => {
          records.markHistoryPage(tx);
          for (const seconds of page)
            records.message(
              tx,
              { ...message(seconds), sourceVersion: original, markup },
              Date.now(),
              viewer,
            );
          if (index === 1) {
            tx.db.update(slackHistoryRuns).set({ phase: 'done' }).run();
            records.historyFinished(tx);
          }
        });
        await tick(index === 0 ? 251 : 2300);
        const admitted = index === 0 ? page : expected;
        expect(read('lastActivityAt')).toEqual(
          [...admitted].sort((a, b) => b - a).map((seconds) => seconds * 1000),
        );
      }
      const first = message(expected[0]!);
      const edit = (expected.at(-1)! + 100).toFixed(6);
      db.transaction((tx) => {
        records.message(
          tx,
          {
            ...first,
            sourceVersion: { kind: 'edited', edited: edit },
            markup: { ...markup, text: 'Accepted edit' },
          },
          Date.now(),
          viewer,
        );
      });
      await tick();
      expect(read('lastActivityAt')[0]).toBe(Number(edit) * 1000);
      const reply = message(expected[0]! + 1, first.identifier);
      db.transaction((tx) => {
        records.message(
          tx,
          {
            ...reply,
            sourceVersion: original,
            markup,
          },
          Date.now(),
          viewer,
        );
        records.message(
          tx,
          {
            ...first,
            sourceVersion: { kind: 'deleted' },
          },
          Date.now(),
          viewer,
        );
      });
      await tick();
      expect(read('lastActivityAt')).toEqual(
        [...expected.slice(1), expected[0]! + 1]
          .sort((a, b) => b - a)
          .map((seconds) => seconds * 1000),
      );
      expect(read('startedAt').at(-1)).toBe(first.sourceTime);
      expect(read('messageCount').at(-1)).toBe(2);
    } finally {
      await f.close();
    }
  },
);

test.each([
  { size: 100, lossAfterBirth: false },
  { size: 1000, lossAfterBirth: false },
  { size: 1000, lossAfterBirth: true },
])(
  '$size dense rows replay ordinary groups (retained loss after birth: $lossAfterBirth)',
  async ({ size, lossAfterBirth }) => {
    const f = fixture();
    const { db, jobs, records, writer, viewer, tick, original, markup, place } =
      f;
    const viewId = 'local-all';
    const providers = new LiveProviders([attentionLive]);
    const views = new Set([viewId]);
    const permit = new PublicationPermit();
    const measure = async (label: string, start: ReturnType<typeof stamp>) => {
      if (process.env.ACCOMPLICE_MEASURE_GROUPS !== '1') return;
      await permit.run(() => {
        const cpu = process.threadCpuUsage();
        const elapsed = () => {
          const usage = process.threadCpuUsage(cpu);
          return (usage.user + usage.system) / 1000;
        };
        const batch = db.read((db) =>
          renderBatch(db, providers, views, start, false, 10_000, () => {
            if (elapsed() >= 25) throw new WorkBudgetExceeded();
          }),
        );
        console.info(
          JSON.stringify({
            size,
            label,
            cpuMs: elapsed(),
            bytes: Buffer.byteLength(batch.data),
            reason: batch.reason,
          }),
        );
      });
    };
    const stamp = () =>
      db.read((db) => {
        const { databaseId, head: position } = readLogHead(db);
        return { databaseId, position };
      });
    const apply = (before: ReturnType<typeof stamp>) =>
      db.read((db) =>
        renderBatch(db, providers, views, before, false, 10_000, () => {}),
      );
    const events = (batch: ReturnType<typeof apply>) =>
      batch.data
        .trim()
        .split('\n\n')
        .map((frame) => streamEvent.parse(JSON.parse(frame.slice(6))));
    const group = async (property: string) => {
      db.transaction((tx) =>
        expect(writer.patch(tx, viewId, { group: property }).kind).toBe(
          'saved',
        ),
      );
      await tick();
      expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    };
    const comparison = (batch: ReturnType<typeof apply>) => {
      expect(batch.reason).toBeUndefined();
      const frame = events(batch).find((event) => event.type === 'view-groups');
      expect(frame).toBeDefined();
      const groups = db.read((db) =>
        attentionLive.read(db, () => {}).view(viewId).groups!(),
      );
      expect(frame?.order).toEqual(groups?.map(({ id }) => id));
      for (const group of frame?.replacements ?? [])
        expect(group).toEqual(groups?.find(({ id }) => id === group.id));
      return frame!;
    };

    const witnessPlace = { ...place, identifier: 'CWITNESS' };
    const verifyLoss = async (checkpoint: ReturnType<typeof stamp>) => {
      const deny = () =>
        db.transaction((tx) =>
          records.access(
            tx,
            {
              place: witnessPlace,
              viewer,
              visible: false,
              sourceVersion: { kind: 'snapshot', sequence: 2 },
            },
            Date.now(),
          ),
        );
      // A retained member loses access at the capture/send seam. Queue the
      // competing write while capture and encoding own the publication permit;
      // it cannot commit until the admitted publication leaves that turn.
      let denied = false;
      let denial: Promise<void> | undefined;
      await permit.run(() => {
        const captured = apply(checkpoint);
        denial = permit.run(() => {
          deny();
          denied = true;
        });
        expect(denied).toBe(false);
        expect(captured.reason).toBeUndefined();
      });
      await denial;
      expect(denied).toBe(true);
      expect(apply(checkpoint).reason).toBe('not-replayable');
      expect(apply(checkpoint).data).not.toContain('"type":"view-groups"');
    };
    try {
      jobs.start();
      await tick();
      type Tx = DatabaseTransaction;
      const address = (row: number) => row.toString(36).padStart(43, '0');
      const add = (
        tx: Tx,
        row: number,
        second: number,
        location = place,
        ordinal = 0,
        publish = true,
      ) => {
        const id = 'member-' + row + '-' + ordinal;
        const ts = second.toFixed(6);
        tx.db.run(sql`INSERT INTO source_messages
          (id, source_id, identifier, source_version, material_version, place_id, timestamp,
            source_time_ms, text, mentions, links, reactions, attachment_names, deleted, original_missing)
          VALUES (${id}, ${location.sourceId}, ${location.identifier + '/' + ts}, ${JSON.stringify(original)},
            1, ${location.identifier}, ${ts}, ${second * 1000}, ${markup.text}, '[]', '[]', '[]', '[]', 0, 0)`);
        if (!ordinal)
          tx.db.run(sql`INSERT INTO conversation_projected_rows
          VALUES (${viewer}, ${address(row)}, ${row}, '[]')`);
        tx.db.run(sql`INSERT INTO conversation_projected_members VALUES
          (${viewer}, ${id}, ${address(row)}, ${ordinal}, NULL)`);
        if (publish)
          expect(f.formation.materializeViewRules(tx, address(row))).toBe(true);
      };
      db.transaction((tx) => {
        records.access(
          tx,
          {
            place: witnessPlace,
            viewer,
            visible: true,
            sourceVersion: f.sourceVersion,
          },
          Date.now(),
        );
        records.place(
          tx,
          {
            ...witnessPlace,
            type: 'channel',
            name: 'Second room',
            link: null,
            sourceVersion: f.sourceVersion,
          },
          Date.now(),
          viewer,
        );
      });
      // Settle real source authority, then seed a committed generation in
      // one fixture write, without one formation/reconcile job per seed row.
      await tick();
      db.transaction((tx) => {
        for (let i = 1; i <= size; i++)
          add(tx, i, i * 3600, i === 2 ? witnessPlace : place, 0, false);
        const { db } = tx;
        db.run(sql`INSERT INTO material_state (material_ref, current_version, accessible)
          SELECT 'conversation-row:r-' || address, 1, 1 FROM conversation_projected_rows`);
        for (const property of [
          'messageCount',
          'startedAt',
          'lastActivityAt',
        ]) {
          db.run(sql`INSERT INTO property_values_shared
            (item_kind, item_id, property_name, state, value_json, value_version, computed_at, computation_seq)
            SELECT 'conversation', 'r-' || member.address, ${property}, 'set',
              CAST(CASE WHEN ${property} = 'messageCount' THEN 1 ELSE message.source_time_ms END AS TEXT),
              1, 0, 1
            FROM conversation_projected_members AS member JOIN source_messages AS message ON message.id = member.message_id`);
          db.run(sql`INSERT INTO property_provenance
            SELECT 'shared', 'property:conversation:' || item_id || ':' || property_name, 1, 'base', 'rule',
              '{"ruleId":"conversation-visible-structure","ruleVersion":2}', 0, 1
            FROM property_values_shared WHERE item_kind = 'conversation' AND property_name = ${property}`);
          db.run(sql`INSERT INTO supporting_material
            SELECT 'shared', 'property:conversation:' || item_id || ':' || property_name, 1, 'base',
              'conversation-row:' || item_id, 'direct', 1, NULL, 0
            FROM property_values_shared WHERE item_kind = 'conversation' AND property_name = ${property}`);
          db.run(sql`INSERT INTO material_state (material_ref, current_version, accessible, content_version)
            SELECT 'property:conversation:' || item_id || ':' || property_name, 1, 1, 1
            FROM property_values_shared WHERE item_kind = 'conversation' AND property_name = ${property}`);
        }
        writer.sourceChanged(tx);
      });
      await tick();
      expect(db.read((db) => viewMembers(db, viewId))).toHaveLength(size);

      await group('messageCount');
      let before = stamp();
      const reads = vi.spyOn(propertyReads, 'readStoredProperties');
      db.transaction((tx) => add(tx, size + 1, (size + 1) * 3600));
      await tick();
      const birth = apply(before);
      expect(reads.mock.calls.map(([, refs]) => refs.length)).toEqual([1]);
      expect(comparison(birth).replacements).toMatchObject([
        { label: 'Fewer than 10', count: size + 1 },
      ]);

      await measure('birth', before);
      if (lossAfterBirth) {
        await verifyLoss(before);
        return;
      }
      await group('lastActivityAt');
      before = stamp();
      reads.mockClear();
      db.transaction((tx) => add(tx, 1, Date.now() / 1000, place, 1));
      await tick();
      const transfer = apply(before);
      expect(reads.mock.calls.map(([, refs]) => refs.length)).toEqual([1]);
      expect(comparison(transfer).replacements).toMatchObject([
        { label: 'Today', count: 1 },
        { label: 'Older', count: size },
      ]);

      await measure('transfer', before);
      const transferStart = before;
      before = stamp();
      reads.mockClear();
      db.transaction((tx) => {
        for (let i = 3; i < 6; i++) {
          tx.db
            .run(sql`UPDATE source_messages SET edited = ${((size + i) * 3600).toFixed(6)}
            WHERE id = ${'member-' + i + '-0'}`);
          expect(f.formation.materializeViewRules(tx, address(i))).toBe(true);
        }
      });
      await tick();
      const reorder = apply(before);
      expect(reorder.reason).toBeUndefined();
      expect(events(reorder).some((event) => event.type === 'view-moved')).toBe(
        true,
      );
      expect(
        events(reorder).some((event) => event.type === 'view-groups'),
      ).toBe(false);
      expect(reads).not.toHaveBeenCalled();
      await measure('reorder', before);

      const clock = Date.now();
      vi.setSystemTime(clock + 86_400_000);
      expect(apply(transferStart).reason).toBe('not-replayable');
      vi.setSystemTime(clock);
      // An incomplete record is not an empty set of affected inputs.
      db.transaction(({ db }) => {
        const change = db.get<{ position: number; data: string }>(sql`
          SELECT position, data FROM change_log
          WHERE kind = 'views.groups-changed' AND position > ${transferStart.position}
          ORDER BY position LIMIT 1`)!;
        db.run(sql`UPDATE change_log SET data = json_remove(data, '$.affectedRefs')
          WHERE position = ${change.position}`);
        expect(
          renderBatch(
            db,
            providers,
            views,
            transferStart,
            false,
            10_000,
            () => {},
          ).reason,
        ).toBe('not-replayable');
        db.run(
          sql`UPDATE change_log SET data = ${change.data} WHERE position = ${change.position}`,
        );
      });

      await verifyLoss(transferStart);
    } finally {
      vi.restoreAllMocks();
      await f.close();
    }
  },
);

test('legacy fill commits four rows at a time and keeps unrelated reads live across a lost lease', async () => {
  const f = fixture();
  const {
    db,
    jobs,
    properties,
    records,
    writer,
    formation,
    viewer,
    tick,
    message,
    markup,
    original,
  } = f;
  const providers = new LiveProviders([attentionLive]);
  const bookmark = () =>
    db.read((db) => {
      const { databaseId, head: position } = readLogHead(db);
      return { databaseId, position };
    });
  const replay = (view: string, checkpoint: ReturnType<typeof bookmark>) =>
    db.read((db) =>
      renderBatch(
        db,
        providers,
        new Set([view]),
        checkpoint,
        false,
        10_000,
        () => {},
      ),
    );
  try {
    db.transaction((tx) => {
      for (let i = 1; i <= 12; i++)
        records.message(
          tx,
          { ...message(i * 3600), markup, sourceVersion: original },
          Date.now(),
          viewer,
        );
    });
    const legacy = db.read((db) =>
      db.all<{ itemId: string }>(
        sql`SELECT 'r-' || address AS itemId FROM conversation_projected_rows`,
      ),
    );
    expect(legacy).toHaveLength(12);
    db.transaction((tx) => {
      for (const ref of legacy)
        f.legacyMessageCount(tx, { itemId: ref.itemId }, { pending: true });
    });
    jobs.start();
    const filled = () =>
      db.read(
        (db) =>
          legacy.filter(
            ({ itemId }) =>
              properties.readValue(
                db,
                { itemKind: 'conversation', itemId },
                'messageCount',
              ).state === 'set',
          ).length,
      );
    await tick(251);
    expect(filled()).toBe(4);
    db.transaction((tx) => {
      expect(
        writer.patch(tx, 'local-all', { group: 'messageCount' }).kind,
      ).toBe('saved');
    });
    await tick(5);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);

    const before = bookmark();
    db.transaction((tx) =>
      records.message(
        tx,
        {
          ...message(13 * 3600),
          markup,
          sourceVersion: original,
        },
        Date.now(),
        viewer,
      ),
    );
    await tick(10);
    const flat = replay('local-catch-up', before);
    expect(flat.reason).toBeUndefined();
    expect(flat.data).toContain('"type":"view-directory"');
    expect(flat.data).toContain('"type":"caught-up"');
    expect(filled()).toBe(4);
    const mark = bookmark();
    db.read((db) => {
      expect(providers.restReady(db, 'local-catch-up')).toBe(true);
      const body = new RestBody();
      const steps = prepareConversationRead(
        () => db,
        body,
        'local-catch-up',
        encodeMarker(mark.databaseId, mark.position),
        false,
      ).steps;
      while (!steps.next().done) {
        /* drive the paced REST proof to its admitted body */
      }
      const encoded = body.assemble();
      for (let next = encoded.next(); ; next = encoded.next()) {
        if (!next.done) continue;
        const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
          JSON.parse(next.value.toString()),
        );
        expect(snapshot.viewId).toBe('local-catch-up');
        expect(
          snapshot.directory?.views.find(({ key }) => key === 'all')?.counts
            .total,
        ).toBe(13);
        break;
      }
    });

    const materialize = formation.materializeViewRules.bind(formation);
    vi.spyOn(formation, 'materializeViewRules').mockImplementationOnce(
      (tx, address) => {
        const result = materialize(tx, address);
        f.expireCurrentLease();
        return result;
      },
    );
    const paused = bookmark();
    await tick(260);
    expect(f.jobEvents).toContainEqual(
      expect.objectContaining({
        event: 'commit',
        type: 'conversations.refresh',
        key: 'conversations.refresh:rules',
        outcome: 'rejected-lease',
      }),
    );
    await tick(3000);
    expect(filled()).toBe(12);
    for (const view of ['local-all', 'local-catch-up']) {
      const batch = replay(view, paused);
      expect(batch.reason).toBeUndefined();
      expect(batch.data).toContain('"type":"caught-up"');
    }
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});
