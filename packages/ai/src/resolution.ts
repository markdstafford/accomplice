import { and, eq, inArray } from 'drizzle-orm';
import {
  aiTargetChecks,
  aiJobResolutions,
  aiProfileRevisions,
  aiEmbeddingSpaceMembers,
  aiProfiles,
  embeddingSpaces,
} from './schema.js';
import { localReadiness, localValidators } from './readiness.js';
import { spaceMembership } from './embedding-space.js';
import {
  revisionById,
  parseRevision,
  type AiReader,
  type AiWriter,
  type Revision,
} from './configuration.js';
import { supportsEmbeddingSettings } from './config.js';
import type { SelectedModel } from './routing.js';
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
  // Persistent evidence is not enough when the runtime's file identity has changed.
  if (
    revision.target.kind !== 'local' ||
    !supportsEmbeddingSettings(revision.settings) ||
    localValidators['node-llama-cpp'].check(revision.target, revision)
      .status !== 'valid'
  )
    return false;
  return (
    localReadiness(
      db
        .select()
        .from(aiTargetChecks)
        .where(eq(aiTargetChecks.revisionId, revision.id))
        .get(),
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

/** An embedding job keeps the revision it started with. */
export function selectEmbedding(db: AiReader, job: Execution, spaceId: string) {
  const pin = findPin(db, job);
  const revision = pin
    ? revisionById(db, pin.revisionId)
    : selectEmbeddingRevision(db, spaceId);
  if (pin && !revision) throw new Error('Missing AI job revision');
  const membership = revision && spaceMembership(db, revision.id);
  return revision &&
    membership?.id === spaceId &&
    ['serving', 'building'].includes(membership.status) &&
    embeddingRevisionUsable(db, revision)
    ? { status: 'ready' as const, revision }
    : {
        status: 'blocked' as const,
        revision: undefined,
        reason: blockedSpace(spaceId),
      };
}
export function pinExecution(
  db: AiWriter,
  job: Execution,
  revisionId: string,
  now: number,
) {
  db.insert(aiJobResolutions)
    .values({
      jobId: job.id,
      triggerSeq: job.lastTriggerSeq,
      firstReadyAttemptId: job.attemptId,
      task: 'embedding',
      revisionId,
      resolvedAtMs: now,
    })
    .onConflictDoNothing()
    .run();
}
/** What a saved language result says about the model that made it. */
export function provenance(task: Task, selected: SelectedModel) {
  const { revision, connection, endpoint, identity } = selected;
  return {
    task,
    profileId: revision.profileId,
    revisionId: revision.id,
    revisionNumber: revision.revisionNumber,
    model: revision.model,
    settings: revision.settings,
    provider: endpoint?.protocol ?? connection.kind,
    identity,
  };
}
