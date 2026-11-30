import { AiDispatchWriter, AiJobs } from './ai-jobs.js';
import { AiWorkerPort } from './ai-worker-port.js';
import { registerAiFixture } from './ai-fixture.js';
import { AiWriter } from './ai-writer.js';
import { registerSourceChanges } from '@accomplice/sources';
import { SourceWriter } from './sources/writer.js';
import { activateSecret, performAction } from './actions.js';
import { registerScratch } from './dev/scratch/actions.js';
import { WriterGateTimeout, writerPermit } from './live/permit.js';
import { composeJobs } from './jobs.js';
import { parentPort, workerData } from 'node:worker_threads';
import {
  ApplicationDatabase,
  ConfigurationStore,
  SecretMetadata,
} from '@accomplice/store';
import { Properties } from '@accomplice/properties';
import type {
  DatabaseStartup,
  Request,
  Response,
} from './database-protocol.js';
import { composeNamespaces } from './namespaces.js';
import { registerPropertyFixture } from './job-fixture.js';

const port = parentPort;
if (!port) throw new Error('Database worker requires a parent');

function send(message: Response): void {
  port!.postMessage(message);
}

function start({
  filename,
  composition,
  jobFixture,
  publicationGate,
  scratch,
  receiptRetentionMs,
  memorySecretBoot,
}: DatabaseStartup): void {
  let database: ApplicationDatabase | undefined;
  let stage: 'registry' | 'database' | 'migration' | 'recovery' = 'registry';
  try {
    const registry = composeNamespaces(composition);
    stage = 'database';
    const beforeWrite =
      publicationGate &&
      writerPermit(
        publicationGate,
        (ms) => send({ type: 'writer_wait', ms }),
        () => send({ type: 'gate_timeout' }),
      );
    const db = (database = new ApplicationDatabase(
      filename,
      Date.now,
      beforeWrite ? { beforeWrite } : {},
    ));
    stage = 'migration';
    db.migrate();
    stage = 'recovery';
    if (scratch && composition === 'development') registerScratch(db);
    db.changeLog.subscribe(() => send({ type: 'head' }));
    const metadata = new SecretMetadata(db, memorySecretBoot);
    registerSourceChanges(db);
    const sources = new SourceWriter(db, metadata);
    const jobs = composeJobs(
      db,
      (event) => send({ type: 'job_event', event }),
      jobFixture,
      {},
      receiptRetentionMs,
      (tx, limit) => metadata.pruneRetiredBoots(tx, limit),
    );
    const properties = new Properties(db, jobs);
    if (jobFixture === 'seed-properties' || jobFixture === 'resume-properties')
      registerPropertyFixture(jobs, properties, jobFixture);
    properties.seal();
    const ai = new AiWriter(db, metadata, jobs);
    const aiPort = new AiWorkerPort(send);
    const dispatch = new AiDispatchWriter(db, jobs);
    if (jobFixture === 'seed-ai' || jobFixture === 'resume-ai')
      registerAiFixture(
        jobs,
        new AiJobs(db, jobs, aiPort.call, dispatch),
        jobFixture === 'seed-ai',
      );
    jobs.start();
    const config = new ConfigurationStore(db, registry);
    let closing = false;
    port!.on('message', (request: Request) => {
      if ('callResult' in request) {
        aiPort.resolve(request.callId, request.callResult);
        return;
      }
      if (closing) return;
      if ('close' in request) {
        closing = true;
        void jobs
          .stop()
          .then(() => {
            db.close();
            port!.close();
          })
          .catch(() => {
            throw new Error('Database worker failed to drain');
          });
        return;
      }

      const { id, operation } = request;
      try {
        let value: Extract<Response, { type: 'result' }>['value'];
        switch (operation.op) {
          case 'ai_inspect':
            value = dispatch.inspect(operation.request);
            break;
          case 'ai_begin':
            value = dispatch.begin(operation.request);
            break;
          case 'ai_read':
            value = ai.read(operation.read);
            break;
          case 'ai_prepare':
            value = ai.prepare(operation.request);
            break;
          case 'ai_commit':
            value = ai.commit(operation.commit);
            break;
          case 'ai_observe_credential':
            ai.observeCredential(operation.observation);
            value = true;
            break;
          case 'slack_state':
            value = sources.state(operation.now);
            break;
          case 'source_lookup':
            value = sources.lookup(operation.action);
            break;
          case 'source_reserve_pair':
            value = metadata.reservePair();
            break;
          case 'source_commit':
            value = sources.commit(operation.write);
            break;
          case 'probe':
            db.probe();
            value = true;
            break;
          case 'list':
            value = config.list(operation.namespace);
            break;
          case 'mutate':
            if (
              operation.mutation.input.route !== 'putConfig' &&
              !(scratch && composition === 'development')
            )
              throw new Error('Scratch composition unavailable');
            value = performAction(
              db,
              config,
              operation.mutation,
              metadata.installationReceipts,
            );
            break;
          case 'locate_secret':
            value = metadata.locate(operation.name);
            break;
          case 'prepare_secret':
            value = metadata.prepare(operation.action, operation.needsSlot);
            break;
          case 'activate_secret':
            value = activateSecret(db, metadata, operation.activation);
            break;
          case 'secret_garbage':
            value = metadata.garbage(operation.kind, operation.after);
            break;
          case 'finish_secret_cleanup':
            metadata.finishCleanup(operation.kind, operation.key);
            value = true;
            break;
        }
        send({ type: 'result', id, value });
      } catch (error) {
        if (error instanceof WriterGateTimeout) {
          throw error;
        }
        send({
          type: isSqliteFailure(error)
            ? 'storage_unavailable'
            : 'internal_error',
          id,
        });
      }
    });
    send({ type: 'ready' });
  } catch {
    try {
      database?.close();
    } finally {
      send({ type: 'startup_failed', stage });
      port!.close();
    }
  }
}

function isSqliteFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('SQLITE_')
  );
}

start(workerData as DatabaseStartup);
