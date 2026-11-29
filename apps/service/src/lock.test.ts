import Sqlite from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { acquireLocks, LockContended } from './lock.js';

test('distinguishes same-account contention, shared-directory contention and I/O errors', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'accomplice-lock-'));
  const dir = (name: string) => {
    const path = join(fixture, name);
    mkdirSync(path);
    return path;
  };
  const account = dir('account');
  const other = dir('other');
  const shared = dir('shared');
  const override = dir('override');
  const release = acquireLocks(account, shared);
  try {
    expect(() => acquireLocks(account, override)).toThrow(LockContended);
    // In the same process, use an independent connection to check the exact held lock.
    expect(() => acquireLocks(other, shared)).toThrow(LockContended);
    acquireLocks(other, other)();
    mkdirSync(join(override, 'service.lock.sqlite'));
    expect(() => acquireLocks(other, override)).toThrow(Sqlite.SqliteError);
    acquireLocks(other, other)();
  } finally {
    release();
    rmSync(fixture, { recursive: true, force: true });
  }
});
