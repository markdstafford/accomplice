import Sqlite from 'better-sqlite3';
import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inspectInstalledRelease } from '@accomplice/store';
import { readBackgroundIntent } from './background-intent.js';
import { saveNumberedRecovery } from './browse-preparation.js';
import { acquireLocks } from './lock.js';
import {
  canonicalDirectory,
  privateDirectory,
  privateMaintenanceDirectory,
} from './settings.js';

type Command =
  | [kind: 'numbered-floor', version: string]
  | [
      kind: 'numbered-backup' | 'numbered-ai-off',
      path: string,
      version: string,
    ];

/** The bundled CLI supplies the OS account home, not the caller's environment. */
export async function runNumberedOffline(
  home: string,
  [kind, pathOrVersion, version]: Command,
  signal: AbortSignal,
) {
  const data = privateDirectory(canonicalDirectory(home));
  const maintenance = privateMaintenanceDirectory(home);
  const release = acquireLocks(data, data, maintenance);
  try {
    const check = () => {
      if (signal.aborted) throw new Error('interrupted');
      if (readBackgroundIntent(data) !== 'maintenance-hold')
        throw new Error('maintenance_hold_required');
    };
    check();
    const live = join(data, 'accomplice.sqlite');
    if (kind === 'numbered-floor') {
      if (!inspectInstalledRelease(live, pathOrVersion).minimum)
        throw new Error('invalid_backup');
      return;
    }

    const path = pathOrVersion;
    if (resolve(path) !== path) throw new Error('invalid_backup');
    if (kind === 'numbered-backup') {
      if (
        !path.startsWith(join(maintenance, 'transactions') + '/') ||
        !path.endsWith('/data/accomplice.sqlite')
      )
        throw new Error('invalid_backup');
      await saveNumberedRecovery(live, path, version, check);
    } else {
      turnOffStagedAi(data, path, version);
    }
  } finally {
    release();
  }
}

function turnOffStagedAi(data: string, path: string, target: string) {
  const folder = dirname(path);
  if (
    dirname(folder) !== dirname(data) ||
    !/^Accomplice-displaced-[a-f0-9-]{36}$/.test(
      folder.slice(dirname(data).length + 1),
    ) ||
    path !== join(folder, 'accomplice.sqlite')
  )
    throw new Error('invalid_backup');
  const info = lstatSync(folder);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    !lstatSync(path).isFile() ||
    !inspectInstalledRelease(path, target).minimum
  )
    throw new Error('invalid_backup');
  const staged = new Sqlite(path, { fileMustExist: true, timeout: 0 });
  try {
    staged.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON');
    const update = staged.transaction(() => {
      if (
        staged
          .prepare('UPDATE ai_language_settings SET enabled = 0 WHERE id = 1')
          .run().changes !== 1
      )
        throw new Error('invalid_backup');
    });
    update.immediate();
    const checkpoint = staged.pragma('wal_checkpoint(TRUNCATE)') as {
      busy: number;
    }[];
    if (checkpoint.length !== 1 || checkpoint[0]?.busy !== 0)
      throw new Error('invalid_backup');
  } finally {
    staged.close();
  }
}
