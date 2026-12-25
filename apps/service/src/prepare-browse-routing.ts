import {
  prepareBrowseRouting,
  restoreBrowseRoutingBackup,
} from './browse-preparation.js';

const restore = process.argv.length === 3 && process.argv[2] === 'restore';
if (process.argv.length === 2 || restore) {
  process.umask(0o077);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const started = performance.now();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const run = restore ? restoreBrowseRoutingBackup : prepareBrowseRouting;
    await run({
      signal: controller.signal,
      report: (progress) =>
        process.stdout.write(JSON.stringify(progress) + '\n'),
    });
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
