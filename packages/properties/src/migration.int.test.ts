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
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { z } from 'zod';

function expectSqlite(code: string, write: () => void): void {
  let failure: unknown;
  try {
    write();
  } catch (error) {
    failure = error;
  }
  expect(failure).toHaveProperty('cause.code', code);
}

test('the properties migration upgrades a #3 database without changing durable rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-properties-migration-'));
  const legacy = join(root, 'migrations');
  const filename = join(root, 'legacy.sqlite');
  const current = new URL('../../store/migrations/', import.meta.url);
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', current), 'utf8'),
  );
  journal.entries = journal.entries.slice(0, 2);
  mkdirSync(join(legacy, 'meta'), { recursive: true });
  writeFileSync(join(legacy, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries)
    copyFileSync(
      new URL(entry.tag + '.sql', current),
      join(legacy, entry.tag + '.sql'),
    );
  const db = new ApplicationDatabase(filename, () => 123);
  const jobSnapshot = (store: ApplicationDatabase) =>
    store.read((db) => db.all(sql`SELECT * FROM jobs`));
  try {
    db.migrate(legacy);
    db.changeLog.registerKind('fixture.changed', { id: 'id' });
    const jobs = new Jobs(db, {
      clock: { now: () => 123, timer: () => () => {} },
    });
    jobs.defineJobType({
      type: 'fixture',
      payload: z.strictObject({ id: z.string() }),
      handler() {},
      priorityClass: 'normal',
      debounceMs: 500,
      maxWaitMs: 500,
      onLeaseExpired: 'dead',
      retry: { kind: 'never' },
    });
    db.transaction((tx) => {
      tx.recordChange({
        kind: 'fixture.changed',
        subjectKind: 'fixture',
        subjectId: 'one',
        data: { id: 'one' },
      });
      jobs.enqueue(tx, {
        type: 'fixture',
        key: 'fixture:one',
        payload: { id: 'one' },
      });
    });
    const before = jobSnapshot(db);
    const log = db.changeLog.readAfter(0, 10);
    db.close();
    const upgraded = new ApplicationDatabase(filename);
    try {
      upgraded.migrate();
      upgraded.migrate();
      expect(jobSnapshot(upgraded)).toEqual(before);
      expect(upgraded.changeLog.readAfter(0, 10)).toEqual(log);
      expect(
        upgraded.read((db) => db.all(sql`SELECT * FROM property_text_fts`)),
      ).toEqual([]);
      expect(
        upgraded.read((db) =>
          db.all(sql`SELECT * FROM property_values_shared`),
        ),
      ).toEqual([]);
      expect(
        upgraded.read((db) =>
          db.all(sql`SELECT * FROM property_values_personal`),
        ),
      ).toEqual([]);
      const insertPending = (
        reason: string | null,
        json: string | null,
        stale: number,
      ) =>
        upgraded.transaction((tx) => {
          tx.db
            .run(sql`INSERT INTO property_values_shared (item_kind, item_id, property_name, state,
          pending_reason, value_json, stale, value_version) VALUES ('fixture', 'one', 'label', 'pending',
          ${reason}, ${json}, ${stale}, 1)`);
        });
      expectSqlite('SQLITE_CONSTRAINT_CHECK', () =>
        insertPending(null, null, 0),
      );
      expectSqlite('SQLITE_CONSTRAINT_CHECK', () =>
        insertPending('withdrawn', '99', 0),
      );
      expectSqlite('SQLITE_CONSTRAINT_CHECK', () =>
        insertPending('withdrawn', null, 1),
      );
      insertPending('never-computed', null, 0);
      expectSqlite('SQLITE_CONSTRAINT_PRIMARYKEY', () =>
        insertPending('never-computed', null, 0),
      );
      expectSqlite('SQLITE_CONSTRAINT_FOREIGNKEY', () =>
        upgraded.transaction((tx) =>
          tx.db.run(sql`
        INSERT INTO supporting_material (scope, property_ref, value_version, slot, material_ref,
          role, observed_version, access_epoch)
        VALUES ('shared','property:fixture:one:label',1,'base','fixture:record','direct',1,0)`),
        ),
      );
    } finally {
      upgraded.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
