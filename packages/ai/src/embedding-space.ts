import { eq, inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { embeddingSettings } from './config.js';
import {
  aiEmbeddingSpaceMembers,
  embeddingSpaces,
  aiProfileRevisions,
} from './schema.js';

type Reader = Pick<BetterSQLite3Database, 'select'>;
type Revision = typeof aiProfileRevisions.$inferSelect;
export function identityKey({
  model,
  target,
  settings,
}: Pick<Revision, 'model' | 'target' | 'settings'>): string {
  if (target.kind === 'subscription' || 'connectionId' in target)
    throw new Error('Embeddings run on this Mac');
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

export const embeddingCleanupGraceMs = 86_400_000;
