import { and, eq, inArray } from 'drizzle-orm';
import {
  aiTargetChecks,
  aiJobResolutions,
  aiProfileRevisions,
  aiEmbeddingSpaceMembers,
  aiProfiles,
  embeddingSpaces,
} from './schema.js';
import { deriveReadiness, localValidators } from './readiness.js';
import { spaceMembership } from './embedding-space.js';
import {
  revisionById,
  parseRevision,
  resolveTask,
  snapshot,
  type AiReader,
  type AiWriter,
  type Revision,
} from './configuration.js';
import { sameDestination, supportsEmbeddingSettings } from './config.js';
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
export const blockedSpace = (spaceId: string) => 'needs-setup:space:' + spaceId;

export function activeEmbeddingRevisions(
  db: AiReader,
  spaceId: string,
): Revision[] {
  return db
    .select({ revision: aiProfileRevisions })
    .from(aiEmbeddingSpaceMembers)
    .innerJoin(
      embeddingSpaces,
      eq(embeddingSpaces.id, aiEmbeddingSpaceMembers.spaceId),
    )
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfileRevisions.id, aiEmbeddingSpaceMembers.revisionId),
    )
    .innerJoin(aiProfiles, eq(aiProfiles.id, aiProfileRevisions.profileId))
    .where(
      and(
        eq(embeddingSpaces.id, spaceId),
        inArray(embeddingSpaces.status, ['building', 'serving']),
      ),
    )
    .orderBy(aiProfileRevisions.profileId, aiProfileRevisions.revisionNumber)
    .all()
    .map(({ revision }) => parseRevision(revision));
}

export function embeddingRevisionUsable(
  db: AiReader,
  revision: Revision,
): boolean {
  if (
    revision.target.kind === 'subscription' ||
    !supportsEmbeddingSettings(revision.settings)
  )
    return false;
  const target = dispatchTarget(db, revision);
  const check = db
    .select()
    .from(aiTargetChecks)
    .where(eq(aiTargetChecks.revisionId, revision.id))
    .get();
  if (target.kind === 'withdrawn') return false;
  if (revision.target.kind === 'local') {
    // Persistent evidence is not enough when the runtime's file identity has changed.
    if (
      localValidators['node-llama-cpp'].check(revision.target, revision)
        .status !== 'valid'
    )
      return false;
  }
  return (
    deriveReadiness(
      revision.target,
      revision.model,
      check,
      target.kind === 'remote' ? target.endpoint : undefined,
      target.kind === 'remote' ? target.credential : undefined,
    ).status === 'ready'
  );
}

export function selectEmbeddingRevision(
  db: AiReader,
  spaceId: string,
): Revision | undefined {
  return activeEmbeddingRevisions(db, spaceId).find((revision) =>
    embeddingRevisionUsable(db, revision),
  );
}

export function selectRevision(
  db: AiReader,
  job: Execution,
  task: Task,
  spaceId?: string,
) {
  const pin = findPin(db, job);
  if (spaceId && task !== 'embedding')
    throw new Error('Expected embedding task');
  if (!pin) {
    if (!spaceId) return { ...resolveTask(db, task), pinned: false as const };
    const revision = selectEmbeddingRevision(db, spaceId);
    return revision
      ? { status: 'ready' as const, revision, pinned: false as const }
      : {
          status: 'blocked' as const,
          revision: undefined,
          reason: blockedSpace(spaceId),
          pinned: false as const,
        };
  }
  if (pin.task !== task) throw new Error('AI job task changed');
  const revision = revisionById(db, pin.revisionId);
  if (!revision) throw new Error('Missing AI job revision');
  if (spaceId) {
    const membership = spaceMembership(db, revision.id);
    if (
      membership?.id !== spaceId ||
      !['serving', 'building'].includes(membership.status) ||
      !embeddingRevisionUsable(db, revision)
    ) {
      return {
        status: 'blocked' as const,
        revision: undefined,
        reason: blockedSpace(spaceId),
        pinned: true as const,
      };
    }
  }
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
  if (revision.target.kind === 'subscription')
    return { kind: 'subscription' as const };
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
      : target.kind === 'subscription'
        ? {
            provider: 'claude-team' as const,
            bindingRevision: target.bindingRevision,
          }
        : { runtime: target.runtime }),
  };
}
