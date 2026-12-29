import {
  prepareBrowseRouting,
  restoreBrowseRoutingBackup,
  saveNumberedRecovery,
} from './browse-preparation.js';
import Sqlite from 'better-sqlite3';
import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inspectInstalledRelease } from '@accomplice/store';
import { readBackgroundIntent } from './background-intent.js';
import { userInfo } from 'node:os';
import { acquireLocks } from './lock.js';
import {
  canonicalDirectory,
  privateDirectory,
  privateMaintenanceDirectory,
} from './settings.js';

const restore = process.argv.length === 3 && process.argv[2] === 'restore';
const verifyOwnership =
  process.argv.length === 3 && process.argv[2] === 'verify-ownership';
const numbered = process.argv[2];
const offline =
  (['numbered-backup', 'numbered-ai-off'].includes(numbered ?? '') &&
    process.argv.length === 5) ||
  (numbered === 'numbered-floor' && process.argv.length === 4);
if (process.argv.length === 2 || restore || verifyOwnership || offline) {
  process.umask(0o077);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const started = performance.now();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const options = {
      signal: controller.signal,
      report: (progress: object) =>
        process.stdout.write(JSON.stringify(progress) + '\n'),
    };
    if (verifyOwnership || offline) {
      const home = userInfo().homedir;
      const data = privateDirectory(canonicalDirectory(home));
      const maintenance = privateMaintenanceDirectory(home);
      const release = acquireLocks(data, data, maintenance);
      try {
        if (offline) {
          const check = () => {
            if (controller.signal.aborted) throw new Error('interrupted');
            if (readBackgroundIntent(data) !== 'maintenance-hold')
              throw new Error('maintenance_hold_required');
          };
          check();
          const live = join(data, 'accomplice.sqlite');
          const target = process.argv[4] ?? process.argv[3]!;
          if (numbered === 'numbered-floor') {
            if (!inspectInstalledRelease(live, target).minimum)
              throw new Error('invalid_backup');
          } else {
            const path = process.argv[3]!;
            if (resolve(path) !== path) throw new Error('invalid_backup');
            if (numbered === 'numbered-backup') {
              if (
                !path.startsWith(join(maintenance, 'transactions') + '/') ||
                !path.endsWith('/data/accomplice.sqlite')
              )
                throw new Error('invalid_backup');
              await saveNumberedRecovery(live, path, target, check);
            } else {
              const folder = dirname(path);
              const info = lstatSync(folder);
              if (
                dirname(folder) !== dirname(data) ||
                !/^Accomplice-displaced-[a-f0-9-]{36}$/.test(
                  folder.slice(dirname(data).length + 1),
                ) ||
                !info.isDirectory() ||
                info.uid !== process.getuid?.() ||
                info.mode & 0o077 ||
                !lstatSync(path).isFile() ||
                path !== join(folder, 'accomplice.sqlite') ||
                !inspectInstalledRelease(path, target).minimum
              )
                throw new Error('invalid_backup');
              const staged = new Sqlite(path, {
                fileMustExist: true,
                timeout: 0,
              });
              try {
                staged.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON');
                const update = staged.transaction(() => {
                  if (
                    staged
                      .prepare(
                        'UPDATE ai_language_settings SET enabled = 0 WHERE id = 1',
                      )
                      .run().changes !== 1
                  )
                    throw new Error('invalid_backup');
                });
                update.immediate();
                const checkpoint = staged.pragma(
                  'wal_checkpoint(TRUNCATE)',
                ) as { busy: number }[];
                if (checkpoint.length !== 1 || checkpoint[0]?.busy !== 0)
                  throw new Error('invalid_backup');
              } finally {
                staged.close();
              }
            }
          }
        }
      } finally {
        release();
      }
    } else if (restore) await restoreBrowseRoutingBackup(options);
    else await prepareBrowseRouting({ ...options, legacyInstalled: true });
  } catch (error) {
    const cause =
      error instanceof Error &&
      /^(interrupted|maintenance_hold_required|incompatible_preparation|insufficient_space|invalid_backup|authority_changed|invalid_cursor|unknown_preparation_artifact|current_backup_missing|backup_cleanup_failed)$/.test(
        error.message,
      )
        ? error.message
        : 'preparation_unavailable';
    process.stderr.write(
      JSON.stringify({
        phase: 'failed',
        cause,
        elapsedMs: Math.round(performance.now() - started),
      }) + '\n',
    );
    process.exitCode = 1;
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
} else {
  process.exitCode = 1;
}
