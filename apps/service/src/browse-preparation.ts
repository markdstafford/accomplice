import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import Sqlite from 'better-sqlite3';
import { z } from 'zod';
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
  authorizeInstalledRelease,
  compareReleaseVersions,
  decodeReadJson,
  inspectInstalledRelease,
  priorReleaseSchema,
  readViewReadFence,
  rejectInstalledFloor,
  StorageReleaseError,
  type ReadDatabase,
} from '@accomplice/store';
import { readBackgroundIntent } from './background-intent.js';
import { acquireLocks } from './lock.js';
import {
  canonicalDirectory,
  privateMaintenanceDirectory,
  readSettings,
} from './settings.js';
import manifest from '../package.json' with { type: 'json' };

const blocker = 'browse-preparation.json';
const fixedStatus = '{"version":1,"code":"preparation_required"}\n';
const reserveBytes = 64 * 1024 * 1024;
// Legacy activation and later additive upgrade baselines are recognized by
// offline maintenance only. A new migration adds the index before it here.
// Installed boot still checks the current hash.
const priorBrowseSchemas = [
  34,
  35,
  36,
  43,
  44,
  45,
  46,
  47,
  48,
  49,
  50,
  51,
  priorReleaseSchema,
] as const;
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

function openReadOnly(filename: string, acceptExistingJournal?: true) {
  privatePath(filename);
  return new ApplicationDatabase(filename, Date.now, {
    readonly: true,
    fileMustExist: true,
    ...(acceptExistingJournal && { acceptExistingJournal }),
  });
}

/** Installed boot guard. It has no writable handle and never migrates. A
 * latched negative status can only be cleared by successful maintenance. */
export function installedBrowseAllowed(
  account: string,
  filename: string,
  legacy = false,
) {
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
      const schema = database.assertCompatibleSchema(
        ...(legacy ? [priorReleaseSchema] : []),
      );
      if (legacy && schema.index !== priorReleaseSchema) return false;
    } catch {
      return false;
    }
    return database.readCommitted(browseRoutingCertified);
  } finally {
    database.close();
  }
}

/** The original service can latch a generic refusal after seeing the new
 * hash. Only retire a plain marker after independently checking the database,
 * and never hide unfinished Browse maintenance artifacts. */
async function staleNumberedRefusal(
  account: string,
  data: string,
): Promise<boolean> {
  const marker = join(account, blocker);
  if (!exists(marker)) return false;
  privatePath(marker);
  const status = lstatSync(marker);
  try {
    if (
      status.size > 512 ||
      JSON.stringify(JSON.parse(readFileSync(marker, 'utf8'))) !==
        fixedStatus.trim()
    )
      throw new Error('invalid refusal');
    for (const name of readdirSync(data)) {
      if (!name.startsWith(preparationName)) continue;
      if (name !== preparationName && name !== preparationName + '.previous')
        throw new Error('unfinished preparation');
      if (!(await readPreparation(join(data, name))).finished)
        throw new Error('unfinished preparation');
    }
  } catch {
    throw new StorageReleaseError('migration_failed');
  }
  return true;
}

/** Called with both ownership locks, a maintenance hold and no live writer. */
export async function saveNumberedRecovery(
  filename: string,
  destination: string,
  version: string,
  check: () => void,
) {
  const source = inspectInstalledRelease(filename, version);
  if (!source.minimum) throw new Error('invalid_backup');
  const database = openReadOnly(filename, true);
  try {
    if (!database.readCommitted(browseRoutingCertified))
      throw new Error('invalid_certificate');
    const committed = database.readCommitted(boundary);
    await database.backup(destination, () => {
      check();
      return 128;
    });
    chmodSync(destination, 0o600);
    await checkBackup(
      destination,
      dirname(destination),
      committed,
      check,
      async (copy) => {
        if (!same(source, inspectInstalledRelease(copy, version)))
          throw new Error('invalid_backup');
      },
    );
    syncPath(destination);
    atomicRecord(
      dirname(dirname(destination)),
      'startup-copy.json',
      JSON.stringify({
        version,
        source,
        committed,
        original: await sqliteFilesDigest(filename),
        snapshot: await checksum(destination),
      }),
    );
  } finally {
    database.close();
  }
}

async function sqliteFilesDigest(filename: string) {
  return Promise.all(
    [filename, filename + '-wal'].map(async (path) =>
      exists(path) && lstatSync(path).size !== 0 ? await checksum(path) : null,
    ),
  );
}

async function matchesNumberedRecovery(
  maintenance: string,
  filename: string,
  version: string,
  source: ReturnType<typeof inspectInstalledRelease>,
  committed: Boundary,
) {
  try {
    const pending = join(maintenance, 'pending.json');
    privatePath(pending);
    const tx = JSON.parse(readFileSync(pending, 'utf8'));
    if (
      tx.command !== 'update' ||
      tx.phase !== 'start' ||
      tx.version !== version ||
      typeof tx.id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(tx.id)
    )
      return false;
    const root = join(maintenance, 'transactions', tx.id);
    const manifest = join(root, 'verified.json');
    const backup = join(root, 'data/accomplice.sqlite');
    const record = join(root, 'startup-copy.json');
    for (const path of [manifest, backup, record]) privatePath(path);
    const evidence = JSON.parse(readFileSync(record, 'utf8'));
    return (
      evidence.version === version &&
      same(source, evidence.source) &&
      same(committed, evidence.committed) &&
      same(evidence.original, await sqliteFilesDigest(filename)) &&
      evidence.snapshot === (await checksum(backup))
    );
  } catch {
    return false;
  }
}

/** Startup already holds fixed and v1 ownership; no product connection is open. */
export async function prepareNumberedStorage(
  account: string,
  data: string,
  maintenance: string,
  filename: string,
  version: string,
  check: () => void,
  beforeWrite: () => void = () => {},
) {
  const stale = await staleNumberedRefusal(account, data);
  if (!exists(filename)) {
    if (stale) throw new StorageReleaseError('migration_failed');
    check();
    beforeWrite();
    authorizeInstalledRelease(filename, version);
    return;
  }
  privatePath(filename);
  const source = inspectInstalledRelease(filename, version);
  let browseCertificate: string | undefined;
  if (source.index !== -1) {
    const database = openReadOnly(filename, true);
    try {
      const qualified = database.readCommitted(browseRoutingCertified);
      const coverage = database.readCommitted(browseCoverage);
      // Fresh enrollment can be interrupted after its atomic commit but before
      // the worker initializes the empty Browse certificate.
      const empty =
        !stale &&
        source.minimum &&
        coverage?.through === 0 &&
        !coverage.certification &&
        !coverage.pending;
      if (!qualified && !empty)
        throw new StorageReleaseError('migration_failed');
      if (!source.minimum && qualified)
        browseCertificate = coverage?.certification ?? undefined;
      if (
        !source.minimum ||
        (compareReleaseVersions(version, source.minimum) > 0 &&
          !(await matchesNumberedRecovery(
            maintenance,
            filename,
            version,
            source,
            database.readCommitted(boundary),
          )))
      ) {
        try {
          const needed =
            3 *
              (lstatSync(filename).size +
                (exists(filename + '-wal')
                  ? lstatSync(filename + '-wal').size
                  : 0)) +
            reserveBytes;
          const { bsize, bavail } = statfsSync(maintenance);
          if (needed > bsize * bavail) throw new Error('insufficient_space');
          // Only the durable manifest makes this usable as a checked copy.
          const directory = mkdtempSync(join(maintenance, 'startup-backup-'));
          syncPath(maintenance);
          const backup = join(directory, 'backup.sqlite');
          const committed = database.readCommitted(boundary);
          await database.backup(backup, () => {
            check();
            return 128;
          });
          chmodSync(backup, 0o600);
          await checkBackup(
            backup,
            directory,
            committed,
            check,
            async (copy) => {
              const recorded = inspectInstalledRelease(copy, version);
              if (!same(source, recorded)) throw new Error('invalid_backup');
            },
          );
          syncPath(backup);
          atomicRecord(
            directory,
            'verified.json',
            JSON.stringify({
              version: 1,
              target: version,
              source,
              committed,
              checksum: await checksum(backup),
            }) + '\n',
          );
        } catch {
          throw new StorageReleaseError('backup_failed');
        }
      }
    } finally {
      database.close();
    }
  }
  check();
  beforeWrite();
  authorizeInstalledRelease(filename, version, browseCertificate);
  if (stale) {
    renameSync(
      join(account, blocker),
      join(maintenance, 'legacy-refusal-' + randomUUID()),
    );
    syncPath(account);
    syncPath(maintenance);
  }
}

function boundary(db: ReadDatabase) {
  const ledger = browseLedgerBoundary(db);
  return {
    ...ledger,
    operation: ledger.operation as string | null,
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
            .all<{
              integrity_check: string;
            }>(sql`SELECT * FROM pragma_integrity_check`)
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
const preparationName = 'browse-routing-preparation';
const stagePrefix = '.browse-routing-stage-';
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const recordScratch = new RegExp(
  '^(?:\\.browse-|verified-copy-|failed-store-)' + uuid + '$',
);
const copyScratch = /^restore-check-[a-zA-Z0-9]{6}$/;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const preparationRecord = z.strictObject({
  version: z.literal(1),
  basis: z.strictObject({
    through: z.int().nonnegative(),
    operation: z.string().nullable(),
    schema: digest,
    served: z
      .array(
        z.strictObject({ viewer: z.string(), position: z.int().nonnegative() }),
      )
      .max(2),
    authority: z.strictObject({
      databaseId: z.string(),
      head: z.int().nonnegative(),
      revision: z.string().regex(/^\d+$/),
    }),
  }),
  sha256: digest,
  finished: z.boolean(),
});
type Preparation = z.infer<typeof preparationRecord>;

function inspectArtifacts(directory: string, staging = false) {
  privatePath(directory, true);
  let backupBytes = 0;
  let failedStoreBytes = 0;
  for (const name of readdirSync(directory)) {
    // Finder leaves this in any folder someone opens.
    if (name === '.DS_Store') continue;
    const file = join(directory, name);
    if (copyScratch.test(name)) {
      privatePath(file, true);
      for (const artifact of readdirSync(file)) {
        if (!/^restore\.sqlite(?:-(?:wal|shm|journal))?$/.test(artifact))
          throw new Error('unknown_preparation_artifact');
        privatePath(join(file, artifact));
      }
    } else {
      const backupSidecar =
        staging && /^backup\.sqlite-(?:wal|shm|journal)$/.test(name);
      if (
        name !== 'verified.json' &&
        name !== 'backup.sqlite' &&
        !backupSidecar &&
        !(recordScratch.test(name) && (!staging || name.startsWith('.browse-')))
      )
        throw new Error('unknown_preparation_artifact');
      privatePath(file);
      if (name === 'backup.sqlite') backupBytes = lstatSync(file).size;
      if (name.startsWith('failed-store-'))
        failedStoreBytes += lstatSync(file).size;
    }
  }
  return { backupBytes, failedStoreBytes };
}

async function readPreparation(directory: string) {
  const record = join(directory, 'verified.json');
  const backup = join(directory, 'backup.sqlite');
  privatePath(record);
  privatePath(backup);
  if (lstatSync(record).size > 65536) throw new Error('invalid_backup');
  const verified = preparationRecord.safeParse(
    JSON.parse(readFileSync(record, 'utf8')),
  );
  if (!verified.success || (await checksum(backup)) !== verified.data.sha256)
    throw new Error('invalid_backup');
  // Do not open the resident SQLite file: even a read-only WAL connection
  // can attach sidecars. The staged backup and restore each open a copy.
  return verified.data;
}

function finishPreparation(directory: string, verified: Preparation) {
  if (!verified.finished)
    atomicRecord(
      directory,
      'verified.json',
      JSON.stringify({ ...verified, finished: true }),
    );
}

function pruneAside(previous: string, data: string) {
  try {
    rmSync(previous, { recursive: true });
    syncPath(data);
  } catch {
    throw new Error('backup_cleanup_failed');
  }
}

function discardStages(data: string) {
  const stages: string[] = [];
  for (const name of readdirSync(data)) {
    if (!name.startsWith(stagePrefix)) continue;
    if (!/^[a-zA-Z0-9]{6}$/.test(name.slice(stagePrefix.length)))
      throw new Error('unknown_preparation_artifact');
    const stage = join(data, name);
    inspectArtifacts(stage, true);
    stages.push(stage);
  }
  for (const stage of stages) {
    rmSync(stage, { recursive: true });
    syncPath(data);
  }
}

export async function prepareBrowseRouting(
  options: {
    accountHome?: string;
    signal?: AbortSignal;
    report?(progress: object): void;
    legacyInstalled?: boolean;
    fixture?: { targetSchema?: number; availableBytes?: number };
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
  const numbered = manifest.version !== '0.0.0';
  const release = acquireLocks(
    account,
    data,
    numbered ? privateMaintenanceDirectory(home) : undefined,
  );
  let database: ApplicationDatabase | undefined;
  try {
    check();
    privatePath(account, true);
    privatePath(data, true);
    const filename = join(data, 'accomplice.sqlite');
    if (numbered) {
      if (!exists(filename)) return;
      inspectInstalledRelease(filename, manifest.version);
      database = openReadOnly(filename, true);
      if (!database.readCommitted(browseRoutingCertified))
        throw new Error('incompatible_preparation');
      report({ phase: 'deferred-to-startup' });
      return;
    }
    if (exists(filename)) rejectInstalledFloor(filename);
    const disk = (bytes: number) => {
      const { bsize, bavail } = statfsSync(data);
      if (
        (options.fixture?.availableBytes ?? bsize * bavail) <
        bytes + reserveBytes
      )
        throw new Error('insufficient_space');
    };
    database = openReadOnly(filename);
    const schema = database.assertCompatibleSchema(...priorBrowseSchemas);
    const target =
      options.fixture?.targetSchema ??
      (options.legacyInstalled ? priorReleaseSchema : undefined);
    if (target !== undefined && schema.index > target)
      throw new Error('Incompatible installation schema');
    const current =
      target === undefined ? schema.current : schema.index === target;
    const snapshot = database.readCommitted(boundary);
    const directory = join(data, preparationName);
    const previous = directory + '.previous';
    const oldOccupancy = exists(previous)
      ? inspectArtifacts(previous)
      : undefined;
    const occupancy = exists(directory)
      ? inspectArtifacts(directory)
      : undefined;
    let verified = occupancy ? await readPreparation(directory) : undefined;

    if (
      verified &&
      !verified.finished &&
      !same(authority(verified.basis), authority(snapshot))
    )
      throw new Error('incompatible_preparation');
    check();
    discardStages(data);
    if (oldOccupancy) {
      if (!verified) {
        if (!(await readPreparation(previous)).finished)
          throw new Error('incompatible_preparation');
      } else {
        if (
          verified.finished ||
          (exists(join(previous, 'backup.sqlite')) &&
            exists(join(previous, 'verified.json')) &&
            !(await readPreparation(previous)).finished)
        )
          throw new Error('incompatible_preparation');
        check();
        // A prior attempt published the new pair before pruning. The aside
        // can be partly removed, but the current pair must be valid and durable.
        syncPath(data);
        pruneAside(previous, data);
      }
    }
    check();
    if (current && database.readCommitted(browseRoutingCertified)) {
      if (verified && !verified.finished) {
        report({ phase: 'certified-before-finish' });
        check();
        finishPreparation(directory, verified);
      }
      clearBlocker(account);
      report({ phase: 'certified', operations: snapshot.through });
      return;
    }
    persistPreparationBlocker(account);
    if (!verified || verified.finished) {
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
        retainedBackupBytes:
          occupancy?.backupBytes ?? oldOccupancy?.backupBytes ?? 0,
        retainedFailedStoreBytes:
          occupancy?.failedStoreBytes ?? oldOccupancy?.failedStoreBytes ?? 0,
        reserveBytes,
      });
      disk(estimate);
      if (verified) {
        report({ phase: 'before-rotation' });
        check();
        if (exists(previous)) throw new Error('incompatible_preparation');
        renameSync(directory, previous);
        syncPath(data);
        report({ phase: 'rotated' });
        check();
      }
      const stage = mkdtempSync(join(data, stagePrefix));
      const backup = join(stage, 'backup.sqlite');
      try {
        report({ phase: 'backup' });
        check();
        writeFileSync(backup, '', { mode: 0o600, flag: 'wx' });
        await database.backup(backup, () => {
          check();
          disk(pageBytes);
          return 32;
        });
        chmodSync(backup, 0o600);
        await checkBackup(backup, stage, snapshot, check);
        verified = preparationRecord.parse({
          version: 1,
          basis: snapshot,
          sha256: await checksum(backup),
          finished: false,
        });
        syncPath(backup);
        atomicRecord(stage, 'verified.json', JSON.stringify(verified));
        check();
        if (exists(directory)) throw new Error('incompatible_preparation');
        renameSync(stage, directory);
        syncPath(data);
        report({ phase: 'published' });
        check();
        if (exists(previous)) pruneAside(previous, data);
      } finally {
        rmSync(stage, { recursive: true, force: true });
      }
    }
    database.close();
    check();
    database = new ApplicationDatabase(filename, Date.now, {
      fileMustExist: true,
    });
    database.migrate(undefined, target);
    const updated = database.assertCompatibleSchema(...priorBrowseSchemas);
    if (target === undefined ? !updated.current : updated.index !== target)
      throw new Error('Incompatible installation schema');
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
        if (options.fixture) report({ phase: 'routing-batch' });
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
    report({ phase: 'certified-before-finish' });
    check();
    finishPreparation(directory, verified);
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
  if (manifest.version !== '0.0.0') throw new Error('incompatible_preparation');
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
    rejectInstalledFloor(filename);
    const directory = join(data, preparationName);
    if (!exists(directory)) throw new Error('current_backup_missing');
    inspectArtifacts(directory);
    const backup = join(directory, 'backup.sqlite');
    const verified = await readPreparation(directory);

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
        // This includes lifecycle gates and account evidence written since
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
      options.report?.({ phase: 'restore-before-swap' });
      check();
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
