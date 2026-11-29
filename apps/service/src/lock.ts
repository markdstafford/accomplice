import { join } from 'node:path';
import Sqlite from 'better-sqlite3';

export class LockContended extends Error {}

function hold(directory: string): Sqlite.Database {
  const db = new Sqlite(join(directory, 'service.lock.sqlite'), { timeout: 0 });
  try {
    if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') {
      throw new Error('Expected rollback journaling');
    }
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function release(locks: Sqlite.Database[]): void {
  // Closing rolls back the open transaction and releases the OS lock.
  try {
    locks.pop()?.close();
  } finally {
    locks.pop()?.close();
  }
}

export function acquireLocks(
  accountDirectory: string,
  dataDirectory: string,
): () => void {
  const locks: Sqlite.Database[] = [];
  try {
    locks.push(hold(accountDirectory));
    if (accountDirectory !== dataDirectory) locks.push(hold(dataDirectory));
  } catch (error) {
    release(locks);
    if (error instanceof Sqlite.SqliteError && error.code === 'SQLITE_BUSY')
      throw new LockContended();
    throw error;
  }
  return () => release(locks);
}
