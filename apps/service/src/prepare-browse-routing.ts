import {
  prepareBrowseRouting,
  restoreBrowseRoutingBackup,
} from './browse-preparation.js';
import { runNumberedOffline } from './prepare-numbered-offline.js';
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
    if (offline) {
      const home = userInfo().homedir;
      const [pathOrVersion, target] = process.argv.slice(3);
      const signal = controller.signal;
      if (numbered === 'numbered-floor')
        await runNumberedOffline(home, [numbered, pathOrVersion!], signal);
      else if (numbered === 'numbered-backup' || numbered === 'numbered-ai-off')
        await runNumberedOffline(
          home,
          [numbered, pathOrVersion!, target!],
          signal,
        );
    } else if (verifyOwnership) {
      const home = userInfo().homedir;
      const data = privateDirectory(canonicalDirectory(home));
      const maintenance = privateMaintenanceDirectory(home);
      acquireLocks(data, data, maintenance)();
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
