import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  activeEmbeddingRevisions,
  activeSpaces,
  finishCall,
  pinExecution,
  refreshLocalChecks,
  registerLocalTargetValidator,
  selectEmbedding,
  startCall,
} from '@accomplice/ai';
import {
  Embeddings,
  type InputRef,
  LocalBatches,
  LocalModels,
  managedArtifact,
} from '@accomplice/embeddings';
import { continueWith, type Jobs } from '@accomplice/jobs';
import {
  materialEvidenceCurrent,
  materialSnapshotAccessible,
} from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import type { AiJobs } from './ai-jobs.js';
import type { AiWriter } from './ai-writer.js';
import type { LocalEmbedder } from './vector-fixture.js';

export function composeEmbeddings(
  db: ApplicationDatabase,
  jobs: Jobs,
  aiJobs: AiJobs,
  directory: string,
  log: (event: string) => void,
  fetchModel?: typeof fetch,
  published?: (tx: DatabaseTransaction, ref?: InputRef) => void,
  local: LocalEmbedder = new LocalModels(
    join(directory, 'models'),
    undefined,
    managedArtifact,
    fetchModel,
    ({ state, reason }) =>
      log('local-model-' + (reason ? state + '-' + reason : state)),
  ),
  servingReady?: (tx: DatabaseTransaction) => void,
) {
  let vectorEnabled = false;
  registerLocalTargetValidator(local.validator);
  const batches = new LocalBatches(local);
  jobs.defineDestination('local-embedding', {
    burst: 16,
    maxInFlight: 16,
    ratePerSecond: 1000,
  });
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: () => vectorEnabled,
    log,
    ...(published && { published }),
    ...(servingReady && { servingReady }),
    download: () => local.download,
    checkPublished: (tx, job) => aiJobs.finishSearch(tx, job),
    checkExhausted: (tx, key, job) => aiJobs.searchExhausted(tx, key, job),
    checkSupport: (db, edge) => {
      const proof = {
        materialRef: edge.kind + ':' + edge.id,
        observedVersion: edge.version,
        accessEpoch: edge.accessEpoch,
      };
      return edge.kind === 'source-message'
        ? materialSnapshotAccessible(db, [proof], { lastKnown: true })
        : materialEvidenceCurrent(db, proof);
    },
    compute: async (ctx, revision, text, guards, payload, support) => {
      const statusEvidence = support.map((edge) => ({
        materialRef: edge.kind + ':' + edge.id,
        observedVersion: edge.version,
        accessEpoch: edge.accessEpoch,
      }));
      const call = {
        id: randomUUID(),
        jobId: ctx.job.id,
        attemptId: ctx.job.attemptId,
        task: 'embedding' as const,
        revision,
      };
      let started = false;
      let result: Float32Array | null = null;
      try {
        result = await ctx.call('local-embedding', (signal) =>
          batches.embed(
            revision,
            text,
            () =>
              !signal.aborted &&
              db.transaction((tx) => {
                if (
                  !jobs.ownsAttempt(tx, ctx.job) ||
                  selectEmbedding(tx.db, ctx.job, payload.spaceId).revision
                    ?.id !== revision.id ||
                  !db.read(
                    (reader) =>
                      guards.accessIntact(reader) &&
                      guards.notSuperseded(reader) &&
                      guards.inputsUnchanged(reader),
                  )
                )
                  return false;
                pinExecution(tx.db, ctx.job, revision.id, Date.now());
                startCall(tx.db, call, Date.now());
                aiJobs.noteLocalSearch(
                  tx,
                  ctx.job,
                  revision.id,
                  guards.inputFingerprint ?? '',
                  statusEvidence,
                );
                db.afterCommit(tx, () => {
                  started = true;
                });
                return true;
              }),
          ),
        );
      } finally {
        if (started)
          db.transaction((tx) =>
            finishCall(tx.db, call, Date.now(), result ? 'success' : 'failed'),
          );
      }
      if (result) return result;
      ctx.commitIfCurrent(guards, (_tx, { stale }) =>
        stale ? undefined : continueWith(payload),
      );
      return { kind: 'finished' };
    },
  });

  let closing = false;
  let started = false;
  let startTurn: NodeJS.Immediate | undefined;
  let probeTimer: NodeJS.Timeout | undefined;
  function start(ai: AiWriter) {
    if (started || closing) return;
    started = true;
    const probeModels = async () => {
      try {
        const candidates = db.readCommitted((reader) =>
          activeSpaces(reader).flatMap(({ id }) =>
            activeEmbeddingRevisions(reader, id),
          ),
        );
        if ((await local.poll(candidates)) && !closing) {
          db.transaction((tx) =>
            refreshLocalChecks(tx, candidates, Date.now(), ai.unblock(tx)),
          );
          embeddings.wake();
        }
      } catch {
        // A local validation failure cannot take down general service readiness.
      } finally {
        if (!closing) {
          probeTimer = setTimeout(
            () => void probeModels(),
            local.retryInMs ?? 5000,
          );
          probeTimer.unref();
        }
      }
    };
    // Job definitions exist for core queue recovery. Native setup and vector
    // reconciliation run only once the HTTP process has published readiness.
    startTurn = setImmediate(() => {
      try {
        db.loadVectorExtension();
        vectorEnabled = true;
      } catch {
        log('sqlite-vec-unavailable');
      }
      embeddings.start();
      void probeModels();
    });
  }

  return {
    embeddings,
    start,
    stop() {
      closing = true;
      clearImmediate(startTurn);
      clearTimeout(probeTimer);
      embeddings.close();
    },
    dispose: () => local.close(),
  };
}
