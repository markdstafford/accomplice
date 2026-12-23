import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { localValidator, registerLocalTargetValidator } from '@accomplice/ai';
import { Inputs, type EmbeddingInputProvider } from './inputs.js';
import { EntryStorage } from './storage.js';
import { Rebuilds } from './rebuild.js';
import { similar } from './similarity.js';

let db: ApplicationDatabase;
let inputs: Inputs;
let space: EntryStorage;
const sid = 'space:normalized-v2:local',
  revision = 'local:normalized-v2:local:2',
  dim = 1024;
const ref = (id: string) => ({ kind: 'topic' as const, id });
const x = (first: number, second = 0) =>
  Float32Array.from({ length: dim }, (_, i) =>
    i === 0 ? first : i === 1 ? second : 0,
  );
const evidence = { kind: 'material', id: 'shared', version: 1, accessEpoch: 0 };
const provider: EmbeddingInputProvider = {
  kind: 'topic',
  changes: { upsert: 'topic.sample-upsert', remove: 'topic.sample-remove' },
  page(reader, position, cursor, limit) {
    const rows = reader.all<{
      id: string;
      version: number;
      removed: number;
    }>(sql`SELECT id, version, removed FROM fixture_inputs f
      WHERE at = (SELECT max(at) FROM fixture_inputs WHERE id = f.id AND at <= ${position})
        AND removed = 0 AND id > ${cursor ?? ''} ORDER BY id LIMIT ${limit}`);
    return {
      inputs: rows.map(({ id, version }) => ({ ...ref(id), version })),
      next: rows.length === limit ? rows.at(-1)!.id : null,
    };
  },
  versionAt(reader, id, position) {
    const row = reader.get<{
      version: number;
      removed: number;
    }>(sql`SELECT version, removed FROM fixture_inputs
      WHERE id = ${id} AND at <= ${position} ORDER BY at DESC LIMIT 1`);
    return row?.removed === 0 ? row.version : null;
  },
  read(reader, id) {
    const row = reader.get<{
      version: number;
      removed: number;
      support: number;
    }>(sql`SELECT version, removed, support FROM fixture_inputs
      WHERE id = ${id} ORDER BY at DESC LIMIT 1`);
    const epoch = row?.support
      ? reader.get<{ epoch: number }>(sql`SELECT epoch FROM fixture_material`)!
          .epoch
      : undefined;
    return row?.removed === 0
      ? {
          status: 'permitted',
          version: row.version,
          support:
            epoch === undefined ? [] : [{ ...evidence, accessEpoch: epoch }],
          fields: { kind: 'topic', people: [] },
        }
      : { status: 'removed' };
  },
};

function init(vectorEnabled = false) {
  db = new ApplicationDatabase(':memory:');
  db.migrate();
  if (vectorEnabled) db.loadVectorExtension();
  inputs = new Inputs(db);
  inputs.register(provider);
  inputs.seal();
  db.changeLog.registerKind('unrelated.change', {});
  db.changeLog.registerKind('embedding-space.changed', {
    spaceId: 'id',
    status: ['serving', 'retired'],
  });
  space = new EntryStorage(
    inputs,
    (reader, item) =>
      reader.get<{ epoch: number; allowed: number }>(
        sql`SELECT epoch, allowed FROM fixture_material`,
      )?.epoch === item.accessEpoch &&
      reader.get<{ allowed: number }>(sql`SELECT allowed FROM fixture_material`)
        ?.allowed === 1,
    vectorEnabled,
  );
  db.transaction((tx) => {
    tx.db.run(
      sql`CREATE TABLE fixture_inputs (id TEXT NOT NULL, at INTEGER NOT NULL, version INTEGER NOT NULL, removed INTEGER NOT NULL, support INTEGER NOT NULL, PRIMARY KEY(id, at))`,
    );
    tx.db.run(
      sql`CREATE TABLE fixture_material (epoch INTEGER NOT NULL, allowed INTEGER NOT NULL)`,
    );
    tx.db.run(sql`INSERT INTO fixture_material VALUES (0, 1)`);
  });
}
function change(
  id: string,
  version: number,
  removed = false,
  supported = false,
) {
  return db.transaction((tx) =>
    recordInput(tx, id, version, removed, supported),
  );
}
function recordInput(
  tx: DatabaseTransaction,
  id: string,
  version: number,
  removed = false,
  supported = false,
) {
  const at = tx.recordChange({
    kind: removed ? provider.changes.remove : provider.changes.upsert,
    subjectKind: 'topic',
    subjectId: id,
    data: removed ? {} : { mode: 'refresh' },
  });
  tx.db.run(
    sql`INSERT INTO fixture_inputs VALUES (${id}, ${at}, ${version}, ${+removed}, ${+supported})`,
  );
  return at;
}
function put(
  id: string,
  version: number,
  vector: Float32Array | null,
  support = false,
  accessEpoch = evidence.accessEpoch,
) {
  db.transaction((tx) =>
    space.put(
      tx.db,
      sid,
      revision,
      { ...ref(id), version },
      support ? [{ ...evidence, accessEpoch }] : [],
      vector,
      dim,
      1,
    ),
  );
}
function enable() {
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => ({ status: 'valid', reason: null }),
  });
  db.transaction((tx) => {
    tx.db.run(
      sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL, validator_version = 'fixture' WHERE revision_id = ${revision}`,
    );
  });
}

afterEach(() => {
  db?.close();
  registerLocalTargetValidator(localValidator);
});

test('real SQLite rolls back entry and support and rejects other-space revisions', () => {
  init();
  change('a', 1, false, true);
  put('a', 1, null, true);
  expect(
    db.readCommitted((r) => space.eligible(r, space.get(r, sid, ref('a'))!)),
  ).toBe(true);
  expect(() =>
    db.transaction((tx) => {
      space.remove(tx.db, sid, ref('a'));
      throw new Error('abort');
    }),
  ).toThrow('abort');
  expect(
    db.readCommitted((r) => space.eligible(r, space.get(r, sid, ref('a'))!)),
  ).toBe(true);
  expect(() =>
    db.transaction((tx) =>
      space.put(
        tx.db,
        sid,
        'fast:1',
        { ...ref('a'), version: 1 },
        [],
        null,
        dim,
        1,
      ),
    ),
  ).toThrow('Inactive embedding membership');
  db.transaction((tx) =>
    tx.db.run(sql`UPDATE fixture_material SET allowed = 0, epoch = 1`),
  );
  expect(
    db.readCommitted((r) => space.eligible(r, space.get(r, sid, ref('a'))!)),
  ).toBe(false);
  db.transaction((tx) =>
    tx.db.run(sql`UPDATE fixture_material SET allowed = 1`),
  );
  expect(
    db.readCommitted((r) => space.eligible(r, space.get(r, sid, ref('a'))!)),
  ).toBe(false);
});

test('a canceled activation cannot accept a late result', () => {
  init();
  change('input', 1);
  db.transaction(({ db }) =>
    db.run(
      sql`UPDATE embedding_spaces SET status = 'discarded' WHERE id = ${sid}`,
    ),
  );
  expect(() => put('input', 1, null)).toThrow('Inactive embedding membership');
  expect(
    db.readCommitted((db) => space.get(db, sid, ref('input'))),
  ).toBeUndefined();
});

test('durable page checkpoints rebaseline on a pruned range, sweep removed inputs and do not count old versions', () => {
  init();
  change('a', 1);
  change('b', 1);
  change('c', 1);
  put('a', 1, null);
  put('b', 1, null);
  put('c', 1, null);
  const queue = new Set<string>();
  const rebuilds = new Rebuilds(
    space,
    (_tx, _space, ref) => queue.add(ref.id),
    { pageSize: 2, replayBudget: 2, cleanupMs: 10, now: () => 0 },
  );
  const step = () => db.transaction((tx) => rebuilds.step(tx, sid));
  expect(step()).toBe(true);
  change('c', 2, true);
  change('b', 2);
  db.transaction((tx) => db.changeLog.prune(tx, Date.now() + 60_000, 10));
  for (let i = 0; step(); i++)
    if (i > 15) throw new Error('Rebuild made no bounded progress');
  expect(db.readCommitted((r) => rebuilds.get(r, sid))).toMatchObject({
    phase: 'catching-up',
    epoch: 1,
    processed: 5,
  });
  expect(db.readCommitted((r) => space.get(r, sid, ref('c')))).toBeUndefined();
  expect(queue.has('b')).toBe(true);
  const coverage = db.readCommitted((r) =>
    r.all(
      sql`SELECT input_id AS id, required_version AS version, covered FROM embedding_rebuild_targets ORDER BY id`,
    ),
  );
  expect(coverage).toEqual([
    { id: 'a', version: 1, covered: 1 },
    { id: 'b', version: 2, covered: 0 },
  ]);
});

test('vector operations are pending if the serving profile is ready but the extension is absent', () => {
  init();
  enable();
  db.transaction(({ db }) =>
    db.run(
      sql`UPDATE embedding_spaces SET status = 'serving' WHERE id = ${sid}`,
    ),
  );
  expect(
    similar(db, space, { input: ref('sample'), kinds: ['topic'], k: 1 }),
  ).toEqual({
    status: 'pending',
    reason: 'serving-profile-unavailable',
  });
});

describe('real sqlite-vec extension', () => {
  beforeEach(() => {
    init(true);
    enable();
  });

  test('exact eligible ranking, immediate withdrawal/access regain and rollback of vec0 DDL', () => {
    change('query', 1);
    change('near', 1, false, true);
    change('other', 1);
    change('none', 1);
    expect(() =>
      db.transaction((tx) => {
        space.put(
          tx.db,
          sid,
          revision,
          { ...ref('query'), version: 1 },
          [],
          x(1),
          dim,
          0,
        );
        throw new Error('abort');
      }),
    ).toThrow('abort');
    expect(
      db.readCommitted((r) =>
        r.get(
          sql`SELECT name FROM sqlite_master WHERE name LIKE 'embed_vec_%'`,
        ),
      ),
    ).toBeUndefined();
    put('query', 1, x(1));
    put('near', 1, x(1), true);
    put('other', 1, x(0.6, 0.8));
    put('none', 1, null);
    db.transaction((tx) =>
      tx.db.run(
        sql`UPDATE embedding_spaces SET status = 'serving' WHERE id = ${sid}`,
      ),
    );
    const query = { input: ref('query'), kinds: ['topic'] as ['topic'], k: 1 };
    expect(similar(db, space, query)).toMatchObject({
      status: 'ready',
      neighbors: [{ id: 'near' }],
    });
    expect(
      similar(db, space, { ...query, filter: { ids: ['other'] } }),
    ).toMatchObject({ neighbors: [{ id: 'other' }] });
    db.transaction((tx) =>
      tx.db.run(sql`UPDATE fixture_material SET allowed = 0, epoch = 1`),
    );
    expect(similar(db, space, query)).toMatchObject({
      neighbors: [{ id: 'other' }],
    });
    expect(similar(db, space, { ...query, input: ref('near') })).toMatchObject({
      neighbors: [],
    });
    db.transaction((tx) =>
      tx.db.run(sql`UPDATE fixture_material SET allowed = 1`),
    );
    expect(similar(db, space, query)).toMatchObject({
      neighbors: [{ id: 'other' }],
    });
    change('near', 2, false, true);
    put('near', 2, x(1), true, 1);
    expect(similar(db, space, query)).toMatchObject({
      neighbors: [{ id: 'near' }],
    });
    expect(() =>
      similar(db, space, {
        kinds: ['topic'],
        k: 5,
        vector: { spaceId: 'different', embedding: x(1) },
      }),
    ).toThrow('different space');
  });

  test(
    'fills 500 synthetic inputs with bounded pages, promotes at exact current versions',
    { timeout: 60_000 },
    () => {
      const batchSize = 32;
      for (let start = 0; start < 500; start += batchSize)
        db.transaction((tx) => {
          for (let i = start; i < Math.min(start + batchSize, 500); i++)
            recordInput(tx, 'id' + i, 1);
        });
      const queue = new Set<string>(),
        events: string[] = [];
      const rebuilds = new Rebuilds(
        space,
        (_tx, _space, ref) => queue.add(ref.id),
        {
          pageSize: batchSize,
          replayBudget: 16,
          cleanupMs: 100,
          now: () => 1,
          log: (event) => events.push(event),
        },
      );
      const step = () => db.transaction((tx) => rebuilds.step(tx, sid));
      while (step()) {
        /* durable bounded transactions */
      }
      expect(queue.size).toBe(500);
      change('id0', 2);
      while (step()) {
        /* reconcile the edit before publication */
      }
      const ids = [...queue];
      const vector = x(1);
      for (let start = 0; start < ids.length; start += batchSize) {
        db.transaction((tx) => {
          for (const id of ids.slice(start, start + batchSize)) {
            const version = id === 'id0' ? 2 : 1;
            space.put(
              tx.db,
              sid,
              revision,
              { ...ref(id), version },
              [],
              vector,
              dim,
              0,
            );
            rebuilds.published(tx, sid, ref(id), 0);
          }
        });
      }
      expect(events).toEqual(['fence-check', 'promotion']);
      expect(
        similar(db, space, { input: ref('id0'), kinds: ['topic'], k: 2 }),
      ).toMatchObject({
        status: 'ready',
        neighbors: [{ id: 'id1' }, { id: 'id10' }],
      });
    },
  );
});
