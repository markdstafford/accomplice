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
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';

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
    store.read((db) =>
      db.all(sql`
      SELECT id, type, key, payload, state, priority_class, base_priority, run_after,
        first_triggered_at, max_wait_until, last_trigger_seq, not_before,
        created_at, updated_at, attempts, current_attempt_id, lease_expires_at,
        blocked_reason, last_error, execution_mode FROM jobs
    `),
    );
  try {
    db.migrate(legacy);
    db.changeLog.registerKind('fixture.changed', { id: 'id' });
    db.transaction((tx) => {
      tx.recordChange({
        kind: 'fixture.changed',
        subjectKind: 'fixture',
        subjectId: 'one',
        data: { id: 'one' },
      });
      // Seed the old format without instantiating the current queue schema.
      tx.db.run(sql`
        INSERT INTO jobs (type, key, payload, state, priority_class, base_priority,
          run_after, first_triggered_at, max_wait_until, last_trigger_seq,
          not_before, created_at, updated_at, execution_mode)
        VALUES ('fixture', 'fixture:one', '{"id":"one"}', 'pending', 'normal',
          0, 623, 123, 623, 1, 0, 123, 123, 'handler')
      `);
      tx.db.run(sql`UPDATE meta SET job_trigger_seq = 1 WHERE id = 1`);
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
