import { and, eq } from 'drizzle-orm';
import { aiTargetChecks, aiJobResolutions } from './schema.js';
import {
  revisionById,
  resolveTask,
  snapshot,
  type AiReader,
  type AiWriter,
  type Revision,
} from './configuration.js';
import { sameDestination } from './config.js';
import type { Task } from './tasks.js';

export type Execution = {
  id: number;
  lastTriggerSeq: number;
  attemptId: string;
};
export function findPin(db: AiReader, job: Execution) {
  return db
    .select()
    .from(aiJobResolutions)
    .where(
      and(
        eq(aiJobResolutions.jobId, job.id),
        eq(aiJobResolutions.triggerSeq, job.lastTriggerSeq),
      ),
    )
    .get();
}
export function selectRevision(db: AiReader, job: Execution, task: Task) {
  const pin = findPin(db, job);
  if (!pin) return { ...resolveTask(db, task), pinned: false as const };
  if (pin.task !== task) throw new Error('AI job task changed');
  const revision = revisionById(db, pin.revisionId);
  if (!revision) throw new Error('Missing AI job revision');
  return { status: 'ready' as const, revision, pinned: true as const };
}
export function pinExecution(
  db: AiWriter,
  job: Execution,
  task: Task,
  revisionId: string,
  now: number,
) {
  db.insert(aiJobResolutions)
    .values({
      jobId: job.id,
      triggerSeq: job.lastTriggerSeq,
      firstReadyAttemptId: job.attemptId,
      task,
      revisionId,
      resolvedAtMs: now,
    })
    .onConflictDoNothing()
    .run();
}
export function dispatchTarget(db: AiReader, revision: Revision) {
  if (revision.target.kind === 'local') return { kind: 'local' as const };
  const state = snapshot(db);
  const endpoint = state.endpoints.find(
    (row) => row.id === revision.endpointId,
  );
  if (!endpoint || !sameDestination(endpoint, revision.target))
    return { kind: 'withdrawn' as const };
  const credential = state.credentials.find(
    (row) => row.id === endpoint.credentialId,
  );
  const check = db
    .select()
    .from(aiTargetChecks)
    .where(eq(aiTargetChecks.revisionId, revision.id))
    .get();
  const nativeSchema =
    check?.endpointVersion === endpoint.version &&
    check.credentialVersion === (credential?.version ?? null)
      ? check.nativeSchema
      : null;
  return { kind: 'remote' as const, endpoint, credential, nativeSchema };
}
export function provenance(task: Task, revision: Revision) {
  const { profileId, id, revisionNumber, settings, model, target } = revision;
  return {
    task,
    profileId,
    revisionId: id,
    revisionNumber,
    model,
    settings,
    ...(target.kind === 'remote'
      ? {
          endpointId: target.endpointId,
          protocol: target.protocol,
          ...(target.pinnedModelVersion && {
            configuredModelVersion: target.pinnedModelVersion,
          }),
        }
      : { runtime: target.runtime }),
  };
}
