import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import {
  drizzle,
  type BetterSQLite3Database,
} from 'drizzle-orm/better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { ChangeLog, type ChangeEntry, type ChangeRow } from './change-log.js';
import { changeLogRows, meta } from './schema/core.js';
import { installedVectorExtensionPath } from './vector-extension.js';

const migrationsFolder = fileURLToPath(
  new URL('../migrations/', import.meta.url),
);

export type Synchronous<T> = T &
  (Extract<T, PromiseLike<unknown>> extends never ? unknown : never);
export type WriteDatabase = Omit<BetterSQLite3Database, 'transaction'>;
export type ReadDatabase = Pick<
  BetterSQLite3Database,
  'select' | 'get' | 'all'
>;
export interface DatabaseTransaction {
  readonly db: WriteDatabase;
  recordChange(entry: ChangeEntry): number;
}
interface Scope {
  tx: DatabaseTransaction;
  before: Set<() => void>;
  hooks: Set<() => void>;
  entries: Omit<ChangeRow, 'committedAt'>[];
  db: WriteDatabase;
  head?: number;
  rollbackOnly?: boolean;
}

export function assertSynchronousCallback(fn: unknown): void {
  if (Object.prototype.toString.call(fn) === '[object AsyncFunction]')
    throw new TypeError('Database callbacks must be synchronous');
}
export function assertSynchronousResult(result: unknown): void {
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    'then' in result &&
    typeof result.then === 'function'
  ) {
    if (result instanceof Promise) void result.catch(() => undefined);
    throw new TypeError('Database callbacks must be synchronous');
  }
}

/** The writer permit expired before opening a transaction. */
export class WriterGateContention extends Error {
  readonly code = 'writer_gate_contention';
}

export class ApplicationDatabase {
  readonly #sqlite: Sqlite.Database;
  readonly #db: BetterSQLite3Database;
  readonly changeLog = new ChangeLog(this);
  #scope: Scope | undefined;
  readonly #finalizers = new Set<
    (
      tx: DatabaseTransaction,
      entries: readonly Omit<ChangeRow, 'committedAt'>[],
    ) => void
  >();
  #reading = false;
  #closed = false;
  #dispatching = false;
  readonly #notifications: (() => void)[][] = [];

  constructor(
    filename: string,
    private readonly now: () => number = Date.now,
    private readonly options: {
      beforeWrite?: () => () => void;
      fixtureRawWrite?: true;
      readonly?: boolean;
      fileMustExist?: boolean;
      /** Read a backup or a newly enrolled file before the writer selects WAL. */
      acceptExistingJournal?: true;
    } = {},
  ) {
    this.#sqlite = new Sqlite(filename, {
      timeout: 5000,
      readonly: options.readonly ?? false,
      fileMustExist: options.fileMustExist ?? false,
    });
    try {
      const journal = this.#sqlite.pragma(
        options.readonly ? 'journal_mode' : 'journal_mode = WAL',
        {
          simple: true,
        },
      );
      if (
        filename !== ':memory:' &&
        journal !== 'wal' &&
        !(
          options.readonly &&
          options.acceptExistingJournal &&
          journal === 'delete'
        )
      )
        throw new Error('Expected WAL journaling');
      if (!options.readonly) this.#sqlite.pragma('synchronous = FULL');
      this.#sqlite.pragma('foreign_keys = ON');
      this.#sqlite.pragma('busy_timeout = 5000');
      this.#db = drizzle(this.#sqlite);
    } catch (error) {
      this.#sqlite.close();
      throw error;
    }
  }

  requireTransaction(tx: DatabaseTransaction): WriteDatabase {
    if (
      this.#closed ||
      this.#reading ||
      !this.#sqlite.inTransaction ||
      !this.#scope ||
      this.#scope.tx !== tx
    )
      throw new Error('Expected a live transaction from this store');
    return this.#scope.db;
  }

  afterCommit(tx: DatabaseTransaction, hook: () => void): void {
    this.requireTransaction(tx);
    this.#scope!.hooks.add(hook);
  }

  /** Batch derived writes at the end of the same owner transaction. */
  beforeCommit(tx: DatabaseTransaction, hook: () => void): void {
    this.requireTransaction(tx);
    assertSynchronousCallback(hook);
    this.#scope!.before.add(hook);
  }

  /** Coalesce a notice after derived writes settle, before the log is flushed. */
  finalizeChanges(
    finalize: (
      tx: DatabaseTransaction,
      entries: readonly Omit<ChangeRow, 'committedAt'>[],
    ) => void,
  ): void {
    if (this.#scope) throw new Error('Cannot register a finalizer in a write');
    assertSynchronousCallback(finalize);
    this.#finalizers.add(finalize);
  }

  /** A multi-step mutation failed; the caller cannot catch it and commit partial effects. */
  markRollbackOnly(tx: DatabaseTransaction): void {
    this.requireTransaction(tx);
    this.#scope!.rollbackOnly = true;
  }

  /** Only synthetic writer fixtures may simulate a commit without app hooks. */
  fixtureWrite<T>(fn: (db: WriteDatabase) => Synchronous<T>): T {
    if (
      !this.options.fixtureRawWrite ||
      this.options.readonly ||
      this.#closed ||
      this.#scope ||
      this.#reading
    )
      throw new Error('Raw fixture write unavailable');
    assertSynchronousCallback(fn);
    const release = this.options.beforeWrite?.();
    let live = true;
    try {
      const db = this.#scopedDatabase(() => {
        if (!live) throw new Error('Expected a live fixture scope');
      });
      return this.#sqlite
        .transaction(() => {
          const result = fn(db);
          assertSynchronousResult(result);
          return result;
        })
        .immediate();
    } finally {
      live = false;
      release?.();
    }
  }

  transaction<T>(fn: (tx: DatabaseTransaction) => Synchronous<T>): T {
    if (this.options.readonly || this.#closed || this.#scope || this.#reading)
      throw new Error('Cannot start a closed or nested write transaction');
    assertSynchronousCallback(fn);

    const getDb = () => this.requireTransaction(tx);
    const tx: DatabaseTransaction = Object.freeze({
      get db() {
        return getDb();
      },
      recordChange: (entry: ChangeEntry) => {
        const db = getDb();
        const value = this.changeLog.validate(entry);
        const head =
          scope.head ??
          db.select({ head: meta.changeLogHead }).from(meta).get()!.head;
        const position = head + 1;
        if (!Number.isSafeInteger(position))
          throw new RangeError('Change log position overflow');
        scope.entries.push({ ...value, position });
        scope.head = position;
        this.changeLog.recorded(tx, { ...value, position });
        return position;
      },
    });
    const scopedDb = this.#scopedDatabase(() => {
      this.requireTransaction(tx);
    });
    const scope: Scope = {
      tx,
      before: new Set(),
      hooks: new Set(),
      entries: [],
      db: scopedDb,
    };
    let result: T;
    const release = this.options.beforeWrite?.();
    this.#scope = scope;
    try {
      // Reserve the write lock before inspecting state; a WAL read snapshot
      // cannot be upgraded after another writer commits.
      const write = this.#sqlite.transaction(() => {
        const value = fn(tx);
        assertSynchronousResult(value);
        for (const hook of scope.before) {
          if (scope.rollbackOnly) break;
          assertSynchronousResult(hook());
        }
        if (!scope.rollbackOnly)
          for (const finalize of this.#finalizers)
            assertSynchronousResult(finalize(tx, scope.entries));
        if (scope.rollbackOnly)
          throw new Error('Database transaction must roll back');
        if (!this.#sqlite.inTransaction)
          throw new Error('Write transaction was rolled back');
        if (scope.head !== undefined) {
          const previous = this.#db.select().from(meta).get()!
            .changeLogLastCommittedAt;
          const timestamp = Math.max(previous, this.now());
          if (!Number.isSafeInteger(timestamp))
            throw new RangeError('Invalid writer time');
          for (const entry of scope.entries)
            this.#db
              .insert(changeLogRows)
              .values({ ...entry, committedAt: timestamp })
              .run();
          this.#db
            .update(meta)
            .set({
              changeLogHead: scope.head,
              changeLogLastCommittedAt: timestamp,
            })
            .run();
        }
        return value;
      });
      result = write.immediate();
    } finally {
      this.#scope = undefined;
      release?.();
    }

    this.#notifications.push(
      scope.head === undefined
        ? [...scope.hooks]
        : [this.changeLog.notification(scope.head), ...scope.hooks],
    );
    if (!this.#dispatching) {
      this.#dispatching = true;
      try {
        for (let batch; (batch = this.#notifications.shift()); ) {
          for (const signal of batch) {
            try {
              const result: unknown = signal();
              if (result instanceof Promise) void result.catch(() => undefined);
            } catch {
              /* The transaction has already committed. */
            }
          }
        }
      } finally {
        this.#dispatching = false;
      }
    }
    return result;
  }

  /** Wrap the small SQLite driver surface Drizzle uses so even saved prepared queries expire. */
  #scopedDatabase(
    assertLive: () => void,
    readOnly = false,
  ): BetterSQLite3Database {
    return drizzle({
      prepare: (query: string) => {
        assertLive();
        const keyword = query
          .replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '')
          .match(/^[a-z]+/i)?.[0]
          ?.toUpperCase();
        if (
          readOnly
            ? !keyword ||
              !['SELECT', 'WITH', 'VALUES', 'EXPLAIN'].includes(keyword)
            : keyword &&
              [
                'BEGIN',
                'END',
                'COMMIT',
                'ROLLBACK',
                'SAVEPOINT',
                'RELEASE',
              ].includes(keyword)
        )
          throw new Error('SQL is not allowed in this database scope');
        const statement = this.#sqlite.prepare(query);
        const scopedStatement = {
          get: (...args: unknown[]) => {
            assertLive();
            return statement.get(...args);
          },
          all: (...args: unknown[]) => {
            assertLive();
            return statement.all(...args);
          },
          run: (...args: unknown[]) => {
            assertLive();
            return statement.run(...args);
          },
          raw: () => {
            assertLive();
            statement.raw();
            return scopedStatement;
          },
        };
        return scopedStatement;
      },
      transaction: () => {
        throw new Error('Cannot start a nested write transaction');
      },
    } as unknown as Sqlite.Database);
  }

  readCommitted<T>(fn: (db: ReadDatabase) => Synchronous<T>): T {
    if (this.#scope)
      throw new Error('Cannot read a committed snapshot inside a write');
    return this.read(fn);
  }

  /** A snapshot outside a write, or a read-only check inside the current write. */
  read<T>(fn: (db: ReadDatabase) => Synchronous<T>): T {
    if (this.#closed || this.#reading)
      throw new Error('Cannot start read scope');
    assertSynchronousCallback(fn);
    this.#sqlite.pragma('query_only = ON');
    this.#reading = true;
    let live = true;
    try {
      const scopedDb = this.#scopedDatabase(() => {
        if (!live) throw new Error('Expected a live read scope');
      }, true);
      const read = () => {
        const result = fn(scopedDb);
        assertSynchronousResult(result);
        return result;
      };
      return this.#scope ? read() : this.#sqlite.transaction(read)();
    } finally {
      live = false;
      this.#reading = false;
      this.#sqlite.pragma('query_only = OFF');
    }
  }

  assertCurrentSchema(): void {
    this.assertCompatibleSchema();
  }

  /** Offline callers may explicitly allow older migration journal indices. */
  assertCompatibleSchema(...previous: number[]): {
    index: number;
    current: boolean;
  } {
    const migrations = readMigrationFiles({ migrationsFolder });
    const installed = this.readCommitted((db) =>
      db.get<{ hash: string; createdAt: number }>(
        sql`SELECT hash, created_at AS createdAt FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`,
      ),
    );
    const latest = migrations.length - 1;
    for (const index of [latest, ...previous]) {
      const expected = migrations[index];
      if (
        expected &&
        installed?.hash === expected.hash &&
        installed.createdAt === expected.folderMillis
      )
        return { index, current: index === latest };
    }
    throw new Error('Incompatible installation schema');
  }

  /** Offline comparison may normalize a backup through a known journal index. */
  migrate(folder = migrationsFolder, throughIndex?: number): void {
    const migrations = readMigrationFiles({ migrationsFolder: folder });
    if (
      throughIndex !== undefined &&
      (!Number.isSafeInteger(throughIndex) || !migrations[throughIndex])
    )
      throw new Error('Unknown migration index');
    const pending =
      throughIndex === undefined
        ? migrations
        : migrations.slice(0, throughIndex + 1);
    this.transaction(({ db }) => {
      // Keep even creation of Drizzle's bookkeeping table in the pending batch.
      db.run(sql`CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC
      )`);
      const last = db.get<{ created_at: number }>(
        sql`SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1`,
      );
      for (const migration of pending) {
        if (last && migration.folderMillis <= last.created_at) continue;
        for (const statement of migration.sql) db.run(sql.raw(statement));
        db.run(sql`INSERT INTO "__drizzle_migrations" (hash, created_at)
          VALUES (${migration.hash}, ${migration.folderMillis})`);
      }
    });
  }

  /** Consistent copy including committed WAL content. Offline maintenance only. */
  async backup(
    filename: string,
    progress?: (remaining: number, total: number) => number,
  ) {
    if (this.#closed || this.#scope || this.#reading)
      throw new Error('Database busy');
    await this.#sqlite.backup(
      filename,
      progress && {
        progress: ({ remainingPages, totalPages }) =>
          progress(remainingPages, totalPages),
      },
    );
  }

  /** Writer startup only. An explicit trusted path is reserved for native fixtures. */
  loadVectorExtension(filename?: string): void {
    if (this.#scope || this.#reading || this.#closed)
      throw new Error('Database busy');
    const loadable = filename ?? installedVectorExtensionPath();
    if (!loadable) throw new Error('sqlite-vec package unavailable');
    this.#sqlite.loadExtension(loadable);
    const version = this.#db.get<{ version: string }>(
      sql`SELECT vec_version() AS version`,
    )?.version;
    if (version !== 'v0.1.6') throw new Error('Unsupported sqlite-vec version');
  }

  probe(): void {
    this.#db.get(sql`SELECT 1`);
  }

  /** After all product readers and jobs have closed, before releasing ownership. */
  checkpointForReplacement(): void {
    if (this.#scope || this.#reading || this.#closed || this.options.readonly)
      throw new Error('Database busy');
    this.#sqlite.pragma('busy_timeout = 0');
    const [checkpoint] = this.#sqlite.pragma('wal_checkpoint(TRUNCATE)') as {
      busy: number;
      log: number;
      checkpointed: number;
    }[];
    if (
      !checkpoint ||
      checkpoint.busy !== 0 ||
      checkpoint.log !== checkpoint.checkpointed
    )
      throw new Error('Database checkpoint did not finish');
  }

  close(): void {
    if (this.#scope || this.#reading)
      throw new Error('Cannot close an active store');
    if (this.#closed) return;
    this.#sqlite.close();
    this.#closed = true;
  }
}

export interface CommittedReader {
  readCommitted<T>(fn: (db: ReadDatabase) => Synchronous<T>): T;
  close(): void;
}

export function openCommittedReader(filename: string): CommittedReader {
  return new ApplicationDatabase(filename, Date.now, { readonly: true });
}
