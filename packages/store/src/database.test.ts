import {
  copyFileSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApplicationDatabase } from './database.js';

test('writer measurement excludes permit wait and includes release on commit and rollback', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const measured = new ApplicationDatabase(':memory:', Date.now, {
    beforeWrite() {
      vi.advanceTimersByTime(11);
      return () => vi.advanceTimersByTime(7);
    },
  });
  try {
    const report = vi.fn();
    measured.transaction(() => vi.advanceTimersByTime(19), report);
    expect(() =>
      measured.transaction(() => {
        vi.advanceTimersByTime(4);
        throw new Error('Synthetic rollback');
      }, report),
    ).toThrow('Synthetic rollback');
    expect(report.mock.calls).toEqual([
      [{ waitMs: 11, holdMs: 26, cpuMs: expect.any(Number), committed: true }],
      [{ waitMs: 11, holdMs: 11, cpuMs: expect.any(Number), committed: false }],
    ]);
  } finally {
    measured.close();
    vi.useRealTimers();
  }
});

let dir: string;
let db: ApplicationDatabase;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'accomplice-store-'));
  db = new ApplicationDatabase(join(dir, 'db.sqlite'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('configures the writer and preserves the database identity after reopen', () => {
  expect(
    db.transaction((tx) => [
      tx.db.get(sql`PRAGMA journal_mode`),
      tx.db.get(sql`PRAGMA synchronous`),
      tx.db.get(sql`PRAGMA foreign_keys`),
      tx.db.get(sql`PRAGMA busy_timeout`),
    ]),
  ).toEqual([
    { journal_mode: 'wal' },
    { synchronous: 2 },
    { foreign_keys: 1 },
    { timeout: 5000 },
  ]);
  const identity = () =>
    db.transaction((tx) => tx.db.all(sql`SELECT id, database_id FROM meta`));
  db.migrate();
  const rows = identity();
  expect(rows).toEqual([
    { id: 1, database_id: expect.stringMatching(/^[a-f0-9]{32}$/) },
  ]);
  db.close();
  db = new ApplicationDatabase(join(dir, 'db.sqlite'));
  db.migrate();
  expect(identity()).toEqual(rows);
  expect(() =>
    db.transaction((tx) =>
      tx.db.run(sql`INSERT INTO meta (id, database_id) VALUES(2, 'no')`),
    ),
  ).toThrow();
});

test('reserves the write lock before a read-then-write callback', () => {
  db.transaction((tx) => {
    tx.db.run(sql`CREATE TABLE example (value INTEGER)`);
    tx.db.run(sql`INSERT INTO example VALUES (1)`);
  });
  // Deliberate contention from a second connection to test the store lock.
  const competitor = new Sqlite(join(dir, 'db.sqlite'), { timeout: 0 });
  try {
    const read = competitor.prepare('SELECT value FROM example');
    const write = competitor.prepare('UPDATE example SET value = 3');
    db.transaction((tx) => {
      expect(
        db.read((snapshot) => snapshot.get(sql`SELECT value FROM example`)),
      ).toEqual({ value: 1 });
      expect(() => write.run()).toThrow(
        expect.objectContaining({ code: 'SQLITE_BUSY' }),
      );
      tx.db.run(sql`UPDATE example SET value = 2`);
      expect(read.get()).toEqual({ value: 1 });
    });
    expect(read.get()).toEqual({ value: 2 });
    expect(write.run().changes).toBe(1);
  } finally {
    competitor.close();
  }
});

test('rolls back a whole pending batch and journal bookkeeping', () => {
  db.migrate();
  const last = db.transaction((tx) =>
    tx.db.get<{ created_at: number }>(
      sql`SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`,
    ),
  )!;
  mkdirSync(join(dir, 'meta'));
  writeFileSync(
    join(dir, 'meta/_journal.json'),
    JSON.stringify({
      entries: [
        { tag: 'one', when: last.created_at + 1 },
        { tag: 'two', when: last.created_at + 2 },
      ],
    }),
  );
  writeFileSync(join(dir, 'one.sql'), 'CREATE TABLE rolled_back (id integer);');
  writeFileSync(join(dir, 'two.sql'), 'INSERT INTO missing_table VALUES (1);');
  expect(() => db.migrate(dir)).toThrow();
  expect(
    db.transaction((tx) =>
      tx.db.get(sql`SELECT name FROM sqlite_master WHERE name = 'rolled_back'`),
    ),
  ).toBeUndefined();
  expect(
    db.transaction((tx) =>
      tx.db.all(
        sql`SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`,
      ),
    ),
  ).toEqual([last]);
});

test('rejects async callbacks without calling them and rolls back returned thenables', () => {
  db.transaction((tx) => tx.db.run(sql`CREATE TABLE example (id integer)`));
  let called = false;
  expect(() => {
    // @ts-expect-error Async callbacks are forbidden at the type boundary too.
    db.transaction(async () => {
      called = true;
    });
  }).toThrow('must be synchronous');
  expect(called).toBe(false);
  expect(() => {
    // @ts-expect-error Promise-returning callbacks are not permitted either.
    db.transaction(() => Promise.resolve(42));
  }).toThrow('must be synchronous');
  expect(() =>
    db.transaction((tx): unknown => {
      tx.db.run(sql`INSERT INTO example VALUES (1)`);
      return {
        then() {
          throw new Error('must not be invoked');
        },
      };
    }),
  ).toThrow('must be synchronous');
  expect(db.transaction((tx) => tx.db.all(sql`SELECT * FROM example`))).toEqual(
    [],
  );
});

test('batched before-commit writes see the final transaction and roll back together', () => {
  db.transaction((tx) => tx.db.run(sql`CREATE TABLE example (id integer)`));
  let after = false;
  expect(() =>
    db.transaction((tx) => {
      db.beforeCommit(tx, () => {
        expect(tx.db.all(sql`SELECT id FROM example`)).toEqual([{ id: 1 }]);
        tx.db.run(sql`INSERT INTO example VALUES (2)`);
        throw new Error('batch failed');
      });
      db.afterCommit(tx, () => {
        after = true;
      });
      tx.db.run(sql`INSERT INTO example VALUES (1)`);
    }),
  ).toThrow('batch failed');
  expect(after).toBe(false);
  expect(db.read((r) => r.all(sql`SELECT id FROM example`))).toEqual([]);
});

test('the maintenance usage migration retains job usage and rejects inconsistent identities', () => {
  const migrations = new URL('../migrations/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx < 15);
  mkdirSync(join(dir, 'meta'));
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  for (const { tag } of journal.entries)
    copyFileSync(new URL(tag + '.sql', migrations), join(dir, tag + '.sql'));
  db.migrate(dir);
  db.transaction(({ db: tx }) =>
    tx.run(sql`INSERT INTO ai_usage
    (id, job_id, attempt_id, task, profile_revision_id, endpoint_id, started_at_ms, finished_at_ms,
     outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_kind, amount_millionths, currency)
     VALUES ('prior', 5, 'attempt', 'grouping-judge', 'fast:1', 'anthropic-default', 5, 7,
       'success', 11, 12, 13, 14, 'reported', 15, 'USD')`),
  );
  const sortedUsage = () =>
    db.readCommitted((r) =>
      r.all(sql`SELECT * FROM ai_usage ORDER BY started_at_ms`),
    );
  const prior = sortedUsage()[0];
  expect(() => db.assertCurrentSchema()).toThrow(
    'Incompatible installation schema',
  );
  db.migrate();
  expect(() => db.assertCurrentSchema()).not.toThrow();
  expect(sortedUsage()).toEqual([
    {
      ...(prior as object),
      attempt_kind: 'job',
      effective_output_limit: null,
      failure_class: null,
      failure_detail: null,
      http_status: null,
      invalid_output_reason: null,
      provider_error_code: null,
      reasoning_output_tokens: null,
      retry_after_ms: null,
    },
  ]);
  const insert = (jobId: number | null, kind: string) =>
    db.transaction(({ db: tx }) =>
      tx.run(sql`
    INSERT INTO ai_usage (id, job_id, attempt_id, attempt_kind, task, profile_revision_id, started_at_ms, outcome, cost_kind)
    VALUES ('maintenance', ${jobId}, 'opaque', ${kind}, 'grouping-judge', 'fast:1', 14, 'started', 'unknown')`),
    );
  expect(() => insert(null, 'job')).toThrow();
  expect(() => insert(5, 'maintenance')).toThrow();
  expect(() => insert(null, 'maintenance')).not.toThrow();
  expect(sortedUsage()).toHaveLength(2);
});

test('upgrading Attention keeps judgments and ordinary receipts without fabricating actions', () => {
  const migrations = new URL('../migrations/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', migrations), 'utf8'),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 24);
  mkdirSync(join(dir, 'meta'));
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  for (const { tag } of journal.entries)
    copyFileSync(new URL(tag + '.sql', migrations), join(dir, tag + '.sql'));
  db.migrate(dir);
  db.transaction(({ db: tx }) => {
    tx.run(sql`INSERT INTO action_requests (scope,identity,route,request_hash,response_status,recorded_at_ms)
      VALUES ('installation','before','putConfig','digest',204,10)`);
    tx.run(sql`INSERT INTO attention_judgments
      (viewer_id,item_id,topology,accepted_trigger,revision,policy_version,route_generation,state,
       attention,importance,headline,why,manifest,computed_at)
      VALUES ('viewer','row',1,0,1,1,0,'set','watch','medium','Prior','{}','{}',10)`);
  });
  db.migrate();
  expect(
    db.read((r) =>
      r.all(sql`SELECT attention,importance FROM attention_judgments`),
    ),
  ).toEqual([{ attention: 'watch', importance: 'medium' }]);
  expect(
    db.read((r) => r.all(sql`SELECT identity,durable FROM action_requests`)),
  ).toEqual([{ identity: 'before', durable: 0 }]);
  expect(db.read((r) => r.all(sql`SELECT * FROM attention_actions`))).toEqual(
    [],
  );
  expect(db.read((r) => r.all(sql`SELECT * FROM attention_effective`))).toEqual(
    [],
  );
  expect(() =>
    db.transaction(({ db: tx }) =>
      tx.run(sql`
    INSERT INTO attention_actions(viewer_id,action_id,item_id,source_binding,kind,method,occurred_at,recorded_at,sequence,snapshots)
    VALUES ('viewer','invalid','row','binding','undo','direct',10,10,1,'[]')
  `),
    ),
  ).toThrow();
});
