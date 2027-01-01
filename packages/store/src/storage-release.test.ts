import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import { ApplicationDatabase } from './database.js';
import {
  authorizeInstalledRelease,
  compareReleaseVersions,
  inspectInstalledRelease,
  oldestReleaseSchema,
  priorReleaseSchema,
} from './storage-release.js';

let root: string | undefined;
function fixture(schema: number = priorReleaseSchema) {
  root = mkdtempSync(join(tmpdir(), 'release-floor-'));
  const file = join(root, 'test.sqlite');
  const store = new ApplicationDatabase(file);
  try {
    store.migrate(undefined, schema);
  } finally {
    store.close();
  }
  return file;
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test('enrollment publishes the schema fence and floor together', () => {
  const filename = fixture();
  const db = new Sqlite(filename);
  try {
    db.exec(`
      CREATE TRIGGER fail_enrollment BEFORE INSERT ON __drizzle_migrations
      BEGIN SELECT RAISE(ABORT, 'injected schema publication failure'); END
    `);
    expect(() => authorizeInstalledRelease(filename, '1.0.0')).toThrow();
    expect(inspectInstalledRelease(filename, '1.0.0')).toEqual({
      index: priorReleaseSchema,
      minimum: undefined,
    });
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name = 'storage_release'",
        )
        .get(),
    ).toBeUndefined();
    db.exec('DROP TRIGGER fail_enrollment');
    authorizeInstalledRelease(filename, '1.0.0');
    expect(inspectInstalledRelease(filename, '1.0.0')).toEqual({
      index: priorReleaseSchema + 1,
      minimum: '1.0.0',
    });
    const legacy = new ApplicationDatabase(filename, Date.now, {
      readonly: true,
    });
    try {
      expect(legacy.assertCompatibleSchema().index).not.toBe(
        priorReleaseSchema,
      );
    } finally {
      legacy.close();
    }
  } finally {
    db.close();
  }
});

test('the build that was installed before numbered releases can enroll', () => {
  // This is the last migration in that build. It is history, so keep it fixed.
  expect(oldestReleaseSchema).toBe(51);
  const schema = (filename: string) => {
    const db = new Sqlite(filename, { readonly: true });
    try {
      return db
        .prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name')
        .all();
    } finally {
      db.close();
    }
  };
  const filename = fixture(oldestReleaseSchema);
  authorizeInstalledRelease(filename, '1.0.0');
  expect(inspectInstalledRelease(filename, '1.0.0')).toEqual({
    index: priorReleaseSchema + 1,
    minimum: '1.0.0',
  });
  const direct = join(root!, 'direct.sqlite');
  const store = new ApplicationDatabase(direct);
  try {
    store.migrate(undefined, priorReleaseSchema + 1);
  } finally {
    store.close();
  }
  expect(schema(filename)).toEqual(schema(direct));
});

test('an older build still cannot enroll', () => {
  const filename = fixture(oldestReleaseSchema - 1);
  expect(() => authorizeInstalledRelease(filename, '1.0.0')).toThrow(
    'migration_failed',
  );
});

test('the separate floor commit survives a later failed migration', () => {
  const filename = fixture();
  authorizeInstalledRelease(filename, '1.0.0');
  authorizeInstalledRelease(filename, '2.0.0');
  const db = new Sqlite(filename);
  try {
    expect(() =>
      db
        .transaction(() => {
          db.exec('CREATE TABLE not_a_real_migration (id INTEGER)');
          throw new Error('injected migration failure');
        })
        .immediate(),
    ).toThrow('injected migration failure');
    expect(() => inspectInstalledRelease(filename, '1.0.0')).toThrow(
      'downgrade_blocked',
    );
    expect(() => authorizeInstalledRelease(filename, '1.0.0')).toThrow(
      'downgrade_blocked',
    );
    expect(inspectInstalledRelease(filename, '2.0.0').minimum).toBe('2.0.0');
    db.exec('DELETE FROM storage_release');
    expect(() => inspectInstalledRelease(filename, '2.0.0')).toThrow(
      'storage_floor_invalid',
    );
  } finally {
    db.close();
  }
});

test('the existing writer floor protects new view JSON without changing the earlier folder copy', () => {
  const current = fixture();
  const prior = join(root!, 'prior.sqlite');
  const read = (filename: string) => {
    const reader = new Sqlite(filename, { readonly: true });
    try {
      return reader
        .prepare(
          "SELECT definition_json AS definition FROM views WHERE id = 'local-all'",
        )
        .pluck()
        .get();
    } finally {
      reader.close();
    }
  };
  const write = (fn: (db: Sqlite.Database) => void) => {
    const writer = new Sqlite(current);
    try {
      fn(writer);
      writer.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      writer.close();
    }
  };
  const legacy = JSON.stringify({ pinnedPreviewProperties: ['state'] });
  authorizeInstalledRelease(current, '1.1.0');
  write((db) =>
    db
      .prepare("INSERT INTO views VALUES ('local-all', 'local', 'all', ?)")
      .run(legacy),
  );
  copyFileSync(current, prior);
  authorizeInstalledRelease(current, '1.2.0');
  write((db) =>
    db
      .prepare(
        "UPDATE views SET definition_json = json_set(definition_json, '$.previewFold', 0)",
      )
      .run(),
  );
  expect(() => inspectInstalledRelease(current, '1.1.0')).toThrow(
    'downgrade_blocked',
  );
  expect(read(current)).toBe(
    '{"pinnedPreviewProperties":["state"],"previewFold":0}',
  );
  expect(inspectInstalledRelease(prior, '1.1.0').minimum).toBe('1.1.0');
  expect(read(prior)).toBe(legacy);
});

test('SemVer precedence is not lexical or affected by build metadata', () => {
  expect(compareReleaseVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
  expect(compareReleaseVersions('1.0.0-rc.9', '1.0.0-rc.10')).toBeLessThan(0);
  expect(compareReleaseVersions('1.0.0', '1.0.0-rc.10')).toBeGreaterThan(0);
  expect(compareReleaseVersions('1.0.0+one', '1.0.0+two')).toBe(0);
  expect(() => compareReleaseVersions('1.0.0-01', '1.0.0')).toThrow(
    'storage_floor_invalid',
  );
});

test('writer shutdown cannot pass a busy checkpoint', () => {
  const filename = fixture();
  const writer = new ApplicationDatabase(filename);
  const reader = new Sqlite(filename, { readonly: true });
  const other = new Sqlite(filename);
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT change_log_head FROM meta').get();
    other.exec('UPDATE meta SET change_log_head = 1');
    expect(() => writer.checkpointForReplacement()).toThrow(
      'checkpoint did not finish',
    );
    reader.exec('ROLLBACK');
    expect(() => writer.checkpointForReplacement()).not.toThrow();
  } finally {
    other.close();
    reader.close();
    writer.close();
  }
});
