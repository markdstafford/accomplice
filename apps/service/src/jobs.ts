import {
  Jobs,
  noDomainGuards,
  retentionType,
  type JobEvent,
  type JobsOptions,
} from '@accomplice/jobs';
import type { ApplicationDatabase } from '@accomplice/store';
import { z } from 'zod';
import { registerJobFixture, type JobFixture } from './job-fixture.js';

export function composeJobs(
  database: ApplicationDatabase,
  log: (event: JobEvent) => void,
  fixture?: JobFixture,
  options: Pick<JobsOptions, 'clock' | 'tuning'> = {},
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
        jobs.scheduleRetention(tx, more ? at : at + jobs.tuning.maintenanceMs);
      });
    },
  });
  jobs.registerRecovery((tx) => jobs.scheduleRetention(tx, now(), true));
  if (
    fixture === 'seed-pending' ||
    fixture === 'seed-running' ||
    fixture === 'resume'
  )
    registerJobFixture(database, jobs, fixture);
  return jobs;
}
