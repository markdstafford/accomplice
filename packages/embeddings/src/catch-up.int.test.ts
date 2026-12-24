import { afterEach, expect, test, vi } from 'vitest';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import {
  localValidator,
  registerLocalTargetValidator,
  selectRevision,
} from '@accomplice/ai';
import { sql } from 'drizzle-orm';
import { Inputs } from './inputs.js';
import { EntryStorage } from './storage.js';
import { Rebuilds } from './rebuild.js';
import { similar } from './similarity.js';

const B = 'space:normalized-v2:local';
const A = 'space:old';
const input = (id: string) => ({ kind: 'unit' as const, id });
const ids = Array.from(
  { length: 24 },
  (_, i) => 'input-' + String(i).padStart(2, '0'),
);
const upsert = 'fixture.embedding-upsert';
const remove = 'fixture.embedding-remove';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  registerLocalTargetValidator(localValidator);
});

test.each([true, false])(
  'continuous edits allow exact fenced promotion (A available = %s)',
  (available) => {
    let now = 0;
    const db = new ApplicationDatabase(':memory:', () => now);
    try {
      db.migrate();
      const inputs = new Inputs(db);
      inputs.register({
        kind: 'unit',
        changes: { upsert, remove },
        page(db, at, cursor, limit) {
          const items = db.all<{
            id: string;
            version: number;
          }>(sql`SELECT id, version FROM sample x
          WHERE id > ${cursor ?? ''} AND pos = (SELECT max(pos) FROM sample WHERE pos <= ${at} AND id = x.id)
          ORDER BY x.id LIMIT ${limit}`);
          return {
            inputs: items.map((row) => ({
              ...input(row.id),
              version: row.version,
            })),
            next: items.length === limit ? items.at(-1)!.id : null,
          };
        },
        versionAt: (db, id, at) =>
          db.get<{
            version: number;
          }>(sql`SELECT version FROM sample WHERE id = ${id}
        AND pos <= ${at} ORDER BY pos DESC LIMIT 1`)?.version ?? null,
        read(db, id) {
          const row = db.get<{ version: number }>(
            sql`SELECT version FROM sample WHERE id = ${id} ORDER BY pos DESC LIMIT 1`,
          );
          return row
            ? {
                status: 'permitted',
                version: row.version,
                support: [],
                fields: {
                  kind: 'unit',
                  places: [],
                  messages: [],
                  fidelity: 'full',
                  names: {
                    users: new Map(),
                    channels: new Map(),
                    groups: new Map(),
                  },
                },
              }
            : { status: 'removed' };
        },
      });
      inputs.seal();
      db.changeLog.registerKind('fixture.unrelated', {});
      db.changeLog.registerKind('embedding-space.changed', {
        spaceId: 'id',
        status: ['serving', 'retired'],
      });
      registerLocalTargetValidator({
        version: 'fixture',
        check: () => ({ status: 'valid', reason: null }),
      });
      db.transaction(({ db }) => {
        db.run(
          sql`CREATE TABLE sample (id TEXT, version INTEGER, pos INTEGER, PRIMARY KEY(id, pos))`,
        );
        db.run(sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL, validator_version = 'fixture'
        WHERE revision_id = 'local:normalized-v2:local:2'`);
        db.run(sql`INSERT INTO ai_profile_revisions (id, profile_id, revision_number, name, model, target, settings, created_at_ms)
        SELECT 'local:fixture-old', profile_id, 4, name, 'old-model', target, settings, 0 FROM ai_profile_revisions WHERE id = 'local:normalized-v2:local:2'`);
        db.run(sql`INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, status, created_at_ms)
        VALUES (${A}, 'older-space', 'local:fixture-old', 'serving', 0)`);
        db.run(
          sql`INSERT INTO ai_embedding_space_members (revision_id, space_id) VALUES ('local:fixture-old', ${A})`,
        );
        if (available)
          db.run(sql`INSERT INTO ai_target_checks (revision_id, checked_at_ms, status, validator_version)
        VALUES ('local:fixture-old', 0, 'valid', 'fixture')`);
      });

      // Explicit no-vectors cover inputs. This fixture tests the ledger and fence
      // on SQLite; storage.int separately exercises actual native vec0 DDL.
      const storage = new EntryStorage(inputs, () => true, true);
      const ensure = vi
        .spyOn(storage, 'ensure')
        .mockImplementation(() => undefined);
      const pending = new Set<string>(),
        events: string[] = [];
      const rebuild = new Rebuilds(
        storage,
        (_tx, _spaceId, ref) => pending.add(ref.id),
        {
          pageSize: 8,
          replayBudget: 32,
          cleanupMs: 100,
          now: () => now,
          log: (event) => events.push(event),
        },
      );
      const publish = (
        tx: DatabaseTransaction,
        id: string,
        version: number,
      ) => {
        storage.put(
          tx.db,
          B,
          'local:normalized-v2:local:2',
          { ...input(id), version },
          [],
          null,
          1024,
          now,
        );
        expect(rebuild.published(tx, B, input(id), 0)).toBe(false);
      };
      const currentVersions = new Map<string, number>();
      const producer = (id: string) => {
        const version = (currentVersions.get(id) ?? 0) + 1;
        currentVersions.set(id, version);
        db.transaction((tx) => {
          const pos = tx.recordChange({
            kind: upsert,
            subjectKind: 'unit',
            subjectId: id,
            data: { mode: 'refresh' },
          });
          tx.db.run(sql`INSERT INTO sample VALUES (${id}, ${version}, ${pos})`);
        });
      };
      for (const id of ids) producer(id);
      const step = () => db.transaction((tx) => rebuild.step(tx, B));
      for (let i = 0; step(); i++)
        if (i >= 20) throw new Error('Unexpected rebuild spin');
      expect(pending.size).toBe(24);
      const job = { id: 1, lastTriggerSeq: 1, attemptId: 'placeholder' };
      expect(
        db.readCommitted(
          (db) => selectRevision(db, job, 'embedding', B).revision?.id,
        ),
      ).toBe('local:normalized-v2:local:2');
      expect(
        db.readCommitted(
          (db) => selectRevision(db, job, 'embedding', A).revision?.id,
        ),
      ).toBe(available ? 'local:fixture-old' : undefined);
      const lookup = () =>
        similar(db, storage, { input: input(ids[0]!), kinds: ['unit'], k: 1 });
      expect(lookup()).toMatchObject(
        available
          ? { status: 'ready', spaceId: A }
          : { status: 'pending', reason: 'serving-profile-unavailable' },
      );

      let promoted = 0;
      for (let round = 1; round <= 4; round++) {
        now += 100;
        producer(ids[(round - 1) * 2]!);
        producer(ids[(round - 1) * 2 + 1]!);
        step();
        const claimed = [...pending]
          .slice(0, 8)
          .map((id) => ({ id, version: currentVersions.get(id)! }));
        for (const { id, version } of claimed) {
          db.transaction((tx) =>
            tx.recordChange({
              kind: 'fixture.unrelated',
              subjectKind: 'sample',
              subjectId: 'more',
              data: {},
            }),
          );
          pending.delete(id);
          if (promoted) continue;
          db.transaction((tx) => publish(tx, id, version));
          if (events.includes('promotion')) {
            promoted = round;
            const exact = db.readCommitted((db) =>
              db.all<{
                id: string;
                version: number;
              }>(sql`SELECT input_id AS id, input_version AS version
            FROM embedding_entries WHERE space_id = ${B} ORDER BY input_id`),
            );
            expect(exact).toEqual(
              ids.map((id) => ({ id, version: currentVersions.get(id) })),
            );
            expect(lookup()).toMatchObject({ status: 'ready', spaceId: B });
          }
        }
      }
      expect(promoted).toBeGreaterThan(0);
      expect(promoted).toBeLessThanOrEqual(4);
      expect(
        events.filter((event) => event === 'fence-check').length,
      ).toBeLessThanOrEqual(4);
      expect(ensure).not.toHaveBeenCalled();
      producer(ids[0]!);
      expect(lookup()).toMatchObject({ status: 'ready', spaceId: B });
    } finally {
      db.close();
    }
  },
);
