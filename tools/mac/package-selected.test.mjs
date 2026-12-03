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

test('packaging, locked dependencies, and raw native resources trigger packaging', () => {
  for (const path of [
    'tools/mac/package.mjs',
    'tools/service/project.json',
    'tools/build-mac-bundle.mjs',
    'apps/mac/src-tauri/tauri.installed.conf.json',
    'apps/mac/src-tauri/Cargo.lock',
    'packages/store/src/keychain-helper.m',
    'packages/store/migrations/new.sql',
    'packages/store/src/test-native.cc',
    'packages/embeddings/package.json',
    'pnpm-lock.yaml',
    '.node-version',
    '.github/workflows/ci.yml',
  ]) {
    assert.equal(affectsPackage([path]), true, path);
  }
});
