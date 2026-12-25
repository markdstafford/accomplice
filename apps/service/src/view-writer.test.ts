import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { Jobs, type JobEvent } from '@accomplice/jobs';
import { routes, streamEvent } from '@accomplice/contract';
import * as propertyReads from '@accomplice/properties';
import { Properties } from '@accomplice/properties';
import { Participants } from '@accomplice/participants';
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
  readLogRange,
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
import type { NameDiscoverySample } from './view-label-writes.js';

type FillMeasurement = {
  writerHolds: number[];
  fillMs: number[];
  reconcileMs: number[];
};

function threadCpuMs(start: ReturnType<typeof process.threadCpuUsage>) {
  const usage = process.threadCpuUsage(start);
  return (usage.user + usage.system) / 1000;
}

function fixture(
  withParticipants = false,
  measurement?: FillMeasurement,
  measureNames?: (sample: NameDiscoverySample) => void,
) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(Date.UTC(2026, 11, 20));
  const db = new ApplicationDatabase(
    ':memory:',
    Date.now,
    measurement && {
      beforeWrite: () => {
        const start = performance.now();
        return () => {
          measurement.writerHolds.push(performance.now() - start);
        };
      },
    },
  );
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
  if (measurement) {
    const define = jobs.defineJobType.bind(jobs);
    vi.spyOn(jobs, 'defineJobType').mockImplementation((definition) => {
      if (
        definition.type !== 'conversations.refresh' &&
        definition.type !== 'views.reconcile'
      )
        return define(definition);
      define({
        ...definition,
        handler(ctx, payload) {
          const samples =
            definition.type === 'views.reconcile'
              ? measurement.reconcileMs
              : ctx.job.key === 'conversations.refresh:rules'
                ? measurement.fillMs
                : undefined;
          if (!samples) return definition.handler(ctx, payload);
          // Both handlers publish synchronously, including lease checks and
          // commit hooks. Keep their work separate from other writer holds.
          const start = process.threadCpuUsage();
          try {
            return definition.handler(ctx, payload);
          } finally {
            samples.push(threadCpuMs(start));
          }
        },
      });
    });
  }
  const tick = (ms = 251) => vi.advanceTimersByTimeAsync(ms);
  db.migrate();
  registerSourceChanges(db);
  const properties = new Properties(db, jobs, {
    onMaterialLost: (tx, refs) => formation.ruleMaterialLost(tx, refs),
  });
  const records = new CommonRecords(db, properties, jobs);
  let parkFormation = false;
  const participants = withParticipants
    ? new Participants(db, properties, jobs, records)
    : undefined;
  if (!participants)
    properties.registerItemKind(
      'participant',
      ({ itemId }) => 'source-account:' + itemId,
    );
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const registerProjection = records.onProjectionChange.bind(records);
  // The scale fixture can measure Sources saves at a fixed Browse generation.
  // Park only the downstream formation observer during those offered writes.
  const hook =
    measureNames &&
    vi.spyOn(records, 'onProjectionChange').mockImplementation((observe) =>
      registerProjection((tx, change) => {
        if (!parkFormation) observe(tx, change);
      }),
    );
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    new ConfigurationStore(db, namespaces),
    (db, ref, viewer) => participants?.visibleIdentityAuthor(db, ref, viewer),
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
  if (hook) hook.mockRestore();
  const legacyMessageCount = properties.registerRuleProjection(
    'conversation',
    'messageCount',
  );
  const writer = attachConversationViews(db, jobs, formation, records, {
    ...(participants && { participants }),
    ...(measureNames && { measureNames }),
  });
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
    participants?.bindingChanged(tx, true);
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
    saveWhileFormationParked<T>(save: () => T) {
      parkFormation = true;
      try {
        return save();
      } finally {
        parkFormation = false;
      }
    },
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
    // The first import turn stops after 20 ms of processor time and leaves the
    // rest until the import ends. A slow runner would admit only part of a page.
    const cpu = vi
      .spyOn(process, 'threadCpuUsage')
      .mockReturnValue({ user: 0, system: 0 });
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
      cpu.mockRestore();
      await f.close();
    }
  },
);

test.each([
  { size: 100, lossAfterBirth: false, reference: undefined },
  { size: 1000, lossAfterBirth: false, reference: undefined },
  { size: 1000, lossAfterBirth: true, reference: undefined },
  { size: 1000, lossAfterBirth: false, reference: 'places' },
  { size: 1000, lossAfterBirth: false, reference: 'participants' },
])(
  '$size dense rows replay ordinary groups (retained loss: $lossAfterBirth, headings: $reference)',
  async ({ size, lossAfterBirth, reference }) => {
    const f = fixture(reference === 'participants');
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

    const person = { sourceId: f.sourceId, identifier: 'UAUTHOR' };
    const accountVersion = (sequence: number) =>
      ({ kind: 'snapshot', sequence }) as const;
    const account = (
      tx: DatabaseTransaction,
      name: string,
      sequence: number,
      deactivated = false,
    ) =>
      records.account(
        tx,
        {
          ...person,
          handle: name,
          kind: 'person',
          sourceVersion: accountVersion(sequence),
          deactivated,
        },
        Date.now(),
      );
    const room = (
      tx: DatabaseTransaction,
      name: string,
      sequence: number,
      archived = false,
    ) =>
      records.place(
        tx,
        {
          ...place,
          type: 'channel',
          name,
          sourceVersion: accountVersion(sequence),
          archived,
        },
        Date.now(),
        viewer,
      );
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
      const personId =
        reference === 'participants'
          ? db.transaction((tx) => account(tx, 'First author', 1)).id
          : undefined;
      if (personId) await tick();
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
            source_time_ms, text, mentions, links, reactions, attachment_names, deleted, original_missing, author)
          VALUES (${id}, ${location.sourceId}, ${location.identifier + '/' + ts}, ${JSON.stringify(original)},
            1, ${location.identifier}, ${ts}, ${second * 1000}, ${markup.text}, '[]', '[]', '[]', '[]', 0, 0,
            ${personId ? JSON.stringify(person) : null})`);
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
        if (reference === 'places') {
          for (let i = 1; i <= size; i++) {
            const message = f.message(i * 3600);
            records.message(
              tx,
              {
                ...message,
                markup,
                sourceVersion: original,
                ...(i === 2 && {
                  identifier: witnessPlace.identifier + '/' + message.timestamp,
                  place: witnessPlace,
                }),
              },
              Date.now(),
              viewer,
            );
          }
          return;
        }
        for (let i = 1; i <= size; i++)
          add(tx, i, i * 3600, i === 2 ? witnessPlace : place, 0, false);
        const { db } = tx;
        db.run(sql`INSERT INTO material_state (material_ref, current_version, accessible)
          SELECT 'conversation-row:r-' || address, 1, 1 FROM conversation_projected_rows`);
        if (reference)
          for (let i = 1; i <= size; i++)
            expect(f.formation.materializeViewRules(tx, address(i))).toBe(true);
        for (const property of reference
          ? []
          : ['messageCount', 'startedAt', 'lastActivityAt']) {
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

      if (reference) {
        await group(reference);
        const original = personId ? 'First author' : 'Room';
        const renamed = personId ? 'Renamed author' : 'Z renamed room';
        const write = personId ? account : room;
        let before = stamp();
        db.transaction((tx) => write(tx, original, 2, true));
        await tick();
        const unchanged = apply(before);
        expect(unchanged.reason).toBeUndefined();
        expect(events(unchanged).some((e) => e.type === 'view-groups')).toBe(
          false,
        );

        before = stamp();
        db.transaction((tx) => write(tx, renamed, 3));
        await tick();
        const entries = db.read((db) =>
          readLogRange(db, before.position, readLogHead(db).head),
        );
        const proof = entries.filter((e) => e.kind === 'views.groups-changed');
        expect(proof).toHaveLength(1);
        expect(proof[0]?.data).toMatchObject({
          proof: 'scoped',
          affectedRefs: [],
          headings: [expect.stringMatching(/^g-/)],
        });
        expect(JSON.stringify(entries)).not.toContain(original);
        expect(JSON.stringify(entries)).not.toContain(renamed);
        const reads = vi.spyOn(propertyReads, 'readStoredProperty');
        const replay = apply(before);
        const groupReads = reads.mock.calls.filter(
          ([, ref, definition]) =>
            ref.itemKind === 'conversation' && definition.name === reference,
        );
        expect(groupReads).toHaveLength(1);
        expect(comparison(replay).replacements).toMatchObject([
          {
            label: personId ? renamed : '#' + renamed,
            count: personId ? size : size - 1,
          },
        ]);
        await measure(reference + '-rename', before);

        db.transaction((tx) => {
          if (personId)
            records.accountAccess(
              tx,
              personId,
              viewer,
              false,
              accountVersion(4),
            );
          else
            records.access(
              tx,
              {
                place,
                viewer,
                visible: false,
                sourceVersion: accountVersion(4),
              },
              Date.now(),
            );
        });
        await tick();
        const denied = apply(before);
        expect(denied.reason).toBe('not-replayable');
        expect(denied.data).not.toContain(renamed);
        return;
      }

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
      db.transaction((tx) => add(tx, 1, Date.now() / 1000 - 2, place, 1));
      db.transaction((tx) => add(tx, 1, Date.now() / 1000 - 1, place, 2));
      expect(db.read((db) => viewSettled(db, viewOwner))).toBe(false);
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

      before = stamp();
      for (const offset of [6, 7])
        db.transaction((tx) => {
          tx.db
            .run(sql`UPDATE source_messages SET edited = ${((size + offset) * 3600).toFixed(6)}
            WHERE id = 'member-6-0'`);
          expect(f.formation.materializeViewRules(tx, address(6))).toBe(true);
        });
      expect(db.read((db) => viewSettled(db, viewOwner))).toBe(false);
      reads.mockClear();
      await tick();
      const repeatedReorder = apply(before);
      expect(repeatedReorder.reason).toBeUndefined();
      expect(
        events(repeatedReorder).filter((e) => e.type === 'view-moved'),
      ).toHaveLength(1);
      expect(
        events(repeatedReorder).some((e) => e.type === 'view-groups'),
      ).toBe(false);
      expect(reads).not.toHaveBeenCalled();
      await measure('two-commit-reorder', before);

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

      if (size === 100) {
        const broad = stamp();
        db.transaction((tx) => writer.zoneChanged(tx));
        await tick();
        expect(comparison(apply(broad)).replacements).toHaveLength(2);
        const changes = db.read((db) =>
          readLogRange(db, broad.position, readLogHead(db).head),
        );
        expect(
          changes.find(({ kind }) => kind === 'views.groups-changed')?.data,
        ).toMatchObject({ proof: 'full', affectedRefs: [], headings: [] });
      }
      await verifyLoss(transferStart);
    } finally {
      vi.restoreAllMocks();
      await f.close();
    }
  },
  120_000,
);

test(
  'legacy fill commits four rows at a time and keeps unrelated reads live across a lost lease',
  legacyFill,
  process.env.ACCOMPLICE_MEASURE_FILL === '1' ? 600_000 : 30_000,
);

async function legacyFill() {
  const measure = process.env.ACCOMPLICE_MEASURE_FILL === '1';
  const size = measure ? 1000 : 12;
  const measurement: FillMeasurement = {
    writerHolds: [],
    fillMs: [],
    reconcileMs: [],
  };
  const f = fixture(false, measure ? measurement : undefined);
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
      for (let i = 1; i <= size; i++)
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
    expect(legacy).toHaveLength(size);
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
          ...message((size + 1) * 3600),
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
        ).toBe(size + 1);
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
    let eventCursor = f.jobEvents.length;
    for (const samples of Object.values(measurement)) samples.length = 0;
    const started = process.threadCpuUsage();
    await tick(260);
    expect(f.jobEvents).toContainEqual(
      expect.objectContaining({
        event: 'commit',
        type: 'conversations.refresh',
        key: 'conversations.refresh:rules',
        outcome: 'rejected-lease',
      }),
    );
    if (measure) {
      // Sample each normal publication after the interruption, not a single
      // replay of the entire backfill. Use the injected job clock, not sleeps.
      // Samples are independent: a rejection doesn't stop measurement or
      // imply that a live reader admitted that checkpoint.
      const permit = new PublicationPermit();
      const replayMs: number[] = [];
      const snapshots: {
        view: string;
        after: number;
        head: number;
        reason: NonNullable<ReturnType<typeof replay>['reason']>;
        cause: 'work-budget' | 'unsafe-replay';
      }[] = [];
      let checkpoint = paused;
      const advanced = new Set<string>();
      // Step by less than the 250 ms continuation interval so we can sample
      // each settled fill turn. An unsettled publication isn't a checkpoint.
      for (let turn = 0; turn < (size / 4) * 3 + 30; turn++) {
        await tick(100);
        const head = bookmark();
        if (
          head.position === checkpoint.position ||
          !db.read((db) => viewSettled(db, viewOwner))
        )
          continue;
        expect(
          f.jobEvents
            .slice(eventCursor)
            .filter(
              ({ event, key, outcome }) =>
                event === 'commit' &&
                key === 'conversations.refresh:rules' &&
                outcome === 'committed-current',
            ).length,
        ).toBeLessThanOrEqual(1);
        eventCursor = f.jobEvents.length;
        for (const view of ['local-all', 'local-catch-up'])
          await permit.run(() => {
            const cpu = process.threadCpuUsage();
            let budgetExceeded = false;
            const batch = db.read((db) =>
              renderBatch(
                db,
                providers,
                new Set([view]),
                checkpoint,
                false,
                10_000,
                () => {
                  if (threadCpuMs(cpu) >= 25) {
                    budgetExceeded = true;
                    throw new WorkBudgetExceeded();
                  }
                },
              ),
            );
            replayMs.push(threadCpuMs(cpu));
            if (batch.reason)
              snapshots.push({
                view,
                after: checkpoint.position,
                head: batch.head,
                reason: batch.reason,
                cause: budgetExceeded ? 'work-budget' : 'unsafe-replay',
              });
            else {
              expect(batch.head).toBe(head.position);
              expect(batch.data).toContain('"type":"caught-up"');
              advanced.add(view);
            }
          });
        checkpoint = head;
      }
      const totals = (samples: number[]) => ({
        samples: samples.length,
        totalMs: samples.reduce((a, b) => a + b, 0),
        maxMs: Math.max(0, ...samples),
      });
      console.info(
        JSON.stringify({
          size,
          label: 'legacy-fill',
          cpuMs: threadCpuMs(started),
          writerHold: totals(measurement.writerHolds),
          fillCpu: totals(measurement.fillMs),
          reconcileCpu: totals(measurement.reconcileMs),
          replayCpu: totals(replayMs),
          snapshots,
        }),
      );
      expect(filled()).toBe(size);
      expect(checkpoint).toEqual(bookmark());
      expect(snapshots).toEqual([]);
      expect(advanced).toEqual(new Set(['local-all', 'local-catch-up']));
    } else {
      await tick(3000);
      expect(filled()).toBe(size);
      for (const view of ['local-all', 'local-catch-up']) {
        const batch = replay(view, paused);
        expect(batch.reason).toBeUndefined();
        expect(batch.data).toContain('"type":"caught-up"');
      }
    }
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
}

const labelCases = process.env['ACCOMPLICE_MEASURE_LABELS']
  ? [1_000, 1_500]
  : [12];

test.each(labelCases)(
  'name writes publish field IDs in their own commit (%i seeded rows)',
  async (size) => {
    const samples: NameDiscoverySample[] = [];
    const measurements = {
      writerHolds: [],
      fillMs: [],
      reconcileMs: [],
    } satisfies FillMeasurement;
    const f = fixture(false, measurements, (sample) => samples.push(sample));
    const { db, records, viewer, sourceId, place, original, message, markup } =
      f;
    const measuring = size > 12;
    const baseline = process.env['ACCOMPLICE_LABEL_BASELINE'] === '1';
    const directory = measuring ? 450 : 4;
    const profiles = measuring ? 300 : 3;
    const total = directory + profiles;
    const heads = () => db.read(readLogHead);
    const address = (i: number) => (i + 1).toString(36).padStart(43, '0');
    const id = (i: number) => 'r-' + address(i);
    const providers = new LiveProviders([attentionLive]);
    let abort = false;
    db.finalizeChanges(() => {
      if (abort) throw new Error('Forced after presentation staging');
    });
    const account = (
      tx: DatabaseTransaction,
      i: number,
      sequence: number,
      name?: string,
      observation?: 'profile',
      photo?: string,
    ) =>
      records.account(
        tx,
        {
          sourceId,
          identifier: 'UFIX' + i,
          kind: 'person',
          sourceVersion: { kind: 'snapshot', sequence },
          ...(name && { name }),
          ...(observation && { observation }),
          ...(photo && { photo }),
        },
        Date.now(),
      );
    try {
      db.transaction((tx) => {
        const keys = Array.from(
          { length: total },
          (_, i) => account(tx, i, 1).id,
        );
        tx.db.run(
          sql`UPDATE view_projection_state SET ready = 1, applied_revision = input_revision`,
        );
        for (let i = 0; i < size; i++) {
          const m = message((i + 1) * 600);
          const index = i % total;
          const body =
            '[unused](accomplice://accounts/' +
            keys[index] +
            ') reads the draft';
          const key = 'label-message-' + i;
          tx.db.run(sql`INSERT INTO source_messages
          (id, source_id, identifier, source_version, material_version, place_id, timestamp,
            source_time_ms, text, mentions, links, reactions, attachment_names, deleted, original_missing)
          VALUES (${key}, ${sourceId}, ${m.identifier}, ${JSON.stringify(original)}, 1,
            ${place.identifier}, ${m.timestamp}, ${m.sourceTime}, 'Legacy wording', '[]', '[]', '[]', '[]', 0, 0)`);
          tx.db.run(
            sql`INSERT INTO source_message_bodies VALUES (${key}, ${body}, '{}')`,
          );
          tx.db.run(
            sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${address(i)}, ${i + 1}, '[]')`,
          );
          tx.db.run(
            sql`INSERT INTO conversation_projected_members VALUES (${viewer}, ${key}, ${address(i)}, 0, NULL)`,
          );
          tx.db.run(
            sql`INSERT INTO view_membership VALUES ('local-all', 'conversation', ${id(i)}, ${i}, 1)`,
          );
        }
      });
      // Fixture setup uses raw committed rows; don't include it in write samples.
      samples.length = 0;
      measurements.writerHolds.length = 0;
      const before = heads();
      const rename = (name: string) =>
        db.transaction((tx) => account(tx, 0, 2, name));
      abort = true;
      expect(() => rename('Discarded label')).toThrow(
        'Forced after presentation staging',
      );
      abort = false;
      expect(heads().head).toBe(before.head);
      const headWords = () =>
        db.read(
          (db) =>
            attentionLive
              .read(db, () => {})
              .view('local-all')
              .snapshot()[0]?.fields.title,
        );
      expect(headWords()).toBe(
        baseline ? 'Legacy wording' : '@someone reads the draft',
      );
      const checkpoint = {
        databaseId: before.databaseId,
        position: before.head,
      };
      rename('Robin');
      if (!baseline) {
        const fields = db.read((db) =>
          readLogRange(db, before.head, readLogHead(db).head).filter(
            (row) => row.data.event === 'field',
          ),
        );
        const expected = Array.from({ length: size }, (_, i) => i).filter(
          (i) => i % total === 0,
        );
        expect(fields.map((row) => row.subjectId)).toEqual(expected.map(id));
        expect(JSON.stringify(fields)).not.toContain('Robin');
        const replay = db.read((db) =>
          renderBatch(
            db,
            providers,
            new Set(['local-all']),
            checkpoint,
            false,
            1_000,
            () => {},
          ),
        );
        expect(replay.reason).toBeUndefined();
        expect(replay.data).toContain('@Robin reads the draft');
        expect(replay.data).toContain('"soft":true');
      }
      const snapshotOpen = performance.now();
      db.read((db) => {
        const body = new RestBody();
        const { databaseId, head } = readLogHead(db);
        const read = prepareConversationRead(
          () => db,
          body,
          'local-all',
          encodeMarker(databaseId, head),
          false,
        );
        while (!read.steps.next().done) {
          /* Drive paced parts. */
        }
        const fragments = body.assemble();
        while (!fragments.next().done) {
          /* Encode all fragments. */
        }
      });
      const openMs = performance.now() - snapshotOpen;

      const distributions: Record<
        string,
        {
          hold: number[];
          discovery: NameDiscoverySample[];
          save: { wait: number; completion: number }[];
          total: number;
        }
      > = {};
      for (const [shape, count] of [
        ['page', directory - 1],
        ['profile', profiles],
        ['control', 2],
      ] as const) {
        const hold: number[] = [];
        const save: { wait: number; completion: number }[] = [];
        const started = performance.now();
        samples.length = 0;
        const step = shape === 'page' ? 200 : 1;
        for (let pos = 0; pos < count; pos += step) {
          let queued: Promise<void> | undefined;
          {
            if (measuring && pos % 40 === 0) {
              const offered = performance.now();
              // Offer the save at the deterministic start-of-write barrier.
              // The in-process writer queue cannot run it before this hold ends.
              queued = Promise.resolve().then(() => {
                const saving = performance.now();
                f.saveWhileFormationParked(() =>
                  db.transaction((tx) =>
                    records.message(
                      tx,
                      {
                        ...message(
                          3_000_000 +
                            save.length * 600 +
                            (shape === 'page'
                              ? 0
                              : shape === 'profile'
                                ? 30_000
                                : 60_000),
                        ),
                        markup,
                        sourceVersion: original,
                      },
                      Date.now(),
                      viewer,
                    ),
                  ),
                );
                save.push({
                  wait: saving - offered,
                  completion: performance.now() - offered,
                });
              });
            }
            const start = performance.now();
            db.transaction((tx) => {
              if (shape === 'page') records.markHistoryPage(tx);
              for (let j = pos; j < Math.min(pos + step, count); j++) {
                if (shape === 'page') account(tx, 1 + j, 2, 'Directory ' + j);
                else if (shape === 'profile')
                  account(tx, directory + j, 1, 'Enriched ' + j, 'profile');
                else if (j === 0) account(tx, 0, 3, 'Robin');
                else
                  account(
                    tx,
                    0,
                    3,
                    undefined,
                    'profile',
                    'https://example.test/new.png',
                  );
              }
            });
            hold.push(performance.now() - start);
          }
          await queued;
        }
        if (!baseline) {
          expect(samples).toHaveLength(
            shape === 'control' ? 0 : Math.ceil(count / step),
          );
          for (const sample of samples) expect(sample.candidates).toBe(size);
        }
        distributions[shape] = {
          hold,
          discovery: [...samples],
          save,
          total: performance.now() - started,
        };
      }
      if (measuring) {
        const totalMs = (v: number[]) => v.reduce((a, b) => a + b, 0);
        const summary = Object.fromEntries(
          Object.entries(distributions).map(
            ([shape, { hold, discovery, save, total }]) => [
              shape,
              {
                passes: discovery.length,
                candidates: totalMs(discovery.map((x) => x.candidates)),
                prefixes: totalMs(discovery.map((x) => x.prefixes)),
                parsedBytes: totalMs(discovery.map((x) => x.parsedBytes)),
                fields: totalMs(discovery.map((x) => x.fields)),
                discoveryMs: totalMs(discovery.map((x) => x.elapsed)),
                holdMs: totalMs(hold),
                maxHoldMs: Math.max(...hold),
                maxSaveWaitMs: Math.max(0, ...save.map((x) => x.wait)),
                maxSaveCompletionMs: Math.max(
                  0,
                  ...save.map((x) => x.completion),
                ),
                totalMs: total,
              },
            ],
          ),
        );
        console.log(JSON.stringify({ size, baseline, openMs, ...summary }));
      }
    } catch (error) {
      if (measuring && error instanceof Error) console.error(error.stack);
      throw error;
    } finally {
      abort = false;
      await f.close();
    }
  },
  90_000,
);
