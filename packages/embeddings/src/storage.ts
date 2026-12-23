import { createHash } from 'node:crypto';
import { spaceMembership } from '@accomplice/ai';
import type { ReadDatabase, WriteDatabase } from '@accomplice/store';
import { and, eq, sql } from 'drizzle-orm';
import type {
  InputRef,
  InputIdentity,
  Inputs,
  MaterialEvidence,
} from './inputs.js';
import {
  embeddingEntries as entries,
  embeddingEntrySupport as support,
} from './schema/embeddings.js';
import { checkDimension, requireNormalized } from './vectors.js';

export const materialKey = (kind: string, id: string) =>
  createHash('sha256')
    .update(JSON.stringify([kind, id]))
    .digest('hex');

export type Entry = typeof entries.$inferSelect;
export type CheckSupport = (
  db: ReadDatabase,
  evidence: MaterialEvidence,
) => boolean;
const key = (spaceId: string, input: InputRef) =>
  and(
    eq(entries.spaceId, spaceId),
    eq(entries.kind, input.kind),
    eq(entries.id, input.id),
  );
function table(spaceId: string) {
  // UTF-16LE preserves every code unit, unlike UTF-8 replacement of lone surrogates.
  return sql.identifier(
    'embed_vec_' + Buffer.from(spaceId, 'utf16le').toString('hex'),
  );
}
function vectorRowId(id: number): bigint {
  // better-sqlite3 binds JS numbers as REAL. Vec0 requires an INTEGER key.
  if (!Number.isSafeInteger(id)) throw new Error('Invalid vector entry ID');
  return BigInt(id);
}
function bytes(vector: Float32Array): Buffer {
  const result = Buffer.allocUnsafe(vector.length * 4);
  vector.forEach((value, i) => result.writeFloatLE(value, i * 4));
  return result;
}

export class EntryStorage {
  constructor(
    readonly inputs: Inputs,
    readonly checkSupport: CheckSupport,
    private readonly enabled: boolean | (() => boolean),
  ) {}

  get vectorEnabled(): boolean {
    return typeof this.enabled === 'function' ? this.enabled() : this.enabled;
  }

  ensure(db: WriteDatabase, spaceId: string, dimension: number): void {
    const size = sql.raw(String(checkDimension(dimension)));
    if (!this.vectorEnabled) throw new Error('Vector storage unavailable');
    db.run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS ${table(spaceId)} USING vec0(
      entry_id INTEGER PRIMARY KEY, embedding FLOAT[${size}] distance_metric=cosine)`);
  }

  drop(db: WriteDatabase, spaceId: string): void {
    if (this.vectorEnabled) db.run(sql`DROP TABLE IF EXISTS ${table(spaceId)}`);
  }

  get(db: ReadDatabase, spaceId: string, ref: InputRef): Entry | undefined {
    return db.select().from(entries).where(key(spaceId, ref)).get();
  }

  vector(
    db: ReadDatabase,
    entry: Entry,
    dimension: number,
  ): Float32Array | undefined {
    if (!this.vectorEnabled || !entry.hasVector) return;
    const row = db.get<{
      embedding: Buffer;
    }>(sql`SELECT embedding FROM ${table(entry.spaceId)}
      WHERE entry_id = ${vectorRowId(entry.entryId)}`);
    if (!row || row.embedding.length !== dimension * 4) return;
    const result = new Float32Array(dimension);
    for (let i = 0; i < dimension; i++)
      result[i] = row.embedding.readFloatLE(i * 4);
    return result;
  }

  eligible(db: ReadDatabase, entry: Entry): boolean {
    const current = this.inputs.read(db, entry);
    if (current.status !== 'permitted' || current.version !== entry.version)
      return false;
    const stored = db
      .select()
      .from(support)
      .where(eq(support.entryId, entry.entryId))
      .all();
    return (
      stored.length === current.support.length &&
      stored.every(
        (edge) =>
          this.checkSupport(db, edge) &&
          current.support.some(
            (now) =>
              now.kind === edge.kind &&
              now.id === edge.id &&
              (now.kind === 'source-message' || now.version === edge.version) &&
              now.accessEpoch === edge.accessEpoch,
          ),
      )
    );
  }

  remove(db: WriteDatabase, spaceId: string, ref: InputRef): void {
    const previous = this.get(db, spaceId, ref);
    if (!previous) return;
    if (previous.hasVector) {
      if (!this.vectorEnabled) throw new Error('Vector storage unavailable');
      db.run(
        sql`DELETE FROM ${table(spaceId)} WHERE entry_id = ${vectorRowId(previous.entryId)}`,
      );
    }
    db.delete(entries).where(eq(entries.entryId, previous.entryId)).run();
  }

  put(
    db: WriteDatabase,
    spaceId: string,
    revisionId: string,
    input: InputIdentity,
    evidence: readonly MaterialEvidence[],
    vector: Float32Array | null,
    dimension: number,
    now: number,
  ): void {
    const membership = spaceMembership(db, revisionId);
    if (
      membership?.id !== spaceId ||
      !['serving', 'building'].includes(membership.status)
    )
      throw new Error('Inactive embedding membership');
    if (vector) {
      requireNormalized(vector, dimension);
      this.ensure(db, spaceId, dimension);
    }
    const previous = this.get(db, spaceId, input);
    if (previous && previous.version > input.version)
      throw new Error('Stale embedding version');
    this.remove(db, spaceId, input);
    const { entryId } = db
      .insert(entries)
      .values({
        spaceId,
        revisionId,
        kind: input.kind,
        id: input.id,
        version: input.version,
        computedAtMs: now,
        hasVector: vector !== null,
      })
      .returning({ entryId: entries.entryId })
      .get();
    if (evidence.length)
      db.insert(support)
        .values(
          evidence.map((item) => ({
            ...item,
            entryId,
            materialKey: materialKey(item.kind, item.id),
          })),
        )
        .run();
    if (vector)
      db.run(
        sql`INSERT INTO ${table(spaceId)} (entry_id, embedding) VALUES (${vectorRowId(entryId)}, ${bytes(vector)})`,
      );
  }
}
