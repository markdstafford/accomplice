import type { JobFixture } from './job-fixture.js';
import { closeSync, writeSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import {
  KeychainSecretStore,
  MemorySecretStore,
  type SecretStore,
} from '@accomplice/store';
import { loadAccessSecret } from './access.js';
import {
  buildApp,
  unavailableDuringBoot,
  type AppDependencies,
} from './app.js';
import { DatabaseWorker } from './database-client.js';
import { acquireLocks, LockContended } from './lock.js';
import type { Composition } from './namespaces.js';
import {
  canonicalDirectory,
  LOOPBACK,
  openPrivateLog,
  privateDirectory,
  readSettings,
  SettingsError,
} from './settings.js';
import manifest from '../package.json' with { type: 'json' };

interface BootDependencies {
  accountHome?: string;
  secrets?: SecretStore;
  jobFixture?: JobFixture;
}

type LogLevel = 'info' | 'fatal';

export async function boot(
  composition: Composition,
  injected: BootDependencies = {},
): Promise<number> {
  let app: ReturnType<typeof buildApp> | undefined;
  let worker: DatabaseWorker | undefined;
  let releaseLocks: (() => void) | undefined;
  let logFd: number | undefined;
  let stopping = false;
  let exitCode = 0;
  let signalStop: () => void;
  let stage = 'settings';
  const stopRequested = new Promise<void>((resolve) => {
    signalStop = resolve;
  });
  let logFailed = false;

  function writeLog(fd: number, line: string): void {
    try {
      writeSync(fd, line);
    } catch {
      // A failed log destination must not prevent worker and lock shutdown.
      if (logFailed) return;
      logFailed = true;
      try {
        writeSync(
          2,
          '{"level":"error","stage":"logging","msg":"service log unavailable"}\n',
        );
      } catch {
        // Neither destination is writable.
      }
    }
  }

  function log(level: LogLevel, stage: string, message: string): void {
    if (app) app.log[level]({ stage }, message);
    else {
      const line = JSON.stringify({ level, stage, msg: message }) + '\n';
      writeLog(logFd ?? 2, line);
    }
  }

  function stop(): void {
    stopping = true;
    signalStop();
  }

  function workerLost(): void {
    exitCode = 1;
    log('fatal', 'worker', 'database worker exited unexpectedly');
    stop();
  }

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const home = injected.accountHome ?? userInfo().homedir;
    const settings = readSettings(process.env, home);

    stage = 'directories';
    settings.dataDirectory = privateDirectory(settings.dataDirectory);
    const accountDirectory = privateDirectory(canonicalDirectory(home));

    stage = 'logging';
    logFd = openPrivateLog(join(settings.dataDirectory, 'service.log'));
    const fd = logFd;
    stage = 'lock';
    releaseLocks = acquireLocks(accountDirectory, settings.dataDirectory);

    stage = 'secrets';
    // Only keychain mode constructs and invokes the native adapter.
    const secrets =
      injected.secrets ??
      (settings.secretStore === 'keychain'
        ? new KeychainSecretStore()
        : new MemorySecretStore());
    const accessSecret = await loadAccessSecret(secrets);

    if (!stopping) {
      stage = 'bind';
      const deps: AppDependencies = {
        settings,
        secrets,
        accessSecret,
        version: manifest.version,
        database: unavailableDuringBoot,
        lifecycle: { status: 'starting' },
        now: Date.now,
        logger: {
          level: settings.logLevel,
          serializers: {
            req: () => ({}),
            res: () => ({}),
            err: () => ({
              type: 'Error',
              message: 'Request failed',
              stack: '',
            }),
          },
          redact: [
            'req.headers.authorization',
            'headers.authorization',
            'body.value',
            '*.credential',
            '*.secret',
          ],
          // A synchronous destination keeps startup/shutdown events ordered and drained.
          stream: { write: (line: string) => writeLog(fd, line) },
        },
      };
      app = buildApp(deps);
      await app.listen({ host: LOOPBACK, port: settings.port });
      log('info', 'startup', 'service starting');
      if (!stopping) {
        stage = 'worker';
        worker = new DatabaseWorker(
          {
            filename: join(settings.dataDirectory, 'accomplice.sqlite'),
            composition,
            ...(injected.jobFixture ? { jobFixture: injected.jobFixture } : {}),
          },
          workerLost,
          (event) => app?.log.info({ stage: 'jobs', ...event }, 'job worker'),
        );
        const outcome = await Promise.race([
          worker.ready.then((failure) => ({ failure })),
          stopRequested.then(() => undefined),
        ]);
        if (outcome?.failure) {
          stage = outcome.failure;
          throw new Error('Database startup failed');
        }
        if (!stopping) {
          deps.database = worker;
          deps.lifecycle.status = 'ready';
          log('info', 'startup', 'service ready');
          await stopRequested;
        }
      }
    }
  } catch (error) {
    if (error instanceof LockContended) {
      exitCode = 2;
      log('fatal', 'lock', 'service already running');
    } else {
      exitCode = 1;
      log(
        'fatal',
        stage,
        error instanceof SettingsError
          ? error.message
          : 'service startup failed',
      );
    }
  } finally {
    // Order is intentional: drain requests before closing the writer, then unlock.
    for (const cleanup of [
      ['http', () => app?.close()],
      [
        'database',
        async () => {
          if (!worker) return;
          await worker.close();
          if (stopping && exitCode === 0) {
            const failure = await worker.ready;
            if (failure) {
              exitCode = 1;
              log('fatal', failure, 'service startup failed');
            }
          }
        },
      ],
      ['lock', () => releaseLocks?.()],
    ] as const) {
      try {
        await cleanup[1]();
      } catch {
        exitCode = 1;
        log('fatal', cleanup[0], 'service cleanup failed');
      }
    }
    if (stopping) log('info', 'shutdown', 'service stopped');
    if (logFd !== undefined) closeSync(logFd);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
  return exitCode;
}

export async function runService(composition: Composition): Promise<void> {
  try {
    process.exitCode = await boot(composition);
  } catch {
    // Do not let an unexpected logging/filesystem error print a raw exception.
    process.stderr.write(
      '{"level":"error","stage":"boot","msg":"service failed"}\n',
    );
    process.exitCode = 1;
  }
}
