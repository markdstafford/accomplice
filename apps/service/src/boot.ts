import {
  captureReplacementStop,
  finishReplacementStop,
  replacementStartAllowed,
  startIdentity,
  rememberStartupFailure,
} from './replacement-stop.js';
import Sqlite from 'better-sqlite3';
import { CoveredHttp } from './covered-http.js';
import {
  installedBrowseAllowed,
  persistPreparationBlocker,
  prepareNumberedStorage,
} from './browse-preparation.js';
import { ViewsHttp } from './views-http.js';
import {
  backgroundWorkAllowed,
  InvalidBackgroundIntent,
} from './background-intent.js';
import { createAttentionLive } from './attention-live.js';
import { ProfileHttp } from './profile-http.js';
import { TopicsHttp } from './topics-http.js';
import { profileLive } from './profile-live.js';
import { topicsLive } from './topics-live.js';
import { AttentionHttp } from './attention-http.js';
import { ConversationHttp } from './conversation-http.js';
import { apiAdapter, claudeAdapter, type Adapters } from './ai-adapters.js';
import { broker } from './ai-broker.js';
import { SendPermits } from './ai-send-permits.js';
import { claudeDiagnosticAppender } from './claude-diagnostics.js';
import { installedClaude, type ClaudeRuntime } from './claude-runtime.js';
import { AiHttp } from './ai-http.js';
import { claudeKind, type AiFetch } from '@accomplice/ai';
import {
  createSlackValidator,
  createSlackReadTransport,
  createLiveSocket,
  type OpenLiveSocket,
  type SlackValidator,
} from '@accomplice/source-slack';
import { SlackLiveCoordinator } from './sources/live.js';
import { logSlackHistory } from './sources/history-log.js';
import { SourceCoordinator } from './sources/coordinator.js';
import { randomUUID } from 'node:crypto';
import { ManagedSecrets } from './managed-secrets.js';
import { scratchProvider } from './dev/scratch/provider.js';
import { PublicationPermit } from './live/permit.js';
import { samplePublicationTelemetry } from './live/permit-telemetry.js';
import { LiveProviders, type LiveProvider } from './live/providers.js';
import { LiveTransport } from './live/transport.js';
import type { JobFixture } from './job-fixture.js';
import {
  closeSync,
  existsSync,
  readdirSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KeychainSecretStore,
  openCommittedReader,
  readLogHead,
  type CommittedReader,
  MemorySecretStore,
  priorReleaseSchema,
  rejectInstalledFloor,
  StorageReleaseError,
  type SecretStore,
} from '@accomplice/store';
import { loadAccessSecret } from './access.js';
import {
  buildApp,
  unavailableDuringBoot,
  type AppDependencies,
} from './app.js';
import { DatabaseWorker } from './database-client.js';
import type { RebuildTrace } from './database-protocol.js';
import type { RestReadFixture } from './live/transport.js';
import { acquireLocks, LockContended } from './lock.js';
import type { Composition } from './namespaces.js';
import {
  canonicalDirectory,
  DEFAULT_PORT,
  LOOPBACK,
  privateMaintenanceDirectory,
  openPrivateLog,
  privateDirectory,
  readSettings,
  SettingsError,
} from './settings.js';
import manifest from '../package.json' with { type: 'json' };

interface BootDependencies {
  slackPictureFixture?: import('./sources/history-transport.js').PictureFixture;
  accountHome?: string;
  slackValidator?: SlackValidator;
  slackFetch?: typeof fetch;
  slackSocket?: OpenLiveSocket;
  secrets?: SecretStore;
  secretSlots?: SecretStore;
  jobFixture?: JobFixture;
  liveProviders?: readonly LiveProvider[];
  aiFetch?: AiFetch;
  claudeRuntime?: ClaudeRuntime;
  /** Wraps the senders, so that a test can stop one just before it sends. */
  aiAdapters?: (adapters: Adapters) => Adapters;
  downloadLocalModel?: true;
  installed?: true;
  installedEntry?: string;
  installedFixture?: {
    accountHome: string;
    dataDirectory: string;
    port: number;
    secrets: SecretStore;
    secretSlots: SecretStore;
  };
  liveWorkNow?: () => number;
  conversationFixture?: {
    clock?: true;
    ready(worker: DatabaseWorker): void;
  };
  prefixRebuildFixture?: {
    trace(event: RebuildTrace): void;
    rest?: RestReadFixture;
    ready(worker: DatabaseWorker): void;
  };
}

type LogLevel = 'info' | 'fatal';

export async function boot(
  composition: Composition,
  injected: BootDependencies = {},
): Promise<number> {
  let app: ReturnType<typeof buildApp> | undefined;
  let lifecycle: AppDependencies['lifecycle'] | undefined;
  const numbered = !!injected.installed && manifest.version !== '0.0.0';
  let reader: CommittedReader | undefined;
  let live: LiveTransport | undefined;
  let worker: DatabaseWorker | undefined;
  let covered: CoveredHttp | undefined;
  let conversations: ConversationHttp | undefined;
  let sources: SourceCoordinator | undefined;
  let slackLive: SlackLiveCoordinator | undefined;
  const enableLive =
    !!injected.slackSocket ||
    (!injected.slackValidator && !injected.slackFetch);
  let managedSecrets: ManagedSecrets | undefined;
  let ai: AiHttp | undefined;
  let releaseLocks: (() => void) | undefined;
  let logFd: number | undefined;
  let stopping = false;
  let stopContext:
    { account: string; maintenance: string; filename: string } | undefined;
  let receipt: ReturnType<typeof captureReplacementStop>;
  let storageWriteAttempted = false;
  let authorizedTransaction: string | undefined;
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
    if (numbered && lifecycle?.status === 'ready')
      lifecycle.status = 'updating';
    conversations?.beginDrain();
    covered?.beginDrain();
    sources?.beginDrain();
    void slackLive?.close();
    managedSecrets?.beginDrain();
    signalStop();
  }

  function workerLost(): void {
    exitCode = 1;
    log('fatal', 'worker', 'database worker exited unexpectedly');
    stop();
  }

  function terminate(): void {
    if (!stopping && stopContext && releaseLocks) {
      receipt = captureReplacementStop(
        stopContext.maintenance,
        stopContext.account,
        manifest.version,
      );
    }
    stop();
  }
  process.on('SIGTERM', terminate);
  process.on('SIGINT', stop);
  try {
    const fixture = injected.installedFixture;
    if (
      fixture &&
      (!injected.installed ||
        !fixture.accountHome ||
        !fixture.dataDirectory ||
        !fixture.secrets ||
        !fixture.secretSlots ||
        !Number.isInteger(fixture.port) ||
        fixture.port < 1 ||
        fixture.port > 65535 ||
        fixture.port === DEFAULT_PORT)
    )
      throw new SettingsError('invalid installed boot fixture');
    const home =
      fixture?.accountHome ?? injected.accountHome ?? userInfo().homedir;
    const canonical = canonicalDirectory(home);
    stage = 'background-intent';
    if (injected.installed && !backgroundWorkAllowed(canonical)) {
      log('info', stage, 'background work disabled');
      return 0;
    }
    stage = 'settings';
    const settings = readSettings(
      fixture
        ? {
            ACCOMPLICE_DATA_DIR: fixture.dataDirectory,
            ACCOMPLICE_PORT: String(fixture.port),
            ACCOMPLICE_SECRET_STORE: 'memory',
          }
        : injected.installed
          ? {}
          : process.env,
      home,
    );

    stage = 'directories';
    if (numbered && !fixture) {
      const service = '/Applications/Accomplice.app/Contents/Resources/service';
      const entry = join(service, 'app/dist/installed.js');
      const runtime = join(service, 'bin/node');
      if (
        injected.installedEntry !== entry ||
        realpathSync(entry) !== entry ||
        process.execPath !== runtime ||
        realpathSync(runtime) !== runtime
      )
        throw new SettingsError('numbered service is not canonical');
    }
    settings.dataDirectory = privateDirectory(settings.dataDirectory);
    const accountDirectory = privateDirectory(canonical);
    const maintenance = numbered
      ? privateMaintenanceDirectory(home)
      : undefined;

    if (
      maintenance &&
      !fixture &&
      !(await replacementStartAllowed(
        maintenance,
        home,
        manifest.version,
        () => stopping,
      ))
    )
      return 0;

    stage = 'logging';
    const logs = injected.installed
      ? privateDirectory(join(home, 'Library/Logs/Accomplice'))
      : settings.dataDirectory;
    logFd = openPrivateLog(join(logs, 'service.log'));
    const fd = logFd;
    stage = 'lock';
    releaseLocks = acquireLocks(
      accountDirectory,
      settings.dataDirectory,
      maintenance,
    );

    stage = 'background-intent';
    if (maintenance && !fixture) {
      // Check again under writer ownership. Terminal might have opened or
      // retired a transaction between authorization and this lock.
      try {
        authorizedTransaction = startIdentity(maintenance, home);
        if (
          !(await replacementStartAllowed(
            maintenance,
            home,
            manifest.version,
            () => stopping,
          ))
        )
          return 0;
      } catch {
        return 0;
      }
    }
    if (injected.installed && !backgroundWorkAllowed(accountDirectory)) {
      log('info', stage, 'background work disabled');
      return 0;
    }

    const filename = join(settings.dataDirectory, 'accomplice.sqlite');
    const existing = existsSync(filename);
    if (maintenance)
      stopContext = { account: accountDirectory, maintenance, filename };
    if (existing && !numbered) rejectInstalledFloor(filename);
    if (
      injected.installed &&
      !numbered &&
      !installedBrowseAllowed(accountDirectory, filename, !fixture)
    ) {
      try {
        persistPreparationBlocker(accountDirectory);
        log('info', 'startup', 'preparation_required');
      } catch {
        log('info', 'startup', 'preparation_blocker_unavailable');
      }
      return 0;
    }

    stage = 'secrets';
    // Only keychain mode constructs and invokes the native adapter.
    const secrets =
      fixture?.secrets ??
      injected.secrets ??
      (settings.secretStore === 'keychain'
        ? new KeychainSecretStore()
        : new MemorySecretStore());
    const prepareStorage = () =>
      prepareNumberedStorage(
        accountDirectory,
        settings.dataDirectory,
        maintenance!,
        filename,
        manifest.version,
        () => {
          if (stopping) throw new Error('interrupted');
        },
        () => {
          storageWriteAttempted = true;
        },
      );
    // A fresh install has no existing credentials or product data. Authorize
    // its writer before minting a bearer. Updates use the existing bearer.
    if (numbered && !existing) await prepareStorage();
    const accessSecret = await loadAccessSecret(
      secrets,
      !numbered || !existing,
    );
    const memoryMode = settings.secretStore === 'memory';

    if (!stopping) {
      stage = 'bind';
      const scratch = composition === 'development' && settings.devFixtures;
      const conversationFixture =
        composition === 'development'
          ? injected.conversationFixture
          : undefined;
      const rebuildFixture =
        composition === 'development'
          ? injected.prefixRebuildFixture
          : undefined;
      const permit = new PublicationPermit();
      const providers = new LiveProviders([
        topicsLive,
        profileLive,
        createAttentionLive(),
        ...(scratch ? [scratchProvider] : []),
        ...(injected.liveProviders ?? []),
      ]);
      const deps: AppDependencies = {
        settings,
        scratch,
        accessSecret,
        version: injected.installed ? manifest.version : '0.0.0',
        database: unavailableDuringBoot,
        lifecycle: (lifecycle = { status: 'starting' }),
        now: Date.now,
        logger: {
          level: settings.logLevel,
          base: null,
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
            'body.secret',
            'body.userToken',
            'body.appToken',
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
      if (!stopping && numbered && existing) {
        stage = 'migration';
        deps.lifecycle.status = 'updating';
        await prepareStorage();
      }
      if (!stopping) {
        stage = 'worker';
        const publicationTelemetry = samplePublicationTelemetry();
        app.server.once('close', publicationTelemetry.close);
        const slots =
          fixture?.secretSlots ??
          injected.secretSlots ??
          (memoryMode
            ? new MemorySecretStore()
            : KeychainSecretStore.privateSlots(
                join(accountDirectory, 'keychain-slots.lock'),
              ));
        worker = new DatabaseWorker(
          {
            filename,
            ...(numbered && { checkpointOnClose: true }),
            ...(injected.installed &&
              !numbered &&
              !fixture && {
                throughMigration: priorReleaseSchema,
              }),
            ...(enableLive ? { slackLive: {} } : {}),
            scratch,
            ...(memoryMode ? { memorySecretBoot: randomUUID() } : {}),
            publicationGate: permit.buffer,
            publicationTelemetry: publicationTelemetry.buffer,
            receiptRetentionMs: settings.receiptRetentionMs,
            composition,
            ...((conversationFixture || rebuildFixture) && {
              conversationFixture: true,
            }),
            ...(conversationFixture?.clock && {
              conversationFixtureClock: true,
            }),
            ...(rebuildFixture && { tracePrefixRebuild: true }),
            ...(injected.downloadLocalModel && { downloadLocalModel: true }),
            ...(injected.jobFixture ? { jobFixture: injected.jobFixture } : {}),
          },
          workerLost,
          (event) => {
            app?.log.info({ stage: 'jobs', ...event }, 'job worker');
          },
          {
            wake: () => live?.wake(),
            writerWait: (ms) =>
              app?.log.debug({ code: 'writer_admitted', writerWaitMs: ms }),
            gateDiagnostic: (event) => app?.log.warn(event),
            gateTimeout: (event) => {
              app?.log.fatal(event);
              exitCode = 1;
              stop();
            },
          },
          createSlackReadTransport(
            (slot) => slots.get(slot),
            injected.slackFetch,
          ),
          (event) => {
            if (app) logSlackHistory(app.log, event);
          },
          rebuildFixture?.trace,
          injected.installed,
          injected.slackPictureFixture,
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
          stage = 'reader';
          const committed = openCommittedReader(filename);
          reader = committed;
          const owner = worker;
          // Read a committed metadata row without waiting behind writer RPC.
          // A closed/failed owner still makes the service unavailable.
          deps.probeDatabase = () =>
            owner.running && Boolean(committed.readCommitted(readLogHead));

          deps.conversations = conversations = new ConversationHttp(
            permit,
            worker,
            app.log,
          );
          deps.views = new ViewsHttp(worker);
          covered = new CoveredHttp(permit, worker, app.log);
          deps.attention = new AttentionHttp(covered);
          deps.profile = new ProfileHttp(covered);
          deps.topics = new TopicsHttp(covered, accessSecret);
          deps.live = live = new LiveTransport(
            reader,
            permit,
            providers,
            settings.replayLimit,
            app.log,
            undefined,
            injected.liveWorkNow,
            rebuildFixture?.rest,
          );
          deps.secrets = managedSecrets = new ManagedSecrets(
            worker,
            secrets,
            slots,
            () =>
              app?.log.warn(
                { code: 'secret_cleanup_failed' },
                'secret cleanup will retry',
              ),
            () => {
              if (!maintenance) return false;
              const transactions = join(maintenance, 'transactions');
              // Conservative: retain key references while verified recovery
              // copies exist; never let an unreadable manifest free slots.
              return (
                (existsSync(transactions) &&
                  readdirSync(transactions).length > 0) ||
                existsSync(join(home, 'accomplice-installed/last-update')) ||
                existsSync(join(home, 'accomplice-installed/updating'))
              );
            },
          );
          managedSecrets.start();
          const permits = new SendPermits();
          // Claude Code keeps its sign-ins in the Keychain, private or not.
          const claude =
            injected.claudeRuntime ??
            (memoryMode
              ? undefined
              : installedClaude(home, settings.dataDirectory));
          const available: Adapters = {
            api: apiAdapter(
              managedSecrets,
              injected.aiFetch,
              async (credential) => ai?.credentialUnavailable(credential),
            ),
            ...(claude && {
              [claudeKind]: claudeAdapter(
                claude,
                claudeDiagnosticAppender(() => logFd),
              ),
            }),
          };
          const adapters = injected.aiAdapters?.(available) ?? available;
          const aiHttp =
            (deps.ai =
            ai =
              new AiHttp(
                worker,
                managedSecrets,
                reader,
                adapters,
                permits,
                injected.aiFetch,
                permit,
                (code, login, reason) =>
                  app?.log.warn(
                    {
                      code,
                      ...(login && { login }),
                      ...(reason && { reason }),
                    },
                    'Claude sign-in',
                  ),
              ));
          worker.attachBroker(broker(worker, adapters, permits), () =>
            aiHttp.scheduleChecks(),
          );
          aiHttp.start();
          void deps.ai.reconcile().catch(() => {
            if (!stopping)
              app?.log.warn(
                { code: 'ai_keychain_check_failed' },
                'AI credential check unavailable',
              );
          });
          deps.database = worker;
          if (enableLive)
            slackLive = new SlackLiveCoordinator(
              worker,
              (slot) => slots.get(slot),
              injected.slackSocket ?? createLiveSocket(injected.slackFetch),
              (event) =>
                app?.log.debug(
                  { stage: 'slack-live', ...event },
                  'Slack live intake',
                ),
            );
          deps.sources = sources = new SourceCoordinator(
            worker,
            managedSecrets,
            injected.slackValidator ??
              createSlackValidator(
                injected.slackFetch ? { fetch: injected.slackFetch } : {},
              ),
            deps.now,
            (event) => app?.log.info(event, 'Slack access check'),
            () => slackLive?.refresh(),
          );
          deps.lifecycle.status = 'ready';
          log('info', 'startup', 'service ready');
          slackLive?.start();
          sources.start();
          worker.startEmbeddings();
          conversationFixture?.ready(worker);
          rebuildFixture?.ready(worker);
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
          : error instanceof InvalidBackgroundIntent
            ? 'invalid background service record'
            : 'service startup failed',
      );
      if (numbered && app && lifecycle && !stopping && !worker?.running) {
        if (!worker) exitCode = 0;
        lifecycle.status = 'error';
        lifecycle.reason =
          error instanceof StorageReleaseError
            ? error.reason
            : stage === 'migration'
              ? 'migration_failed'
              : 'startup_failed';
        if (stopContext && authorizedTransaction) {
          try {
            rememberStartupFailure(
              stopContext.maintenance,
              authorizedTransaction,
              manifest.version,
              lifecycle.reason,
            );
          } catch {
            log('fatal', 'startup', 'could not retain replacement failure');
          }
        }
        await stopRequested;
      }
    }
  } finally {
    // Order is intentional: cancel protected reads, drain HTTP, then close the writer.
    conversations?.beginDrain();
    covered?.beginDrain();
    sources?.beginDrain();
    const signInsEnded = ai?.close();
    managedSecrets?.beginDrain();
    for (const cleanup of [
      ['http', () => app?.close()],
      ['claude-sign-in', () => signInsEnded],
      ['slack-live', () => slackLive?.close()],
      ['slack', () => sources?.close()],
      ['reader', () => reader?.close()],
      ['secret-cleanup', () => managedSecrets?.close()],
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
      [
        'stop-receipt',
        () => {
          // Guarded startup may have committed a floor without opening the
          // product worker. Checkpoint that connection's writes as well.
          const filename = stopContext?.filename;
          const checkpointStartup =
            !worker && storageWriteAttempted && filename && existsSync(filename)
              ? () => {
                  const db = new Sqlite(filename, {
                    timeout: 0,
                    fileMustExist: true,
                  });
                  try {
                    const [checkpoint] = db.pragma(
                      'wal_checkpoint(TRUNCATE)',
                    ) as { busy: number; log: number; checkpointed: number }[];
                    if (
                      !checkpoint ||
                      checkpoint.busy !== 0 ||
                      checkpoint.log !== checkpoint.checkpointed
                    )
                      throw new Error('Replacement checkpoint failed');
                  } finally {
                    db.close();
                  }
                }
              : undefined;
          finishReplacementStop(receipt, exitCode, !!worker, checkpointStartup);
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
    const fd = logFd;
    logFd = undefined;
    if (fd !== undefined) closeSync(fd);
    process.off('SIGTERM', terminate);
    process.off('SIGINT', stop);
  }
  return exitCode;
}

export async function runService(
  composition: Composition,
  installedEntry?: string,
): Promise<void> {
  try {
    process.exitCode = await boot(composition, {
      downloadLocalModel: true,
      ...(installedEntry && {
        installed: true,
        installedEntry: fileURLToPath(installedEntry),
      }),
    });
  } catch {
    // Do not let an unexpected logging/filesystem error print a raw exception.
    process.stderr.write(
      '{"level":"error","stage":"boot","msg":"service failed"}\n',
    );
    process.exitCode = 1;
  }
}
