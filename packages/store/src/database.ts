import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import {
  drizzle,
  type BetterSQLite3Database,
} from 'drizzle-orm/better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const migrationsFolder = fileURLToPath(
  new URL('../migrations/', import.meta.url),
);

export class ApplicationDatabase {
  readonly #sqlite: Sqlite.Database;
  readonly #db: BetterSQLite3Database;

  constructor(filename: string) {
    this.#sqlite = new Sqlite(filename, { timeout: 5000 });
    try {
      const journal = this.#sqlite.pragma('journal_mode = WAL', {
        simple: true,
      });
      if (filename !== ':memory:' && journal !== 'wal')
        throw new Error('Expected WAL journaling');
      this.#sqlite.pragma('synchronous = FULL');
      this.#sqlite.pragma('foreign_keys = ON');
      this.#sqlite.pragma('busy_timeout = 5000');
      this.#db = drizzle(this.#sqlite);
    } catch (error) {
      this.#sqlite.close();
      throw error;
    }
  }

  transaction<T>(
    fn: (
      db: BetterSQLite3Database,
    ) => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never),
  ): T {
    if (Object.prototype.toString.call(fn) === '[object AsyncFunction]') {
      throw new TypeError('Database transactions must be synchronous');
    }

    return this.#sqlite.transaction(() => {
      const result = fn(this.#db);
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        'then' in result &&
        typeof result.then === 'function'
      ) {
        // Do not invoke arbitrary thenables. The synchronous writes still roll back.
        if (result instanceof Promise) void result.catch(() => undefined);
        throw new TypeError('Database transactions must be synchronous');
      }
      return result;
    })();
  }

  migrate(folder = migrationsFolder): void {
    const migrations = readMigrationFiles({ migrationsFolder: folder });
    this.transaction((db) => {
      // Keep even creation of Drizzle's bookkeeping table in the pending batch.
      db.run(sql`CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC
      )`);
      const last = db.get<{ created_at: number }>(
        sql`SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1`,
      );
      for (const migration of migrations) {
        if (last && migration.folderMillis <= last.created_at) continue;
        for (const statement of migration.sql) db.run(sql.raw(statement));
        db.run(sql`INSERT INTO "__drizzle_migrations" (hash, created_at)
          VALUES (${migration.hash}, ${migration.folderMillis})`);
      }
    });
  }

  probe(): void {
    this.#db.get(sql`SELECT 1`);
  }

  close(): void {
    this.#sqlite.close();
  }
}
