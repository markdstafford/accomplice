import Sqlite from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { fileURLToPath } from 'node:url';

const migrationsFolder = fileURLToPath(
  new URL('../migrations/', import.meta.url),
);
export const priorReleaseSchema = 52;
/** The schema of the build in use when numbered releases began. It never moves. */
export const oldestReleaseSchema = 51;
const enrollmentIndex = 53;
const versionPattern =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/;

export class StorageReleaseError extends Error {
  constructor(
    readonly reason:
      | 'storage_floor_invalid'
      | 'downgrade_blocked'
      | 'migration_failed'
      | 'backup_failed',
  ) {
    super(reason);
  }
}

function versionParts(version: unknown) {
  const parts = typeof version === 'string' && versionPattern.exec(version);
  if (!parts) throw new StorageReleaseError('storage_floor_invalid');
  return parts;
}

export function compareReleaseVersions(left: string, right: string): number {
  const l = versionParts(left);
  const r = versionParts(right);
  const order = (a: string, b: string) => (a === b ? 0 : a > b ? 1 : -1);
  const numberOrder = (a: string, b: string) =>
    a.length - b.length || order(a, b);
  for (const i of [1, 2, 3]) {
    const comparison = numberOrder(l[i]!, r[i]!);
    if (comparison) return comparison;
  }
  if (!l[4] || !r[4]) return Number(!l[4]) - Number(!r[4]);
  const a = l[4].split('.');
  const b = r[4].split('.');
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    const comparison =
      xn && yn
        ? numberOrder(x, y)
        : xn !== yn
          ? Number(yn) - Number(xn)
          : order(x, y);
    if (comparison) return comparison;
  }
  return a.length - b.length;
}

const hasTable = (db: Sqlite.Database, name: string) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name);

function floor(db: Sqlite.Database): string | undefined {
  if (!hasTable(db, 'storage_release')) return undefined;
  const rows = db
    .prepare(
      'SELECT id, minimum_writer_version AS version FROM storage_release',
    )
    .all() as { id: number; version: string }[];
  if (!rows.length) return undefined;
  if (
    rows.length !== 1 ||
    rows[0]!.id !== 1 ||
    compareReleaseVersions(rows[0]!.version, '0.0.0') <= 0
  )
    throw new StorageReleaseError('storage_floor_invalid');
  return rows[0]!.version;
}

type Migrations = ReturnType<typeof readMigrationFiles>;
function inspect(db: Sqlite.Database, version: string, migrations: Migrations) {
  let index = -1;
  if (hasTable(db, '__drizzle_migrations')) {
    const recorded = db
      .prepare(
        'SELECT hash, created_at AS createdAt FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1',
      )
      .get() as { hash: string; createdAt: number } | undefined;
    index = migrations.findIndex(
      ({ hash, folderMillis }) =>
        recorded?.hash === hash && recorded.createdAt === folderMillis,
    );
    if (index < oldestReleaseSchema)
      throw new StorageReleaseError('migration_failed');
  } else if (
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
      .get()
  ) {
    throw new StorageReleaseError('migration_failed');
  }
  let minimum: string | undefined;
  try {
    minimum = floor(db);
    if (index < enrollmentIndex ? hasTable(db, 'storage_release') : !minimum)
      throw new Error('Inconsistent release floor');
  } catch {
    throw new StorageReleaseError('storage_floor_invalid');
  }
  if (minimum && compareReleaseVersions(version, minimum) < 0)
    throw new StorageReleaseError('downgrade_blocked');
  return { index, minimum };
}

/** Caller owns both the fixed maintenance lock and the v1 data lock. */
export function inspectInstalledRelease(filename: string, version: string) {
  const db = new Sqlite(filename, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() =>
      inspect(db, version, readMigrationFiles({ migrationsFolder })),
    )();
  } finally {
    db.close();
  }
}

/** Unnumbered/development writers must not write to a numbered installation. */
export function rejectInstalledFloor(filename: string): void {
  const db = new Sqlite(filename, { readonly: true, fileMustExist: true });
  try {
    if (floor(db)) throw new StorageReleaseError('downgrade_blocked');
  } finally {
    db.close();
  }
}

/** Caller checked a backup while holding ownership; do not switch journal mode here. */
export function authorizeInstalledRelease(
  filename: string,
  version: string,
  /** A current Browse certificate already verified under ownership. */
  browseCertificate?: string,
) {
  if (compareReleaseVersions(version, '0.0.0') <= 0)
    throw new StorageReleaseError('storage_floor_invalid');
  const migrations = readMigrationFiles({ migrationsFolder });
  const db = new Sqlite(filename);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    db.pragma('fullfsync = ON');
    if (
      db.pragma('synchronous', { simple: true }) !== 2 ||
      db.pragma('fullfsync', { simple: true }) !== 1
    )
      throw new StorageReleaseError('storage_floor_invalid');

    // For an enrolled store this is a standalone monotonic commit. For first
    // enrollment the exact hash and the floor must become visible together.
    db.transaction(() => {
      const { index, minimum } = inspect(db, version, migrations);
      if (minimum) {
        if (compareReleaseVersions(version, minimum) > 0)
          db.prepare(
            'UPDATE storage_release SET minimum_writer_version = ? WHERE id = 1',
          ).run(version);
        return;
      }
      for (const statement of migrations[enrollmentIndex]!.sql)
        db.exec(statement);
      db.prepare(
        'INSERT INTO storage_release (id, minimum_writer_version) VALUES (1, ?)',
      ).run(version);
      db.exec(
        'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)',
      );
      const record = db.prepare(
        'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
      );
      for (let i = index + 1; i <= enrollmentIndex; ++i) {
        const migration = migrations[i]!;
        if (i !== enrollmentIndex)
          for (const statement of migration.sql) db.exec(statement);
        record.run(migration.hash, migration.folderMillis);
      }
      // Neither 0052 nor 0053 changes what the certificate proved: 0052 only
      // adds a change counter. Carry it forward in the same enrollment commit.
      if (browseCertificate !== undefined) {
        if (
          index < oldestReleaseSchema ||
          index >= enrollmentIndex ||
          db
            .prepare(
              `
            UPDATE browse_routing_coverage
            SET certification = json_set(certification, '$[1]', ?)
            WHERE certification = ? AND json_extract(certification, '$[1]') = ?
          `,
            )
            .run(
              migrations[enrollmentIndex]!.hash,
              browseCertificate,
              migrations[index]!.hash,
            ).changes !== 1
        )
          throw new StorageReleaseError('migration_failed');
      }
    }).immediate();
  } finally {
    db.close();
  }
}
