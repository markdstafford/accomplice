import {
  Jobs,
  noDomainGuards,
  retentionType,
  type JobEvent,
  type JobsOptions,
} from '@accomplice/jobs';
import {
  defaultReceiptRetentionMs,
  pruneActionReceipts,
  type ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { z } from 'zod';
import { pruneAiState } from './ai-recover-dead.js';
import type { JobFixture } from './job-fixture.js';

export function composeJobs(
  database: ApplicationDatabase,
  log: (event: JobEvent) => void,
  fixture?: JobFixture,
  options: Pick<
    JobsOptions,
    'clock' | 'tuning' | 'reportRegistrations' | 'measureWriterTurns'
  > = {},
  receiptRetentionMs = defaultReceiptRetentionMs,
  maintainSecretMetadata?: (tx: DatabaseTransaction, limit: number) => boolean,
): Jobs {
  const now = () => options.clock?.now() ?? Date.now();
  const jobs = new Jobs(database, {
    ...options,
    log,
    ...(fixture
      ? {
          holdClaims:
            fixture === 'seed-pending' || fixture === 'seed-properties',
          syntheticInternalTypes: ['fixture.refresh'],
        }
      : {}),
  });
  jobs.defineJobType({
    type: retentionType,
    payload: z.strictObject({}),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'background',
    onLeaseExpired: 'reclaim',
    retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
    handler(ctx) {
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        const at = now();
        const more = database.changeLog.prune(
          tx,
          at - jobs.tuning.retentionMs,
          jobs.tuning.retentionBatch,
        );
        const moreReceipts = pruneActionReceipts(
          tx,
          at - receiptRetentionMs,
          jobs.tuning.retentionBatch,
        );
        const moreSecrets = maintainSecretMetadata?.(
          tx,
          jobs.tuning.retentionBatch,
        );
        const moreWakes = jobs.pruneRetiredWakes(
          tx,
          jobs.tuning.retentionBatch,
        );
        const moreAi = pruneAiState(tx, jobs.tuning.retentionBatch, jobs);
        jobs.scheduleRetention(
          tx,
          more || moreReceipts || moreSecrets || moreWakes || moreAi
            ? at
            : at + jobs.tuning.maintenanceMs,
        );
      });
    },
  });
  jobs.registerRecovery((tx) => jobs.scheduleRetention(tx, now(), true));
  return jobs;
}
