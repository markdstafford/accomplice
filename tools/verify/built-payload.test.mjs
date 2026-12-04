import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyWorkspaceDist } from '../mac/workspace-payload.mjs';

test('service package staging preserves the actual compiled attention coverage module', () => {
  // Run after the service build (the migration verification target depends on it).
  const from = 'packages/attention/dist';
  const temporary = mkdtempSync(join(tmpdir(), 'built-payload-'));
  try {
    copyWorkspaceDist(from, temporary);
    const path = 'choices/coverage.js';
    assert.deepEqual(
      readFileSync(join(temporary, path)),
      readFileSync(join(from, path)),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
