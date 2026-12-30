import {
  chmodSync,
  cpSync,
  existsSync,
  readdirSync,
  unlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import {
  browseCoverage,
  certifyBrowseRouting,
  browseRoutingCertified,
} from '@accomplice/conversations';
import {
  ApplicationDatabase,
  inspectInstalledRelease,
  readViewReadFence,
} from '@accomplice/store';
import { chooseModel } from './ai-setup.test-support.js';
import {
  installedBrowseAllowed,
  persistPreparationBlocker,
  prepareBrowseRouting,
  prepareNumberedStorage,
  restoreBrowseRoutingBackup,
  saveNumberedRecovery,
} from './browse-preparation.js';
import { acquireLocks } from './lock.js';
import { runNumberedOffline } from './prepare-numbered-offline.js';
import { canonicalDirectory, privateMaintenanceDirectory } from './settings.js';
import { boot } from './boot.js';

const migrationsFolder = fileURLToPath(
  new URL('../../../packages/store/migrations', import.meta.url),
);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function legacyStore(migration = 34, withHistory = true) {
  // On macOS tmpdir can be a symlink.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'browse-preparation-')));
  roots.push(home);
  const account = canonicalDirectory(home);
  mkdirSync(account, { recursive: true, mode: 0o700 });
  const path = join(account, 'accomplice.sqlite');
  const migrations = join(home, 'legacy-migrations');
  cpSync(migrationsFolder, migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  journal.entries = journal.entries.slice(0, migration + 1);
  writeFileSync(journalPath, JSON.stringify(journal));
  const db = new ApplicationDatabase(path);
  db.migrate(migrations);
  chmodSync(path, 0o600);
  if (withHistory)
    db.transaction((tx) => {
      tx.db.run(
        sql`INSERT INTO lifecycle_rows (address, topology) VALUES ('row', 1)`,
      );
      tx.db.run(sql`
    INSERT INTO conversation_history (id, time, log_position, kind, reason, affected, support, delta)
    VALUES ('access', 0, 1, 'visibility', 'place-access', '[]', '[]',
      ${JSON.stringify({
        access: Array.from({ length: 35 }, (_, i) => ({
          key: JSON.stringify(['synthetic', 'place-' + i]),
          viewer: 'reader',
          visible: true,
        })),
      })})
  `);
    });
  const authority = db.readCommitted(readViewReadFence);
  db.close();
  const hold = () =>
    writeFileSync(
      join(account, 'background-service.json'),
      '{"version":1,"intent":"maintenance-hold"}',
      { mode: 0o600 },
    );
  return { home, account, path, hold, authority };
}

// Model only the two exit/load rules of the shipped policy. An explicit
// load is independent of the decision made on the child exit.
function installedSupervisor() {
  const policy = readFileSync(
    new URL(
      '../../mac/src-tauri/LaunchAgents/com.accomplice.service.installed.plist',
      import.meta.url,
    ),
    'utf8',
  );
  const load = policy.match(/<key>RunAtLoad<\/key>\s*<(true|false)\s*\/>/)?.[1];
  const keepAlive = policy.match(
    /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<(true|false)\s*\/>\s*<\/dict>/,
  )?.[1];
  expect({ load, keepAlive }).toEqual({ load: 'true', keepAlive: 'false' });
  return {
    restart(exit: number) {
      return (exit === 0) === (keepAlive === 'true');
    },
    load(spawn: () => Promise<number>) {
      return load === 'true' ? spawn() : undefined;
    },
  };
}

test.each(['legacy', 'stale-certified'])(
  'installed %s boot refuses successfully without a supervisor restart, including on an explicit reload',
  async (kind) => {
    const { home, account, path, hold } = legacyStore();
    if (kind === 'stale-certified') {
      hold();
      await prepareBrowseRouting({ accountHome: home });
      const db = new ApplicationDatabase(path);
      try {
        db.transaction((tx) =>
          tx.db.run(sql`
          INSERT INTO conversation_projection_generation (viewer, position, permission)
          VALUES ('reader', 1, '')
        `),
        );
      } finally {
        db.close();
      }
    }
    writeFileSync(
      join(account, 'background-service.json'),
      '{"version":1,"intent":"enabled"}',
      { mode: 0o600 },
    );
    const db = new ApplicationDatabase(path);
    const authority = db.readCommitted(readViewReadFence);
    db.close();
    const supervisor = installedSupervisor();
    expect(supervisor.restart(1)).toBe(true);
    let invocations = 0;
    let credentialCalls = 0;
    const credential = () => {
      credentialCalls++;
      throw new Error('must not access credentials');
    };
    const blocker = join(account, 'browse-preparation.json');
    for (let load = 0; load < 2; load++) {
      // Opening the check handle on an untrusted store fails. A latched
      // refusal on an independent load must not even try that handle.
      if (load === 1) chmodSync(path, 0o644);
      let result: number | undefined;
      try {
        result = await supervisor.load(() => {
          invocations++;
          return boot('standard', {
            accountHome: home,
            installed: true,
            secrets: {
              get: credential,
              set: credential,
              delete: credential,
              has: credential,
            },
          });
        });
      } finally {
        if (load === 1) chmodSync(path, 0o600);
      }
      expect(result).toBe(0);
      expect(supervisor.restart(result!)).toBe(false);
      const release = acquireLocks(account, account);
      release();
      expect(readFileSync(blocker, 'utf8')).toBe(
        '{"version":1,"code":"preparation_required"}\n',
      );
      expect(statSync(blocker).mode & 0o077).toBe(0);
      expect(statSync(blocker).uid).toBe(process.geteuid?.());
    }
    expect(invocations).toBe(2);
    expect(credentialCalls).toBe(0);
    const log = readFileSync(
      join(home, 'Library/Logs/Accomplice/service.log'),
      'utf8',
    );
    expect(log.match(/preparation_required/g)).toHaveLength(2);
    expect(log).not.toContain('service starting');
    const after = new ApplicationDatabase(path);
    try {
      expect(after.readCommitted(readViewReadFence)).toEqual(authority);
      if (kind === 'legacy')
        expect(() => after.assertCurrentSchema()).toThrow(
          'Incompatible installation schema',
        );
      else expect(after.readCommitted(browseRoutingCertified)).toBe(false);
    } finally {
      after.close();
    }
  },
);

test('maintenance refuses without a hold or lock and certifies without starting the service', async () => {
  const { home, account, path, hold, authority } = legacyStore();
  expect(installedBrowseAllowed(account, path)).toBe(false);
  persistPreparationBlocker(account);
  await expect(prepareBrowseRouting({ accountHome: home })).rejects.toThrow(
    'maintenance_hold_required',
  );
  hold();
  const release = acquireLocks(account, account);
  try {
    await expect(prepareBrowseRouting({ accountHome: home })).rejects.toThrow();
  } finally {
    release();
  }
  await prepareBrowseRouting({ accountHome: home });
  expect(installedBrowseAllowed(account, path)).toBe(true);
  expect(
    readFileSync(join(account, 'background-service.json'), 'utf8'),
  ).toContain('maintenance-hold');
  const db = new ApplicationDatabase(path);
  try {
    expect(db.readCommitted(readViewReadFence)).toEqual(authority);
    expect(db.readCommitted(browseRoutingCertified)).toBe(true);
    expect(
      db.readCommitted((scope) =>
        scope.get(sql`
      SELECT count(*) as total FROM browse_routing_entries
    `),
      ),
    ).toEqual({ total: 35 });
    // Same ledger head, changed publication: the prepared boundary is stale.
    db.transaction((tx) =>
      tx.db.run(sql`
      INSERT INTO conversation_projection_generation (viewer, position, permission)
      VALUES ('reader', 1, '')
    `),
    );
  } finally {
    db.close();
  }
  expect(installedBrowseAllowed(account, path)).toBe(false);
});

test.each([35, 36, 43, 44, 45, 46, 50, 51])(
  'preparation and restore accept a store at migration %s',
  async (migration) => {
    const { home, account, path, hold } = legacyStore(migration);
    hold();
    expect(installedBrowseAllowed(account, path)).toBe(false);
    await prepareBrowseRouting({ accountHome: home });
    expect(installedBrowseAllowed(account, path)).toBe(true);
    await restoreBrowseRoutingBackup({ accountHome: home });
    expect(installedBrowseAllowed(account, path)).toBe(false);
  },
);

test('maintenance refuses an unrecognized migration hash before backing up', async () => {
  const { home, account, path, hold } = legacyStore(35);
  hold();
  const db = new ApplicationDatabase(path);
  try {
    db.transaction(({ db: tx }) =>
      tx.run(sql`
        UPDATE __drizzle_migrations SET hash = 'unknown'
        WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)
      `),
    );
  } finally {
    db.close();
  }
  await expect(prepareBrowseRouting({ accountHome: home })).rejects.toThrow(
    'Incompatible installation schema',
  );
  expect(() => statSync(join(account, 'browse-routing-preparation'))).toThrow(
    /ENOENT/,
  );
});

test('interruption preserves a verified backup and preparation resumes under the held locks', async () => {
  const { home, account, path, hold } = legacyStore();
  hold();
  const abort = new AbortController();
  await expect(
    prepareBrowseRouting({
      accountHome: home,
      signal: abort.signal,
      report(progress) {
        if ('phase' in progress && progress.phase === 'routing') abort.abort();
      },
    }),
  ).rejects.toThrow('interrupted');
  expect(installedBrowseAllowed(account, path)).toBe(false);
  const before = new ApplicationDatabase(path);
  try {
    expect(before.readCommitted(browseCoverage)?.through).toBe(0);
  } finally {
    before.close();
  }
  const record = join(account, 'browse-routing-preparation/verified.json');
  const original = readFileSync(record, 'utf8');
  await prepareBrowseRouting({ accountHome: home });
  expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({
    ...JSON.parse(original),
    finished: true,
  });
  expect(installedBrowseAllowed(account, path)).toBe(true);
});

test('restore preserves the failed store, keeps the hold and refuses diverged authority', async () => {
  const { home, account, path, hold } = legacyStore();
  hold();
  await prepareBrowseRouting({ accountHome: home });
  await restoreBrowseRoutingBackup({ accountHome: home });
  expect(installedBrowseAllowed(account, path)).toBe(false);
  await prepareBrowseRouting({ accountHome: home });
  expect(installedBrowseAllowed(account, path)).toBe(true);
  const db = new ApplicationDatabase(path);
  try {
    db.transaction((tx) =>
      tx.db.run(sql`
      UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1
    `),
    );
  } finally {
    db.close();
  }
  await expect(
    restoreBrowseRoutingBackup({ accountHome: home }),
  ).rejects.toThrow('authority_changed');
});

test('restore refuses to discard an evidence gate written after migration', async () => {
  const { home, path, hold, authority } = legacyStore();
  hold();
  await prepareBrowseRouting({ accountHome: home });
  const db = new ApplicationDatabase(path);
  try {
    expect(
      db.readCommitted((scope) =>
        scope.get(
          sql`SELECT evidence_gate FROM lifecycle_rows WHERE address = 'row'`,
        ),
      ),
    ).toEqual({ evidence_gate: null });
    db.transaction(({ db: tx }) =>
      tx.run(sql`
        UPDATE lifecycle_rows SET evidence_gate = '{"phase":"released"}'
        WHERE address = 'row'
      `),
    );
    expect(db.readCommitted(readViewReadFence)).toEqual(authority);
  } finally {
    db.close();
  }
  await expect(
    restoreBrowseRoutingBackup({ accountHome: home }),
  ).rejects.toThrow('authority_changed');
});

test('restore refuses to discard AI setup written after migration', async () => {
  const { home, path, hold, authority } = legacyStore(36);
  hold();
  await prepareBrowseRouting({ accountHome: home });
  const db = new ApplicationDatabase(path);
  try {
    chooseModel(db);
    expect(db.readCommitted(readViewReadFence)).toEqual(authority);
  } finally {
    db.close();
  }
  await expect(
    restoreBrowseRoutingBackup({ accountHome: home }),
  ).rejects.toThrow('authority_changed');
});

/** One real sqlite-vec table, as the embeddings worker creates it. */
function writeVector(path: string, statement: string) {
  const db = new ApplicationDatabase(path);
  try {
    db.loadVectorExtension();
    db.transaction((tx) => {
      tx.db
        .run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS embed_vec_6100 USING vec0(
        entry_id INTEGER PRIMARY KEY, embedding FLOAT[3] distance_metric=cosine)`);
      tx.db.run(sql.raw(statement));
    });
  } finally {
    db.close();
  }
}
const insertVector = (id: number) =>
  `INSERT INTO embed_vec_6100 (entry_id, embedding) VALUES (${id}, '[1,2,3]')`;

test.each([34, 46])(
  'restore keeps the search vectors of a store at migration %s',
  async (migration) => {
    const { home, account, path, hold } = legacyStore(migration);
    writeVector(path, insertVector(1));
    hold();
    await prepareBrowseRouting({ accountHome: home });
    expect(installedBrowseAllowed(account, path)).toBe(true);
    await restoreBrowseRoutingBackup({ accountHome: home });
    expect(installedBrowseAllowed(account, path)).toBe(false);
    const db = new ApplicationDatabase(path);
    try {
      db.loadVectorExtension();
      expect(
        db.readCommitted((scope) =>
          scope.all(
            sql`SELECT entry_id, vec_to_json(embedding) AS embedding FROM embed_vec_6100`,
          ),
        ),
      ).toEqual([{ entry_id: 1, embedding: '[1.000000,2.000000,3.000000]' }]);
    } finally {
      db.close();
    }
  },
);

test.each([
  [
    'changed',
    "UPDATE embed_vec_6100 SET embedding = '[1,2,4]' WHERE entry_id = 1",
  ],
  ['added', insertVector(2)],
  ['deleted', 'DELETE FROM embed_vec_6100 WHERE entry_id = 1'],
  ['dropped with its table', 'DROP TABLE embed_vec_6100'],
])(
  'restore refuses to discard a search vector %s after preparation',
  async (_change, statement) => {
    const { home, path, hold, authority } = legacyStore();
    writeVector(path, insertVector(1));
    hold();
    await prepareBrowseRouting({ accountHome: home });
    writeVector(path, statement);
    const db = new ApplicationDatabase(path);
    try {
      expect(db.readCommitted(readViewReadFence)).toEqual(authority);
    } finally {
      db.close();
    }
    await expect(
      restoreBrowseRoutingBackup({ accountHome: home }),
    ).rejects.toThrow('authority_changed');
  },
);

test('publication position and same-position permission have separate read fences', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    db.transaction(({ db }) =>
      db.run(sql`
        INSERT INTO conversation_projection_generation (viewer, position, permission)
        VALUES ('reader', 1, 'original')
      `),
    );
    const before = db.readCommitted(readViewReadFence);
    db.transaction(({ db }) =>
      db.run(sql`UPDATE conversation_projection_generation SET position = 2`),
    );
    expect(db.readCommitted(readViewReadFence)).toEqual(before);
    db.transaction(({ db }) =>
      db.run(
        sql`UPDATE conversation_projection_generation SET permission = 'changed'`,
      ),
    );
    expect(db.readCommitted(readViewReadFence)).toEqual({
      ...before,
      revision: (BigInt(before.revision) + 1n).toString(),
    });
  } finally {
    db.close();
  }
});

const oldTarget = { targetSchema: 46 };
const bundledJournal = JSON.parse(
  readFileSync(join(migrationsFolder, 'meta/_journal.json'), 'utf8'),
) as { entries: { idx: number }[] };
const currentTarget = bundledJournal.entries.at(-1)!.idx;
const preparationFolder = 'browse-routing-preparation';

async function firstUpdate() {
  const fixture = legacyStore(45);
  const { home, account, path, hold } = fixture;
  hold();
  await prepareBrowseRouting({ accountHome: home, fixture: oldTarget });
  // Committed protected rows written in normal use of A, before stopping for B.
  const db = new ApplicationDatabase(path);
  try {
    db.transaction(({ db }) => {
      db.run(sql`UPDATE lifecycle_rows SET topology = 9 WHERE address = 'row'`);
      db.run(
        sql`UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1`,
      );
    });
  } finally {
    db.close();
  }
  const current = join(account, preparationFolder);
  return {
    ...fixture,
    current,
    previous: current + '.previous',
    record: join(current, 'verified.json'),
  };
}

function protectedState(path: string) {
  const db = new ApplicationDatabase(path, Date.now, { readonly: true });
  try {
    const { index } = db.assertCompatibleSchema(45, 46);
    return {
      index,
      row: db.readCommitted((db) =>
        db.get(sql`SELECT * FROM lifecycle_rows WHERE address = 'row'`),
      ),
      fence: db.readCommitted(readViewReadFence),
      certified: db.readCommitted(browseRoutingCertified),
    };
  } finally {
    db.close();
  }
}

test('consecutive updates preserve the latest held basis and the earlier build can prepare again', async () => {
  const { home, account, path, current, previous, record } =
    await firstUpdate();
  const a = readFileSync(record, 'utf8');
  const preB = protectedState(path);
  await prepareBrowseRouting({ accountHome: home });
  const b = readFileSync(record, 'utf8');
  expect(JSON.parse(b)).toMatchObject({ finished: true });
  expect(b).not.toBe(a);
  expect(existsSync(previous)).toBe(false);
  expect(protectedState(path).index).toBe(currentTarget);
  const abort = new AbortController();
  await expect(
    restoreBrowseRoutingBackup({
      accountHome: home,
      signal: abort.signal,
      report(progress) {
        if ('phase' in progress && progress.phase === 'restore-before-swap')
          abort.abort();
      },
    }),
  ).rejects.toThrow('interrupted');
  expect(protectedState(path).index).toBe(currentTarget);
  expect(readFileSync(record, 'utf8')).toBe(b);

  await restoreBrowseRoutingBackup({ accountHome: home });
  expect(protectedState(path)).toEqual(preB);
  expect(
    readdirSync(current).some((name) => name.startsWith('failed-store-')),
  ).toBe(true);
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(true);
  await prepareBrowseRouting({ accountHome: home, fixture: oldTarget });
  expect(protectedState(path)).toEqual(preB);
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(false);
  expect(readFileSync(record, 'utf8')).toBe(b);
  await prepareBrowseRouting({ accountHome: home });
  expect(protectedState(path).index).toBe(currentTarget);
  expect(
    readdirSync(current).some((name) => name.startsWith('failed-store-')),
  ).toBe(false);
});

test.each([
  'before-rotation',
  'rotated',
  'published',
  'routing',
  'certified-before-finish',
])('B safely retries after a fault at %s', async (phase) => {
  const { home, account, path, record, previous } = await firstUpdate();
  const first = readFileSync(record, 'utf8');
  const before = protectedState(path);
  const abort = new AbortController();
  await expect(
    prepareBrowseRouting({
      accountHome: home,
      signal: abort.signal,
      report(progress) {
        if ('phase' in progress && progress.phase === phase) abort.abort();
      },
    }),
  ).rejects.toThrow('interrupted');
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(true);
  if (
    phase === 'before-rotation' ||
    phase === 'rotated' ||
    phase === 'published'
  )
    expect(protectedState(path)).toEqual(before);
  if (phase === 'rotated') {
    expect(existsSync(record)).toBe(false);
    expect(readFileSync(join(previous, 'verified.json'), 'utf8')).toBe(first);
    await expect(
      restoreBrowseRoutingBackup({ accountHome: home }),
    ).rejects.toThrow('current_backup_missing');
    await prepareBrowseRouting({ accountHome: home, fixture: oldTarget });
    expect(existsSync(join(account, 'browse-preparation.json'))).toBe(false);
    expect(protectedState(path)).toEqual(before);
  }
  const partial =
    existsSync(record) && JSON.parse(readFileSync(record, 'utf8'));
  await prepareBrowseRouting({ accountHome: home });
  const finished = JSON.parse(readFileSync(record, 'utf8'));
  expect(protectedState(path)).toEqual({ ...before, index: currentTarget });
  expect(finished.finished).toBe(true);
  if (partial && !partial.finished)
    expect(finished).toEqual({ ...partial, finished: true });
  expect(existsSync(previous)).toBe(false);
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(false);
});

test.each([true, false])(
  'interrupted B restores and can retry (A prepared first: %s)',
  async (useA) => {
    const { home, path, record } = await firstUpdate();
    const before = protectedState(path);
    const abort = new AbortController();
    await expect(
      prepareBrowseRouting({
        accountHome: home,
        signal: abort.signal,
        report(progress) {
          if (
            'phase' in progress &&
            progress.phase === 'certified-before-finish'
          )
            abort.abort();
        },
      }),
    ).rejects.toThrow('interrupted');
    const interrupted = JSON.parse(readFileSync(record, 'utf8'));
    expect(interrupted.finished).toBe(false);
    await restoreBrowseRoutingBackup({ accountHome: home });
    expect(protectedState(path)).toEqual(before);
    if (useA) {
      await prepareBrowseRouting({ accountHome: home, fixture: oldTarget });
      expect(protectedState(path)).toEqual(before);
      expect(JSON.parse(readFileSync(record, 'utf8')).finished).toBe(true);
    }
    await prepareBrowseRouting({ accountHome: home });
    expect(protectedState(path)).toEqual({ ...before, index: currentTarget });
    expect(JSON.parse(readFileSync(record, 'utf8'))).toMatchObject({
      ...interrupted,
      finished: true,
    });
  },
);

test('low free space does not rotate the only verified pair', async () => {
  const { home, path, record, previous } = await firstUpdate();
  const a = readFileSync(record, 'utf8');
  const before = protectedState(path);
  await expect(
    prepareBrowseRouting({ accountHome: home, fixture: { availableBytes: 0 } }),
  ).rejects.toThrow('insufficient_space');
  expect(protectedState(path)).toEqual(before);
  expect(readFileSync(record, 'utf8')).toBe(a);
  expect(existsSync(previous)).toBe(false);
});

test('an interrupted live replay retains its cursor and verified backup', async () => {
  const { home, account, path, hold } = legacyStore();
  hold();
  const abort = new AbortController();
  await expect(
    prepareBrowseRouting({
      accountHome: home,
      fixture: {},
      signal: abort.signal,
      report(progress) {
        if ('phase' in progress && progress.phase === 'routing-batch')
          abort.abort();
      },
    }),
  ).rejects.toThrow('interrupted');
  const record = join(account, preparationFolder, 'verified.json');
  const before = JSON.parse(readFileSync(record, 'utf8'));
  expect(before.finished).toBe(false);
  const db = new ApplicationDatabase(path);
  try {
    expect(db.readCommitted(browseCoverage)?.pending).not.toBeNull();
  } finally {
    db.close();
  }
  await prepareBrowseRouting({ accountHome: home });
  expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({
    ...before,
    finished: true,
  });
  expect(installedBrowseAllowed(account, path)).toBe(true);
});

test('a damaged current pair does not prune the aside or mutate the database', async () => {
  const { home, current, previous, path, record } = await firstUpdate();
  const before = protectedState(path);
  const abort = new AbortController();
  await expect(
    prepareBrowseRouting({
      accountHome: home,
      signal: abort.signal,
      report(progress) {
        if ('phase' in progress && progress.phase === 'published')
          abort.abort();
      },
    }),
  ).rejects.toThrow('interrupted');
  expect(existsSync(previous)).toBe(true);
  const old = readFileSync(join(previous, 'verified.json'), 'utf8');
  unlinkSync(join(current, 'backup.sqlite'));
  await expect(prepareBrowseRouting({ accountHome: home })).rejects.toThrow();
  expect(existsSync(record)).toBe(true);
  expect(readFileSync(join(previous, 'verified.json'), 'utf8')).toBe(old);
  expect(protectedState(path)).toEqual(before);
});

function numberedStorageFixture(schema = 52) {
  const { home, account, path, hold } = legacyStore(schema, false);
  const database = new ApplicationDatabase(path);
  try {
    database.transaction(certifyBrowseRouting);
  } finally {
    database.close();
  }
  const maintenance = privateMaintenanceDirectory(home);
  const run = (version: string, check = () => {}, beforeWrite = () => {}) =>
    prepareNumberedStorage(
      account,
      account,
      maintenance,
      path,
      version,
      check,
      beforeWrite,
    );
  const id = 'abcdef01-1234-1234-1234-123456789abc';
  const tx = join(maintenance, 'transactions', id);
  const backup = join(tx, 'data/accomplice.sqlite');
  mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
  const offline = (args: Parameters<typeof runNumberedOffline>[1]) =>
    runNumberedOffline(home, args, new AbortController().signal);
  return { account, path, maintenance, run, id, tx, backup, hold, offline };
}

test('numbered startup retains the legacy floor when the checked snapshot fails', async () => {
  const { path, run } = numberedStorageFixture();
  await expect(
    run('1.0.0', () => {
      throw new Error('injected backup failure');
    }),
  ).rejects.toThrow('backup_failed');
  expect(inspectInstalledRelease(path, '1.0.0').minimum).toBeUndefined();
});

test.each([51, 52])(
  'numbered startup upgrades an unnumbered store at schema %i and keeps its Browse certificate',
  async (schema) => {
    const { path, run } = numberedStorageFixture(schema);
    await run('1.0.0');
    const database = new ApplicationDatabase(path);
    try {
      database.migrate();
      expect(database.assertCompatibleSchema().current).toBe(true);
      expect(database.readCommitted(browseRoutingCertified)).toBe(true);
    } finally {
      database.close();
    }
    expect(inspectInstalledRelease(path, '1.0.0').minimum).toBe('1.0.0');
  },
);

test('numbered startup archives only a plain stale legacy refusal after successful enrollment', async () => {
  const { account, maintenance, path, run } = numberedStorageFixture();
  persistPreparationBlocker(account);
  await run('1.0.0');
  expect(inspectInstalledRelease(path, '1.0.0').minimum).toBe('1.0.0');
  const enrolled = new ApplicationDatabase(path, Date.now, { readonly: true });
  try {
    expect(enrolled.readCommitted(browseRoutingCertified)).toBe(true);
  } finally {
    enrolled.close();
  }
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(false);
  expect(
    readdirSync(maintenance).some((entry) =>
      entry.startsWith('legacy-refusal-'),
    ),
  ).toBe(true);
});

test('numbered startup does not clear a refusal on interrupted enrollment', async () => {
  const { account, path, run } = numberedStorageFixture();
  persistPreparationBlocker(account);
  await expect(
    run('1.0.0', undefined, () => {
      throw new Error('injected enrollment fault');
    }),
  ).rejects.toThrow('injected enrollment fault');
  expect(inspectInstalledRelease(path, '1.0.0').minimum).toBeUndefined();
  expect(existsSync(join(account, 'browse-preparation.json'))).toBe(true);
  mkdirSync(join(account, 'browse-routing-preparation.partial'));
  await expect(run('1.0.0')).rejects.toThrow('migration_failed');
});

test.each([false, true])(
  'offline numbered backup includes committed WAL and startup checks whether it can reuse it (source changed: %s)',
  async (changed) => {
    const f = numberedStorageFixture();
    await f.run('1.0.0');
    f.hold();
    const startupCopies = () =>
      readdirSync(f.maintenance).filter((name) =>
        name.startsWith('startup-backup-'),
      );
    const before = startupCopies();
    const fixtureRows = (path: string) => {
      const store = new Sqlite(path, { readonly: true, fileMustExist: true });
      try {
        return store
          .prepare('SELECT note FROM wal_fixture ORDER BY rowid')
          .pluck()
          .all();
      } finally {
        store.close();
      }
    };
    // Keep an idle handle open after commit to prevent a last-close checkpoint.
    const wal = new Sqlite(f.path, { fileMustExist: true });
    try {
      wal.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE wal_fixture (note TEXT);
        PRAGMA wal_checkpoint(TRUNCATE);
        INSERT INTO wal_fixture VALUES ('committed in WAL');
      `);
      expect(statSync(f.path + '-wal').size).toBeGreaterThan(0);
      await f.offline(['numbered-backup', f.backup, '2.0.0']);
      expect(existsSync(f.backup + '-wal')).toBe(false);
      expect(existsSync(f.backup + '-shm')).toBe(false);
      expect(fixtureRows(f.backup)).toEqual(['committed in WAL']);
      expect(inspectInstalledRelease(f.backup, '1.0.0').minimum).toBe('1.0.0');
      writeFileSync(join(f.tx, 'verified.json'), '{}', { mode: 0o600 });
      writeFileSync(
        join(f.maintenance, 'pending.json'),
        JSON.stringify({
          command: 'update',
          phase: 'start',
          version: '2.0.0',
          id: f.id,
        }),
        { mode: 0o600 },
      );
      if (changed)
        wal.exec("INSERT INTO wal_fixture VALUES ('committed later')");
      await f.run('2.0.0');
      expect(inspectInstalledRelease(f.path, '2.0.0').minimum).toBe('2.0.0');
      const added = startupCopies().filter((entry) => !before.includes(entry));
      if (changed) {
        expect(added).toHaveLength(1);
        expect(
          fixtureRows(join(f.maintenance, added[0]!, 'backup.sqlite')),
        ).toEqual(['committed in WAL', 'committed later']);
      } else expect(added).toEqual([]);
      expect(fixtureRows(f.backup)).toEqual(['committed in WAL']);
    } finally {
      wal.close();
    }
  },
);

test('a failed numbered backup cannot publish startup evidence or change the floor', async () => {
  const f = numberedStorageFixture();
  await f.run('1.0.0');
  f.hold();
  const unlock = acquireLocks(f.account, f.account, f.maintenance);
  try {
    await expect(
      saveNumberedRecovery(f.path, f.backup, '2.0.0', () => {
        throw new Error('injected backup interruption');
      }),
    ).rejects.toThrow('injected backup interruption');
  } finally {
    unlock();
  }
  expect(existsSync(join(f.tx, 'startup-copy.json'))).toBe(false);
  expect(inspectInstalledRelease(f.path, '1.0.0').minimum).toBe('1.0.0');
});

test('offline floor check and AI-off require a hold and a compatible enrolled pair', async () => {
  const f = numberedStorageFixture();
  await expect(f.offline(['numbered-floor', '2.0.0'])).rejects.toThrow(
    'maintenance_hold_required',
  );
  f.hold();
  await expect(f.offline(['numbered-floor', '2.0.0'])).rejects.toThrow(
    'invalid_backup',
  );
  await f.run('1.0.0');
  const live = new ApplicationDatabase(f.path);
  try {
    chooseModel(live);
  } finally {
    live.close();
  }
  await expect(f.offline(['numbered-floor', '2.0.0'])).resolves.toBeUndefined();
  await expect(f.offline(['numbered-floor', '0.9.0'])).rejects.toThrow(
    'downgrade_blocked',
  );
  await f.offline(['numbered-backup', f.backup, '2.0.0']);
  const staged = join(
    dirname(f.account),
    'Accomplice-displaced-' + f.id,
    'accomplice.sqlite',
  );
  mkdirSync(dirname(staged), { mode: 0o700 });
  cpSync(f.backup, staged);
  const aiEnabled = (path: string) => {
    const db = new Sqlite(path, { readonly: true, fileMustExist: true });
    try {
      return db
        .prepare('SELECT enabled FROM ai_language_settings WHERE id = 1')
        .pluck()
        .get();
    } finally {
      db.close();
    }
  };
  await expect(f.offline(['numbered-ai-off', f.path, '2.0.0'])).rejects.toThrow(
    'invalid_backup',
  );
  await expect(f.offline(['numbered-ai-off', staged, '0.9.0'])).rejects.toThrow(
    'downgrade_blocked',
  );
  unlinkSync(join(f.account, 'background-service.json'));
  await expect(f.offline(['numbered-ai-off', staged, '2.0.0'])).rejects.toThrow(
    'maintenance_hold_required',
  );
  expect(aiEnabled(staged)).toBe(1);
  f.hold();
  await f.offline(['numbered-ai-off', staged, '2.0.0']);
  expect(existsSync(staged + '-wal')).toBe(false);
  expect(existsSync(staged + '-shm')).toBe(false);
  expect(aiEnabled(staged)).toBe(0);
  expect(inspectInstalledRelease(staged, '1.0.0').minimum).toBe('1.0.0');
  expect(aiEnabled(f.backup)).toBe(1);
  expect(aiEnabled(f.path)).toBe(1);
  expect(inspectInstalledRelease(f.path, '1.0.0').minimum).toBe('1.0.0');
});

test('a failed floor commit leaves the previous floor and checked copy intact', async () => {
  const f = numberedStorageFixture();
  await f.run('1.0.0');
  const live = new Sqlite(f.path);
  try {
    live.exec(`
      CREATE TABLE floor_parent (id INTEGER PRIMARY KEY);
      CREATE TABLE floor_child (
        parent INTEGER REFERENCES floor_parent(id) DEFERRABLE INITIALLY DEFERRED
      );
      CREATE TRIGGER interrupt_floor AFTER UPDATE ON storage_release
      BEGIN INSERT INTO floor_child VALUES (1); END
    `);
    // The update succeeds, but the deferred constraint fails at COMMIT.
    await expect(f.run('2.0.0')).rejects.toThrow(
      'FOREIGN KEY constraint failed',
    );
    expect(live.prepare('SELECT * FROM floor_child').all()).toEqual([]);
    expect(inspectInstalledRelease(f.path, '1.0.0').minimum).toBe('1.0.0');
    const checked = readdirSync(f.maintenance).flatMap((entry) => {
      const path = join(f.maintenance, entry);
      return entry.startsWith('startup-backup-') &&
        existsSync(join(path, 'verified.json'))
        ? [
            inspectInstalledRelease(join(path, 'backup.sqlite'), '1.0.0')
              .minimum,
          ]
        : [];
    });
    expect(checked).toContain('1.0.0');
  } finally {
    live.close();
  }
});
