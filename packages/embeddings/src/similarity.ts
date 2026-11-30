import {
  activeSpaces,
  embeddingSettings,
  selectEmbeddingRevision,
  revisionById,
} from '@accomplice/ai';
import type { ApplicationDatabase } from '@accomplice/store';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { inputKind, inputRef, inputId, type InputRef } from './inputs.js';
import { embeddingEntries as entries } from './schema/embeddings.js';
import type { EntryStorage } from './storage.js';
import { requireNormalized } from './vectors.js';

const options = z
  .strictObject({
    input: inputRef.optional(),
    vector: z
      .strictObject({ spaceId: inputId, embedding: z.instanceof(Float32Array) })
      .optional(),
    kinds: z.array(inputKind).min(1).max(2),
    k: z.int().min(1).max(100),
    filter: z
      .strictObject({
        ids: z.array(inputId).max(500).optional(),
        minVersion: z.int().nonnegative().optional(),
      })
      .optional(),
  })
  .refine((query) => Boolean(query.input) !== Boolean(query.vector));
export type SimilarQuery = z.input<typeof options>;
type Neighbor = InputRef & { score: number };
export type SimilarResult =
  | {
      status: 'pending';
      reason: 'no-serving-space' | 'serving-profile-unavailable';
    }
  | { status: 'ready'; spaceId: string; neighbors: Neighbor[] };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function similar(
  database: ApplicationDatabase,
  storage: EntryStorage,
  value: SimilarQuery,
): SimilarResult {
  const query = options.parse(value);
  if (query.vector)
    requireNormalized(query.vector.embedding, query.vector.embedding.length);
  return database.readCommitted((db): SimilarResult => {
    const space = activeSpaces(db).find((space) => space.status === 'serving');
    if (!space) return { status: 'pending', reason: 'no-serving-space' };
    const definition = revisionById(db, space.definingRevisionId);
    if (!definition) throw new Error('Missing space definition');
    const { dimension } = embeddingSettings.parse(definition.settings);
    if (query.vector) {
      if (query.vector.spaceId !== space.id)
        throw new Error('Embedding belongs to a different space');
      requireNormalized(query.vector.embedding, dimension);
    }
    if (!storage.vectorEnabled || !selectEmbeddingRevision(db, space.id))
      return { status: 'pending', reason: 'serving-profile-unavailable' };
    const neighbors: Neighbor[] = [];
    const ready = { status: 'ready' as const, spaceId: space.id, neighbors };
    let vector: Float32Array | undefined = query.vector?.embedding;
    if (query.input) {
      const entry = storage.get(db, space.id, query.input);
      if (!entry?.hasVector || !storage.eligible(db, entry)) return ready;
      vector = storage.vector(db, entry, dimension);
    }
    if (!vector || query.filter?.ids?.length === 0) return ready;
    let cursor: number | undefined;
    const ids = query.filter?.ids && new Set(query.filter.ids);
    for (;;) {
      const page = db
        .select()
        .from(entries)
        .where(
          and(
            eq(entries.spaceId, space.id),
            eq(entries.hasVector, true),
            inArray(entries.kind, [...new Set(query.kinds)]),
            cursor === undefined ? undefined : gt(entries.entryId, cursor),
          ),
        )
        .orderBy(asc(entries.entryId))
        .limit(128)
        .all();
      if (!page.length) break;
      for (const candidate of page) {
        if (
          (ids && !ids.has(candidate.id)) ||
          candidate.version < (query.filter?.minVersion ?? 0) ||
          (candidate.id === query.input?.id &&
            candidate.kind === query.input.kind) ||
          !storage.eligible(db, candidate)
        )
          continue;
        const target = storage.vector(db, candidate, dimension);
        if (!target) continue;
        let score = 0;
        for (let i = 0; i < dimension; i++) score += vector[i]! * target[i]!;
        neighbors.push({
          kind: candidate.kind,
          id: candidate.id,
          score: Math.max(-1, Math.min(1, score)),
        });
        neighbors.sort(
          (a, b) =>
            b.score - a.score || compare(a.id, b.id) || compare(a.kind, b.kind),
        );
        if (neighbors.length > query.k) neighbors.pop();
      }
      cursor = page.at(-1)!.entryId;
    }
    return ready;
  });
}
