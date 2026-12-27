import assert from 'node:assert/strict';
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

test('service package staging keeps every file the service starts by path', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'built-payload-'));
  try {
    copyWorkspaceDist('apps/service/dist', temporary);
    const started = globSync('**/*.js', { cwd: temporary }).flatMap((file) =>
      [
        ...readFileSync(join(temporary, file), 'utf8').matchAll(
          /new URL\('(\.[^']+\.js)', import\.meta\.url\)/g,
        ),
      ].map(([, path]) => join(dirname(file), path)),
    );
    assert.ok(started.includes('claude-login.js'));
    assert.ok(started.includes('claude-inspect.js'));
    assert.deepEqual(
      started.filter((path) => !existsSync(join(temporary, path))),
      // Started only in development, and left out on purpose.
      ['development.js'],
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
