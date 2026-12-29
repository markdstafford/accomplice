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
  let failure: unknown;
  for (let lock; (lock = locks.pop()); ) {
    try {
      lock.close();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

export function acquireLocks(
  accountDirectory: string,
  dataDirectory: string,
  maintenanceDirectory?: string,
): () => void {
  const locks: Sqlite.Database[] = [];
  try {
    for (const directory of new Set([
      ...(maintenanceDirectory ? [maintenanceDirectory] : []),
      accountDirectory,
      dataDirectory,
    ]))
      locks.push(hold(directory));
  } catch (error) {
    release(locks);
    if (error instanceof Sqlite.SqliteError && error.code === 'SQLITE_BUSY')
      throw new LockContended();
    throw error;
  }
  return () => release(locks);
}
