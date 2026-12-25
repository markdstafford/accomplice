import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import Sqlite from 'better-sqlite3';
import {
  browseCoverage,
  browseLedgerBoundary,
  browsePublicationBoundary,
  browseRouteBatches,
  browseRoutingCertified,
  browseRoutingFormat,
  certifyBrowseRouting,
  describeBrowseRoutes,
  finishBrowseRoutes,
  writeBrowseRouteBatch,
} from '@accomplice/conversations';
import {
  ApplicationDatabase,
  decodeReadJson,
  readViewReadFence,
  type ReadDatabase,
} from '@accomplice/store';
import { readBackgroundIntent } from './background-intent.js';
import { acquireLocks } from './lock.js';
import { canonicalDirectory, readSettings } from './settings.js';

const blocker = 'browse-preparation.json';
const fixedStatus = '{"version":1,"code":"preparation_required"}\n';
const reserveBytes = 64 * 1024 * 1024;
// Legacy activation and later additive upgrade baselines are recognized by
// offline maintenance only. A new migration adds the index before it here.
// Installed boot still checks the current hash.
const priorBrowseSchemas = [34, 35, 36, 43, 44, 45, 46] as const;
const evidenceGateSchema = 36;

function exists(filename: string) {
  try {
    lstatSync(filename);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
function privatePath(filename: string, directory = false) {
  const st = lstatSync(filename);
  if (
    (directory ? !st.isDirectory() : !st.isFile()) ||
    st.uid !== process.geteuid?.() ||
    (st.mode & 0o077) !== 0
  )
    throw new Error('untrusted_path');
}
function syncPath(filename: string) {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function atomicRecord(directory: string, filename: string, value: string) {
  const temporary = join(directory, '.browse-' + randomUUID());
  try {
    writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' });
    syncPath(temporary);
    renameSync(temporary, join(directory, filename));
    syncPath(directory);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function persistPreparationBlocker(account: string) {
  privatePath(account, true);
  atomicRecord(account, blocker, fixedStatus);
}

function openReadOnly(filename: string) {
  privatePath(filename);
  return new ApplicationDatabase(filename, Date.now, {
    readonly: true,
    fileMustExist: true,
  });
}

/** Installed boot guard. It has no writable handle and never migrates. A
 * latched negative status can only be cleared by successful maintenance. */
export function installedBrowseAllowed(account: string, filename: string) {
  if (exists(join(account, blocker))) return false;
  if (!exists(filename)) return true;
  const database = openReadOnly(filename);
  try {
    const schemaMatches = database.readCommitted(
      (db) =>
        !!db.get(
          sql`SELECT 1 FROM sqlite_schema WHERE name = 'browse_routing_coverage'`,
        ),
    );
    if (!schemaMatches) return false;
    try {
      database.assertCurrentSchema();
    } catch {
      return false;
    }
    return database.readCommitted(browseRoutingCertified);
  } finally {
    database.close();
  }
}

function boundary(db: ReadDatabase) {
  return {
    ...browseLedgerBoundary(db),
    served: browsePublicationBoundary(db),
    authority: readViewReadFence(db),
  };
}
type Boundary = ReturnType<typeof boundary>;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const authority = ({ through, operation, served, authority }: Boundary) => ({
  through,
  operation,
  served,
  authority,
});

async function checksum(filename: string) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(filename, {
    highWaterMark: 65536,
  }))
    hash.update(block);
  return hash.digest('hex');
}

async function checkBackup(
  filename: string,
  directory: string,
  expected: Boundary,
  check: () => void,
  checkCopy?: (filename: string) => Promise<void>,
) {
  const copy = mkdtempSync(join(directory, 'restore-check-'));
  const checkPath = join(copy, 'restore.sqlite');
  try {
    copyFileSync(filename, checkPath, constants.COPYFILE_EXCL);
    check();
    const database = openReadOnly(checkPath);
    try {
      database.readCommitted((db) => {
        if (
          !same(boundary(db), expected) ||
          db
            .all<{ integrity_check: string }>(
              sql`SELECT * FROM pragma_integrity_check`,
            )
            .some(({ integrity_check }) => integrity_check !== 'ok')
        )
          throw new Error('invalid_backup');
      });
    } finally {
      database.close();
    }
    check();
    if ((await checksum(filename)) !== (await checksum(checkPath)))
      throw new Error('invalid_backup');
    check();
    await checkCopy?.(checkPath);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function clearBlocker(account: string) {
  const path = join(account, blocker);
  if (exists(path)) {
    privatePath(path);
    if (readFileSync(path, 'utf8') !== fixedStatus)
      throw new Error('invalid_status');
    unlinkSync(path);
    syncPath(account);
  }
}

type Ledger = Parameters<typeof describeBrowseRoutes>[1];
type Preparation = { version: 1; basis: Boundary; sha256: string };

export async function prepareBrowseRouting(
  options: {
    accountHome?: string;
    signal?: AbortSignal;
    report?(progress: object): void;
  } = {},
) {
  const start = performance.now();
  const report = (progress: object) =>
    options.report?.({
      ...progress,
      elapsedMs: Math.round(performance.now() - start),
    });
  const home = options.accountHome ?? userInfo().homedir;
  const account = canonicalDirectory(home);
  const data = readSettings({}, home).dataDirectory;
  privatePath(account, true);
  privatePath(data, true);
  const check = () => {
    if (options.signal?.aborted) throw new Error('interrupted');
    if (readBackgroundIntent(account) !== 'maintenance-hold')
      throw new Error('maintenance_hold_required');
  };
  check();
  const release = acquireLocks(account, data);
  let database: ApplicationDatabase | undefined;
  try {
    check();
    privatePath(account, true);
    privatePath(data, true);
    const filename = join(data, 'accomplice.sqlite');
    const disk = (bytes: number) => {
      const { bsize, bavail } = statfsSync(data);
      if (bsize * bavail < bytes + reserveBytes)
        throw new Error('insufficient_space');
    };
    database = openReadOnly(filename);
    const { current } = database.assertCompatibleSchema(...priorBrowseSchemas);
    const snapshot = database.readCommitted(boundary);
    if (current && database.readCommitted(browseRoutingCertified)) {
      clearBlocker(account);
      report({ phase: 'certified', operations: snapshot.through });
      return;
    }
    persistPreparationBlocker(account);
    const directory = join(data, 'browse-routing-preparation');
    if (!exists(directory)) mkdirSync(directory, { mode: 0o700 });
    privatePath(directory, true);
    const record = join(directory, 'verified.json');
    const backup = join(directory, 'backup.sqlite');
    let verified: Preparation;
    if (exists(record)) {
      privatePath(record);
      privatePath(backup);
      verified = JSON.parse(readFileSync(record, 'utf8')) as Preparation;
      if (
        verified.version !== 1 ||
        !same(authority(verified.basis), authority(snapshot)) ||
        verified.sha256 !== (await checksum(backup))
      )
        throw new Error('incompatible_preparation');
    } else {
      if (exists(backup)) throw new Error('unverified_backup_exists');
      const pageBytes = database.readCommitted((db) => {
        const count = db.get<{ page_count: number }>(
          sql`SELECT * FROM pragma_page_count`,
        )!.page_count;
        const size = db.get<{ page_size: number }>(
          sql`SELECT * FROM pragma_page_size`,
        )!.page_size;
        return count * size;
      });
      // Estimate normalized payload plus indexes/WAL from actual bounded
      // ledger pages. No content is printed, and the estimate is not a quota.
      let encoded = 0;
      for (let after = 0; after < snapshot.through;) {
        check();
        const page = database.readCommitted((db) =>
          db.all<{ sequence: number; bytes: number }>(sql`
          SELECT sequence, length(CAST(delta AS BLOB)) AS bytes FROM conversation_history
          WHERE sequence > ${after} AND sequence <= ${snapshot.through} ORDER BY sequence LIMIT 32
        `),
        );
        if (!page.length) throw new Error('incomplete_ledger');
        encoded += page.reduce((sum, entry) => sum + entry.bytes + 512, 0);
        after = page.at(-1)!.sequence;
        await yieldTurn();
      }
      const estimate = 2 * pageBytes + 4 * encoded;
      report({
        phase: 'preflight',
        backupBytes: pageBytes,
        restoreCheckBytes: pageBytes,
        routingAndWalBytes: 4 * encoded,
        reserveBytes,
      });
      disk(estimate);
      const temporary = join(directory, '.backup-' + randomUUID());
      try {
        report({ phase: 'backup' });
        await database.backup(temporary, () => {
          check();
          disk(pageBytes);
          return 32;
        });
        chmodSync(temporary, 0o600);
        await checkBackup(temporary, directory, snapshot, check);
        verified = {
          version: 1,
          basis: snapshot,
          sha256: await checksum(temporary),
        };
        syncPath(temporary);
        renameSync(temporary, backup);
        atomicRecord(directory, 'verified.json', JSON.stringify(verified));
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    database.close();
    check();
    database = new ApplicationDatabase(filename, Date.now, {
      fileMustExist: true,
    });
    database.migrate();
    const store = database;
    store.transaction((tx) => {
      if (!same(authority(snapshot), authority(boundary(tx.db))))
        throw new Error('authority_changed');
      if (!browseCoverage(tx.db))
        tx.db.run(sql`
          INSERT INTO browse_routing_coverage (format, "through", operation)
          VALUES (${browseRoutingFormat}, 0, NULL)
        `);
    });
    let coverage = store.readCommitted((db) => {
      const cursor = browseCoverage(db)!;
      const prior =
        cursor.through === 0
          ? null
          : db.get<{ id: string }>(
              sql`SELECT id FROM conversation_history WHERE sequence = ${cursor.through}`,
            )?.id;
      if (prior !== cursor.operation || cursor.through > snapshot.through)
        throw new Error('invalid_cursor');
      return cursor;
    });
    report({
      phase: 'routing',
      operations: coverage.through,
      target: snapshot.through,
    });
    while (coverage.through < snapshot.through) {
      check();
      const sequence: number = coverage.through + 1;
      const raw = store.readCommitted((db) =>
        db.get<Omit<Ledger, 'delta'> & { encoded: string }>(sql`
        SELECT sequence, id, kind, delta AS encoded FROM conversation_history
        WHERE sequence = ${sequence}
      `),
      );
      if (!raw) throw new Error('incomplete_ledger');
      const decoder = decodeReadJson(raw.encoded);
      let decoded = decoder.next();
      while (!decoded.done) {
        check();
        await yieldTurn();
        decoded = decoder.next();
      }
      const operation: Ledger = {
        ...raw,
        delta: decoded.value as Ledger['delta'],
      };
      const plan = store.readCommitted((db) =>
        describeBrowseRoutes(db, operation),
      );
      const total = browseRouteBatches(plan);
      const pending = coverage.pending
        ? (JSON.parse(coverage.pending) as { id: string; next: number })
        : undefined;
      if (
        pending &&
        (pending.id !== raw.id ||
          !Number.isSafeInteger(pending.next) ||
          pending.next < 0 ||
          pending.next > total)
      )
        throw new Error('invalid_cursor');
      for (let batch = pending?.next ?? 0; batch < total; batch++) {
        check();
        disk(1024 * 1024);
        store.transaction((tx) => {
          writeBrowseRouteBatch(tx, sequence, plan, batch * 32);
          tx.db.run(sql`
            UPDATE browse_routing_coverage SET pending = ${JSON.stringify({ id: raw.id, next: batch + 1 })}
            WHERE format = ${browseRoutingFormat}
          `);
        });
        await yieldTurn();
      }
      store.transaction((tx) => finishBrowseRoutes(tx, operation));
      coverage = {
        ...coverage,
        through: sequence,
        operation: raw.id,
        pending: null,
      };
      if (sequence % 1024 === 0)
        report({
          phase: 'routing',
          operations: sequence,
          target: snapshot.through,
        });
      await yieldTurn();
    }
    check();
    store.transaction((tx) => {
      if (!same(authority(snapshot), authority(boundary(tx.db))))
        throw new Error('authority_changed');
      certifyBrowseRouting(tx);
    });
    if (!store.readCommitted(browseRoutingCertified))
      throw new Error('invalid_certificate');
    clearBlocker(account);
    report({ phase: 'certified', operations: snapshot.through });
  } finally {
    try {
      database?.close();
    } finally {
      release();
    }
  }
}

/** Compare every application table except the derived Browse routing tables. */
async function originalDataDigest(filename: string, signal?: AbortSignal) {
  const db = new Sqlite(filename, { readonly: true, fileMustExist: true });
  db.defaultSafeIntegers();
  try {
    const hash = createHash('sha256');
    const tables = db
      .prepare(
        `
      SELECT name, sql FROM sqlite_schema
      WHERE type = 'table' AND name NOT IN (
        '__drizzle_migrations', 'browse_routing_entries', 'browse_routing_links',
        'browse_routing_coverage'
      )
      ORDER BY name
    `,
      )
      .all() as { name: string; sql: string }[];
    const check = () => {
      if (signal?.aborted) throw new Error('interrupted');
    };
    const write = (value: unknown) =>
      hash
        .update(
          JSON.stringify(value, (_key, item: unknown) =>
            typeof item === 'bigint' ? { integer: String(item) } : item,
          ),
        )
        .update('\n');
    for (const table of tables) {
      check();
      write(table);
      // Reading a vec0 table needs the sqlite-vec extension. Its rows live in
      // ordinary companion tables ("<name>_rowids", "<name>_chunks",
      // "<name>_vector_chunks00"), which this loop reads in full. Its own
      // definition is already in the digest, so nothing goes uncompared.
      if (/^CREATE VIRTUAL TABLE .+ USING vec0\s*\(/is.test(table.sql))
        continue;
      // Respect primary keys for WITHOUT ROWID tables. Unknown table
      // formats fail closed rather than skipping authoritative data.
      const name = '"' + table.name.replaceAll('"', '""') + '"';
      const columns = db
        .prepare(
          'SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk',
        )
        .all(table.name) as { name: string }[];
      const key = columns.length
        ? columns
            .map(({ name: column }) => '"' + column.replaceAll('"', '""') + '"')
            .join(', ')
        : 'rowid';
      const rows = db
        .prepare(`SELECT * FROM ${name} ORDER BY ${key}`)
        .raw()
        .iterate();
      let count = 0;
      for (const row of rows) {
        write(row);
        if (++count % 32 === 0) {
          check();
          await yieldTurn();
        }
      }
    }
    return hash.digest('hex');
  } finally {
    db.close();
  }
}

export async function restoreBrowseRoutingBackup(
  options: {
    accountHome?: string;
    signal?: AbortSignal;
    report?(progress: object): void;
  } = {},
) {
  const start = performance.now();
  const home = options.accountHome ?? userInfo().homedir;
  const account = canonicalDirectory(home);
  const data = readSettings({}, home).dataDirectory;
  const filename = join(data, 'accomplice.sqlite');
  privatePath(account, true);
  privatePath(data, true);
  const check = () => {
    if (options.signal?.aborted) throw new Error('interrupted');
    if (readBackgroundIntent(account) !== 'maintenance-hold')
      throw new Error('maintenance_hold_required');
  };
  check();
  const release = acquireLocks(account, data);
  try {
    check();
    privatePath(filename);
    const directory = join(data, 'browse-routing-preparation');
    privatePath(directory, true);
    const record = join(directory, 'verified.json');
    const backup = join(directory, 'backup.sqlite');
    privatePath(record);
    privatePath(backup);
    const verified = JSON.parse(readFileSync(record, 'utf8')) as Preparation;
    if (verified.version !== 1 || (await checksum(backup)) !== verified.sha256)
      throw new Error('invalid_backup');

    const db = openReadOnly(filename);
    let schema: ReturnType<ApplicationDatabase['assertCompatibleSchema']>;
    try {
      schema = db.assertCompatibleSchema(...priorBrowseSchemas);
      if (
        !same(authority(db.readCommitted(boundary)), authority(verified.basis))
      )
        throw new Error('authority_changed');
    } finally {
      db.close();
    }
    const { bsize, bavail } = statfsSync(data);
    if (bsize * bavail < lstatSync(backup).size + reserveBytes)
      throw new Error('insufficient_space');
    await checkBackup(
      backup,
      directory,
      verified.basis,
      check,
      async (copy) => {
        // Compare at the original's actual migration, not the bundled latest.
        // This includes lifecycle gates and Team evidence written since
        // preparation, while still allowing restore of a verified 0036 store.
        if (schema.index >= evidenceGateSchema) {
          const comparison = new ApplicationDatabase(copy, Date.now, {
            fileMustExist: true,
          });
          try {
            const index = comparison.assertCompatibleSchema(
              ...priorBrowseSchemas,
            ).index;
            if (index < schema.index)
              comparison.migrate(undefined, schema.index);
            else if (index !== schema.index)
              throw new Error('authority_changed');
          } finally {
            comparison.close();
          }
        }
        if (
          (await originalDataDigest(filename, options.signal)) !==
          (await originalDataDigest(copy, options.signal))
        )
          throw new Error('authority_changed');
      },
    );
    check();
    const restored = join(directory, 'verified-copy-' + randomUUID());
    const failed = join(directory, 'failed-store-' + randomUUID());
    persistPreparationBlocker(account);
    try {
      copyFileSync(backup, restored, constants.COPYFILE_EXCL);
      if ((await checksum(restored)) !== verified.sha256)
        throw new Error('invalid_backup');
      syncPath(restored);
      const sqlite = new Sqlite(filename, { fileMustExist: true, timeout: 0 });
      try {
        sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } finally {
        sqlite.close();
      }
      check();
      // Never overlay a database still carrying a WAL or SHM attachment.
      if (exists(filename + '-wal') || exists(filename + '-shm'))
        throw new Error('restore_not_isolated');
      linkSync(filename, failed);
      syncPath(directory);
      renameSync(restored, filename);
      syncPath(data);
      options.report?.({
        phase: 'restored',
        elapsedMs: Math.round(performance.now() - start),
      });
    } finally {
      rmSync(restored, { force: true });
    }
  } finally {
    release();
  }
}
