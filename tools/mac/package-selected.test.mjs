import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affectsPackage } from './package-selected.mjs';

test('product-only changes do not trigger the packaging smoke', () => {
  assert.equal(
    affectsPackage([
      'apps/service/src/ai-http.ts',
      'apps/mac/src/settings/background-service.tsx',
      'packages/store/src/database.ts',
      'packages/embeddings/src/runtime/local.ts',
      'tools/mac-similar-name/file',
      'context-agent/wiki/installed-mac.md',
    ]),
    false,
  );
});

const migration = [
  'packages/store/migrations/0037_add_index.sql',
  'packages/store/migrations/meta/_journal.json',
  'packages/store/migrations/meta/0037_snapshot.json',
];

test('staged migration files with ordinary service changes do not require an image', () => {
  assert.equal(affectsPackage(migration), false);
  assert.equal(
    affectsPackage([
      ...migration,
      'apps/service/src/start.ts',
      'packages/store/src/schema/core.ts',
    ]),
    false,
  );
});

test('editing verification alongside migrations retains the signed image', () => {
  for (const file of [
    'tools/verify/groups.mjs',
    'tools/verify/staged-migrations.test.mjs',
  ]) {
    assert.equal(affectsPackage([file]), false);
    assert.equal(affectsPackage([file, ...migration]), true);
  }
});

test('packaging, locked dependencies, and raw native resources trigger packaging', () => {
  for (const path of [
    'tools/mac/package.mjs',
    'tools/service/project.json',
    'tools/build-mac-bundle.mjs',
    'apps/mac/src-tauri/tauri.installed.conf.json',
    'apps/mac/src-tauri/Cargo.lock',
    'packages/store/src/installed-keychain-helper.m',
    'packages/store/migrations/new.sql',
    'packages/store/migrations/meta/unknown.json',
    'packages/store/migrations/0037_extension.dylib',
    'packages/store/migrations/extra/0037_new.sql',
    'packages/store/src/test-native.cc',
    'packages/embeddings/package.json',
    'pnpm-lock.yaml',
    '.node-version',
    '.github/workflows/ci.yml',
  ]) {
    assert.equal(affectsPackage([path]), true, path);
    assert.equal(affectsPackage([...migration, path]), true, path);
  }
});

test('installed bootstrap and file-backed worker changes trigger packaging', () => {
  for (const file of [
    'installed',
    'boot',
    'database-client',
    'database-worker',
  ])
    assert.equal(affectsPackage([`apps/service/src/${file}.ts`]), true, file);
});
