import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { ApplicationDatabase, type DatabaseTransaction } from './database.js';
import { changeLogRows } from './schema/core.js';

const entry = (id: string) => ({
  kind: 'fixture.changed',
  subjectKind: 'fixture',
  subjectId: id,
  data: { relatedId: id, change: 'updated' },
});
function open(now?: () => number) {
  const db = new ApplicationDatabase(':memory:', now);
  db.migrate();
  db.changeLog.registerKind('fixture.changed', {
    relatedId: 'id',
    change: ['updated', 'removed'],
  });
  return db;
}

test('signals and reads follow writer commit order, not producer start order', async () => {
  let now = 10;
  const db = open(() => now);
  try {
    const heads: number[] = [];
    const visible: number[] = [];
    const receipts: string[] = [];
    db.changeLog.subscribe(() => {
      throw new Error('listener failure');
    });
    db.changeLog.subscribe((head) => {
      heads.push(head);
      visible.push(db.changeLog.head());
      db.transaction(({ db }) => db.get(sql`SELECT 1`));
    });
    expect(
      db.changeLog.snapshot((read, head) => ({
        head,
        count: read.get(sql`SELECT count(*) AS n FROM change_log`),
      })),
    ).toEqual({ head: 0, count: { n: 0 } });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = gate.then(() => {
      db.transaction((tx) => tx.recordChange(entry('A1')));
      receipts.push('A');
    });
    db.transaction((tx) => {
      tx.recordChange(entry('B1'));
      now = 20;
      tx.recordChange(entry('B2'));
      now = 30;
    });
    receipts.push('B');
    expect(() =>
      db.transaction((tx) => {
        tx.recordChange(entry('rolled-back'));
        db.afterCommit(tx, () => {
          heads.push(-1);
        });
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    now = 5;
    release();
    await a;
    expect(receipts).toEqual(['B', 'A']);
    expect(heads).toEqual([2, 3]);
    expect(visible).toEqual(heads);
    expect(
      db.changeLog
        .readAfter(0, 10)
        .map((row) => [row.position, row.subjectId, row.committedAt]),
    ).toEqual([
      [1, 'B1', 30],
      [2, 'B2', 30],
      [3, 'A1', 30],
    ]);
    expect(
      db.changeLog.readAfter(1, 1).map(({ subjectId }) => subjectId),
    ).toEqual(['B2']);
    expect(() => db.changeLog.readAfter(1, 0)).toThrow();
    expect(() => db.changeLog.readAfter(-1, 2)).toThrow();
  } finally {
    db.close();
  }
});

test('rejects escaped and foreign handles, saved SQL, nesting, and schema violations', () => {
  const db = open();
  const other = open();
  try {
    let escaped!: DatabaseTransaction;
    let query!: () => unknown;
    db.transaction((tx) => {
      escaped = tx;
      const prepared = tx.db.select().from(changeLogRows).prepare();
      query = () => prepared.all();
      expect(prepared.all()).toEqual([]);
      expect(() => other.changeLog.prune(tx, 0, 1)).toThrow('live transaction');
      expect(() => db.transaction(() => undefined)).toThrow('nested');
      expect(() => tx.db.run(sql`/* test */ SAVEPOINT scope`)).toThrow();
      expect(() =>
        tx.recordChange({ ...entry('one'), kind: 'unknown' }),
      ).toThrow('Unknown change kind');
      expect(() =>
        tx.recordChange({
          ...entry('one'),
          data: { ...entry('one').data, text: 'snippet' },
        }),
      ).toThrow();
      expect(() =>
        tx.recordChange({
          ...entry('one'),
          data: { relatedId: 'rendered snippet', change: 'updated' },
        }),
      ).toThrow();
      expect(() =>
        db.read((read) =>
          read.get(
            sql`WITH fixture AS (SELECT 1) DELETE FROM change_log RETURNING position`,
          ),
        ),
      ).toThrow();
    });
    expect(() => escaped.recordChange(entry('one'))).toThrow(
      'live transaction',
    );
    expect(() => query()).toThrow('live transaction');
    expect(db.changeLog.head()).toBe(0);
    db.close();
    expect(() => db.afterCommit(escaped, () => undefined)).toThrow(
      'live transaction',
    );
  } finally {
    db.close();
    other.close();
  }
});

test('reentrant listeners see commit-order notifications and pruning never resets head', () => {
  let now = 10;
  const db = open(() => now);
  try {
    const seen: number[] = [];
    db.changeLog.subscribe((head) => {
      if (head === 1) db.transaction((tx) => tx.recordChange(entry('two')));
    });
    db.changeLog.subscribe((head) => {
      seen.push(head);
    });
    db.transaction((tx) => tx.recordChange(entry('one')));
    expect(seen).toEqual([1, 2]);
    expect(db.transaction((tx) => db.changeLog.prune(tx, 10, 1))).toBe(false);
    expect(db.changeLog.oldestRetained()).toBe(1);
    expect(db.transaction((tx) => db.changeLog.prune(tx, 11, 1))).toBe(true);
    expect(db.changeLog.oldestRetained()).toBe(2);
    expect(db.transaction((tx) => db.changeLog.prune(tx, 11, 1))).toBe(false);
    expect(db.changeLog.oldestRetained()).toBe(3);
    expect(db.changeLog.head()).toBe(2);
    expect(seen).toEqual([1, 2]);
    now = 12;
    db.transaction((tx) => tx.recordChange(entry('three')));
    expect(
      db.changeLog.readAfter(0, 10).map(({ position }) => position),
    ).toEqual([3]);
    expect(seen).toEqual([1, 2, 3]);
  } finally {
    db.close();
  }
});

test('migrates #2 without rewriting identity or configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'old-accomplice-'));
  const db = new ApplicationDatabase(':memory:');
  try {
    const migrations = fileURLToPath(
      new URL('../migrations/', import.meta.url),
    );
    cpSync(migrations, dir, { recursive: true });
    const journal = join(dir, 'meta/_journal.json');
    const metadata = JSON.parse(readFileSync(journal, 'utf8'));
    metadata.entries.splice(1);
    writeFileSync(journal, JSON.stringify(metadata));
    db.migrate(dir);
    db.transaction(({ db }) =>
      db.run(
        sql`INSERT INTO config_records VALUES ('fixture', 'one', '{}', 3, 20)`,
      ),
    );
    const identity = () =>
      db.read((read) => read.get(sql`SELECT database_id FROM meta`));
    const before = identity();
    db.migrate();
    expect(identity()).toEqual(before);
    expect(
      db.read((read) => read.all(sql`SELECT * FROM config_records`)),
    ).toEqual([
      {
        namespace: 'fixture',
        key: 'one',
        value_json: '{}',
        revision: 3,
        updated_at_ms: 20,
      },
    ]);
    expect(db.changeLog.head()).toBe(0);
    expect(db.changeLog.oldestRetained()).toBe(1);
    expect(db.read((read) => read.all(sql`SELECT * FROM jobs`))).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
