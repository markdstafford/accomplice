import { eq, inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { embeddingSettings } from './config.js';
import {
  aiEmbeddingSpaceMembers,
  embeddingSpaces,
  aiProfileRevisions,
} from './schema.js';

type Reader = Pick<BetterSQLite3Database, 'select'>;
type Writer = Pick<BetterSQLite3Database, 'select' | 'insert' | 'update'>;
type Revision = typeof aiProfileRevisions.$inferSelect;
type Space = typeof embeddingSpaces.$inferSelect;
export type SpaceImpact = {
  kind: 'start-build' | 'cancel-build';
  servingSpaceId: string | null;
  buildingSpaceId: string | null;
  profileId: string;
  model: string;
};

export function identityKey({
  model,
  target,
  settings,
}: Pick<Revision, 'model' | 'target' | 'settings'>): string {
  if (target.kind === 'subscription')
    throw new Error('Subscription embeddings are not supported');
  const { dimension, unitRecipeId, topicRecipeId } =
    embeddingSettings.parse(settings);
  return JSON.stringify([
    target.kind,
    model,
    ...(target.kind === 'local'
      ? [target.runtime, target.fileName, target.checksum]
      : target.pinnedModelVersion !== undefined
        ? ['pinned', target.pinnedModelVersion]
        : ['unpinned', target.protocol, target.baseAddress]),
    dimension,
    unitRecipeId,
    topicRecipeId,
  ]);
}
export function activeSpaces(db: Reader) {
  return db
    .select()
    .from(embeddingSpaces)
    .where(inArray(embeddingSpaces.status, ['serving', 'building']))
    .orderBy(embeddingSpaces.id)
    .all();
}
export function spaceMembership(db: Reader, revisionId: string) {
  return db
    .select({ space: embeddingSpaces })
    .from(aiEmbeddingSpaceMembers)
    .innerJoin(
      embeddingSpaces,
      eq(embeddingSpaces.id, aiEmbeddingSpaceMembers.spaceId),
    )
    .where(eq(aiEmbeddingSpaceMembers.revisionId, revisionId))
    .get()?.space;
}
export function acceptsResultFrom(db: Reader, revisionId: string): boolean {
  const status = spaceMembership(db, revisionId)?.status;
  return status === 'serving' || status === 'building';
}

export function classifySpace(
  spaces: Space[],
  revision: Pick<Revision, 'model' | 'target' | 'settings' | 'profileId'>,
) {
  const identity = identityKey(revision);
  const serving = spaces.find((s) => s.status === 'serving');
  const building = spaces.find((s) => s.status === 'building');
  const equivalent = [serving, building].find(
    (s) => s?.identityKey === identity,
  );
  const kind = !equivalent
    ? 'start-build'
    : equivalent === serving && building
      ? 'cancel-build'
      : null;
  const impact: SpaceImpact | null = kind && {
    kind,
    servingSpaceId: serving?.id ?? null,
    buildingSpaceId: building?.id ?? null,
    profileId: revision.profileId,
    model: revision.model,
  };
  return { identity, equivalent, building, impact };
}
export const embeddingCleanupGraceMs = 86_400_000;

export function selectSpace(
  db: Writer,
  revision: Revision,
  newId: string,
  now: number,
) {
  const plan = classifySpace(activeSpaces(db), revision);
  const changes: { id: string; status: Space['status'] }[] = [];
  if (plan.impact && plan.building) {
    db.update(embeddingSpaces)
      .set({
        status: 'discarded',
        cleanupAfterMs: now + embeddingCleanupGraceMs,
      })
      .where(eq(embeddingSpaces.id, plan.building.id))
      .run();
    changes.push({ id: plan.building.id, status: 'discarded' });
  }
  if (!plan.equivalent) {
    db.insert(embeddingSpaces)
      .values({
        id: newId,
        identityKey: plan.identity,
        status: 'building',
        definingRevisionId: revision.id,
        createdAtMs: now,
      })
      .run();
    changes.push({ id: newId, status: 'building' });
  }
  const spaceId = plan.equivalent?.id ?? newId;
  const previous = spaceMembership(db, revision.id);
  if (previous && previous.id !== spaceId)
    throw new Error('Embedding revision already assigned');
  db.insert(aiEmbeddingSpaceMembers)
    .values({ revisionId: revision.id, spaceId })
    .onConflictDoNothing()
    .run();
  return changes;
}
