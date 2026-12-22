import { sql } from 'drizzle-orm';
import type { ReadDatabase } from './database.js';
import { readLogHead } from './change-log.js';

/** The revision protects private read inputs (including normalized pairs and
 * reference permits); the public marker still uses only the log head. */
export function readViewReadFence(db: ReadDatabase) {
  const { databaseId, head } = readLogHead(db);
  // Text avoids lossy conversion of SQLite's full signed 64-bit counter.
  const row = db.get<{ revision: string }>(
    sql`SELECT CAST(revision AS TEXT) AS revision FROM view_read_fence WHERE id = 1`,
  );
  if (!row) throw new Error('Missing view read fence');
  return { databaseId, head, revision: row.revision };
}
