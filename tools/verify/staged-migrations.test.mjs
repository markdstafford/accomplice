import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { stageWorkspacePayload } from '../mac/workspace-payload.mjs';

const store = resolve('packages/store');
const source = join(store, 'migrations');
const journal = 'meta/_journal.json';
const bytes = readFileSync(join(source, journal));
const { entries } = JSON.parse(bytes);
for (const { tag } of entries) assert.match(tag, /^\d+_[a-zA-Z0-9_-]+$/);
const expected = entries.map(({ tag, when }) => ({
  hash: createHash('sha256')
    .update(readFileSync(join(source, tag + '.sql')))
    .digest('hex'),
  created_at: when,
}));

async function stage(t) {
  const root = mkdtempSync(join(tmpdir(), 'staged-store-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = join(root, 'package.json');
  copyFileSync(join(store, 'package.json'), manifest);
  stageWorkspacePayload(store, root, JSON.parse(readFileSync(manifest)));
  // Reuse platform dependencies only. The compiled store resolves its default
  // migration folder relative to the staged module, outside the checkout.
  symlinkSync(join(store, 'node_modules'), join(root, 'node_modules'), 'dir');
  const { ApplicationDatabase } = await import(
    pathToFileURL(join(root, 'dist/database.js'))
  );
  const Sqlite = createRequire(manifest)('better-sqlite3');
  const migrations = join(root, 'migrations');
  function migrate(file, folder) {
    const db = new ApplicationDatabase(file);
    try {
      db.loadVectorExtension();
      db.migrate(folder);
      if (!folder) db.assertCurrentSchema();
    } finally {
      db.close();
    }
    const reader = new Sqlite(file, { readonly: true });
    try {
      return reader
        .prepare(
          'SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at',
        )
        .all();
    } finally {
      reader.close();
    }
  }
  return { root, migrations, migrate };
}

test('staged store installs every source migration and upgrades a prior database once', async (t) => {
  const { root, migrations, migrate } = await stage(t);
  assert.deepEqual(readFileSync(join(migrations, journal)), bytes);
  assert.deepEqual(
    readdirSync(migrations, { recursive: true }).sort(),
    ['meta', journal, ...entries.map(({ tag }) => tag + '.sql')].sort(),
  );
  assert.deepEqual(migrate(join(root, 'fresh.sqlite')), expected);

  // Full runs have no PR base. Always exercise at least one pending migration.
  const base = process.env.ACCOMPLICE_MIGRATION_BASE;
  const previous = JSON.parse(bytes);
  if (base) {
    const directory = 'packages/store/migrations/';
    const old = JSON.parse(
      execFileSync('git', ['show', base + ':' + directory + journal]),
    );
    assert.deepEqual(
      entries.slice(0, old.entries.length),
      old.entries,
      'Existing migration journal entries changed',
    );
    // Prove that copying the prefix from disk reproduces the base SQL exactly.
    execFileSync('git', [
      'diff',
      '--exit-code',
      '--name-only',
      base,
      '--',
      ...old.entries.map(({ tag }) => directory + tag + '.sql'),
    ]);
    previous.entries = old.entries;
  }
  if (previous.entries.length === entries.length) previous.entries.pop();
  const prior = join(root, 'prior');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  for (const { tag } of previous.entries)
    copyFileSync(join(source, tag + '.sql'), join(prior, tag + '.sql'));
  writeFileSync(join(prior, journal), JSON.stringify(previous));
  const file = join(root, 'upgrade.sqlite');
  assert.deepEqual(
    migrate(file, prior),
    expected.slice(0, previous.entries.length),
  );
  assert.deepEqual(migrate(file), expected);
  assert.deepEqual(migrate(file), expected);
});

test('the staged store rejects a missing file and invalid SQL instead of reading workspace files', async (t) => {
  const { root, migrations, migrate } = await stage(t);
  const last = join(migrations, entries.at(-1).tag + '.sql');
  rmSync(last);
  assert.throws(
    () => migrate(join(root, 'missing.sqlite')),
    /No file .* found/,
  );
  writeFileSync(last, 'INVALID SQL');
  assert.throws(
    () => migrate(join(root, 'broken.sqlite')),
    /syntax error|Failed to run/i,
  );
});
