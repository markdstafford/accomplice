import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  aiOff,
  ownershipAvailable,
  syncTree,
} from '../reingestion/release-files.mjs';
import { releaseVersion } from './release-version.mjs';

test('packaging takes a full SemVer without changing development builds', () => {
  const read = (version) =>
    releaseVersion({ ACCOMPLICE_RELEASE_VERSION: version });
  assert.equal(releaseVersion({}), '0.0.0');
  assert.equal(read('2.10.0-rc.2+fixture'), '2.10.0-rc.2+fixture');
  for (const invalid of [
    '2.01.0',
    '2.1.0-01',
    'v1.2.3',
    '1.2.3\n',
    '0.0.0+fake',
  ])
    assert.throws(() => read(invalid));
});

test('legacy AI check requires a known-off setting, and sync does not follow symlinks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'release-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'test.sqlite');
  const db = new DatabaseSync(file);
  try {
    assert.throws(() => aiOff(file));
    db.exec(
      'CREATE TABLE ai_language_settings (id INTEGER PRIMARY KEY, enabled INTEGER)',
    );
    assert.equal(aiOff(file), false);
    db.exec('INSERT INTO ai_language_settings VALUES (1, 1)');
    assert.equal(aiOff(file), false);
    db.exec('UPDATE ai_language_settings SET enabled = 0');
    assert.equal(aiOff(file), true);
  } finally {
    db.close();
  }
  const folder = join(root, 'copy');
  mkdirSync(folder);
  symlinkSync(join(root, 'missing'), join(folder, 'link'));
  assert.doesNotThrow(() => syncTree(folder));
});

test('legacy quiescence probe refuses an active SQLite owner', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'release-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filename = join(root, 'service.lock.sqlite');
  const db = new DatabaseSync(filename);
  try {
    chmodSync(filename, 0o600);
    db.exec('BEGIN EXCLUSIVE');
    assert.throws(() => ownershipAvailable(root));
    db.exec('ROLLBACK');
    assert.doesNotThrow(() => ownershipAvailable(root));
  } finally {
    db.close();
  }
});
