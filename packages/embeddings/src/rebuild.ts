import {
  activeSpaces,
  embeddingSettings,
  selectEmbeddingRevision,
  embeddingSpaces,
  revisionById,
} from '@accomplice/ai';
import {
  readLogHead,
  readLogPage,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { and, asc, eq, gt, lt, lte, sql } from 'drizzle-orm';
import {
  inputIdentity,
  inputRef,
  type InputIdentity,
  type InputRef,
} from './inputs.js';
import {
  embeddingEntries as entries,
  embeddingEntrySupport as support,
  embeddingRebuilds as rebuilds,
  embeddingTargets as targets,
  embeddingKinds,
} from './schema/embeddings.js';
import type { Entry, EntryStorage } from './storage.js';

export const materialChanged = 'embedding-material.changed';
export type RebuildRow = typeof rebuilds.$inferSelect;
type Space = typeof embeddingSpaces.$inferSelect;

export function byInput(spaceId: string, ref: InputRef) {
  return and(
    eq(targets.spaceId, spaceId),
    eq(targets.kind, ref.kind),
    eq(targets.id, ref.id),
  );
}

export function supportedEntries(
  db: ReadDatabase,
  materialKey: string,
  after: number | null,
  limit: number,
  spaceId?: string,
): Entry[] {
  return db
    .select({ entry: entries })
    .from(support)
    .innerJoin(entries, eq(entries.entryId, support.entryId))
    .where(
      and(
        eq(support.materialKey, materialKey),
        after === null ? undefined : gt(support.entryId, after),
        spaceId === undefined ? undefined : eq(entries.spaceId, spaceId),
      ),
    )
    .orderBy(asc(support.entryId))
    .limit(limit)
    .all()
    .map(({ entry }) => entry);
}

type Queue = (
  tx: DatabaseTransaction,
  spaceId: string,
  input: InputRef,
  exceptRunningId?: number,
) => void;
type RebuildOptions = {
  pageSize: number;
  replayBudget: number;
  cleanupMs: number;
  now: () => number;
  log?: (code: 'rebaseline' | 'fence-check' | 'promotion' | 'cleanup') => void;
};

export class Rebuilds {
  constructor(
    private readonly storage: EntryStorage,
    private readonly queue: Queue,
    private readonly options: RebuildOptions,
  ) {}

  get(db: ReadDatabase, spaceId: string): RebuildRow | undefined {
    return db
      .select()
      .from(rebuilds)
      .where(eq(rebuilds.spaceId, spaceId))
      .get();
  }

  #save(tx: DatabaseTransaction, row: RebuildRow) {
    tx.db
      .insert(rebuilds)
      .values(row)
      .onConflictDoUpdate({ target: rebuilds.spaceId, set: row })
      .run();
  }

  #start(
    tx: DatabaseTransaction,
    spaceId: string,
    previous?: RebuildRow,
  ): RebuildRow {
    const { head } = readLogHead(tx.db);
    const row = {
      spaceId,
      baseline: head,
      processed: head,
      phase: 'enumerating' as const,
      page: null,
      sweep: null,
      replay: null,
      epoch: previous ? previous.epoch + 1 : 0,
    };
    if (!Number.isSafeInteger(row.epoch))
      throw new Error('Embedding epoch overflow');
    this.#save(tx, row);
    if (previous) this.options.log?.('rebaseline');
    return row;
  }

  #covered(db: ReadDatabase, spaceId: string, ref: InputIdentity): boolean {
    const entry = this.storage.get(db, spaceId, ref);
    return (
      !!entry &&
      entry.version === ref.version &&
      this.storage.eligible(db, entry) &&
      (!entry.hasVector ||
        !!this.storage.vector(db, entry, this.#dimension(db, spaceId)))
    );
  }

  #dimension(db: ReadDatabase, spaceId: string): number {
    const space = activeSpaces(db).find(({ id }) => id === spaceId);
    const revision = space && revisionById(db, space.definingRevisionId);
    return embeddingSettings.parse(revision?.settings).dimension;
  }

  #target(tx: DatabaseTransaction, row: RebuildRow, ref: InputIdentity): void {
    const covered = this.#covered(tx.db, row.spaceId, ref);
    const value = { ...ref, epoch: row.epoch, spaceId: row.spaceId, covered };
    tx.db
      .insert(targets)
      .values(value)
      .onConflictDoUpdate({
        target: [targets.spaceId, targets.kind, targets.id],
        set: value,
      })
      .run();
    if (!covered) this.queue(tx, row.spaceId, ref);
  }

  published(
    tx: DatabaseTransaction,
    spaceId: string,
    ref: InputRef,
    jobId: number,
  ): boolean {
    const row = this.get(tx.db, spaceId);
    if (!row) return false;
    const target = tx.db
      .select()
      .from(targets)
      .where(byInput(spaceId, ref))
      .get();
    if (!target || target.epoch !== row.epoch) return false;
    const covered = this.#covered(tx.db, spaceId, target);
    if (target.covered !== covered)
      tx.db.update(targets).set({ covered }).where(byInput(spaceId, ref)).run();
    if (!covered) {
      // A result ahead of replay does not cover its older target.
      return (
        row.phase === 'catching-up' && row.processed < readLogHead(tx.db).head
      );
    }
    if (row.phase === 'catching-up') {
      const building = activeSpaces(tx.db).find(
        (space) => space.id === spaceId && space.status === 'building',
      );
      if (building) return this.#tail(tx, building, row, jobId);
    }
    return false;
  }

  #uncovered(db: ReadDatabase, row: RebuildRow): boolean {
    return !!db
      .select({ id: targets.id })
      .from(targets)
      .where(
        and(
          eq(targets.spaceId, row.spaceId),
          eq(targets.epoch, row.epoch),
          eq(targets.covered, false),
        ),
      )
      .limit(1)
      .get();
  }

  step(tx: DatabaseTransaction, spaceId: string): boolean {
    const space = activeSpaces(tx.db).find(
      (s) => s.id === spaceId && s.status === 'building',
    );
    if (!space) return false;
    let row = this.get(tx.db, spaceId) ?? this.#start(tx, spaceId);
    if (row.processed + 1 < readLogHead(tx.db).oldestRetained)
      row = this.#start(tx, spaceId, row);
    if (row.phase === 'enumerating') return this.#enumerate(tx, row);
    if (row.phase === 'reconciling') {
      const stored = tx.db
        .select()
        .from(entries)
        .where(
          and(
            eq(entries.spaceId, spaceId),
            row.sweep === null ? undefined : gt(entries.entryId, row.sweep),
          ),
        )
        .orderBy(asc(entries.entryId))
        .limit(this.options.pageSize)
        .all();
      for (const entry of stored) {
        const target = tx.db
          .select()
          .from(targets)
          .where(byInput(spaceId, entry))
          .get();
        if (!target || target.epoch !== row.epoch)
          this.storage.remove(tx.db, spaceId, entry);
      }
      if (stored.length === this.options.pageSize) {
        this.#save(tx, { ...row, sweep: stored.at(-1)!.entryId });
        return true;
      }
      const old = tx.db
        .select()
        .from(targets)
        .where(and(eq(targets.spaceId, spaceId), lt(targets.epoch, row.epoch)))
        .limit(this.options.pageSize)
        .all();
      for (const item of old)
        tx.db.delete(targets).where(byInput(spaceId, item)).run();
      if (old.length === this.options.pageSize) return true;
      row = { ...row, phase: 'catching-up', sweep: null };
      this.#save(tx, row);
    }
    return this.#tail(tx, space, row);
  }

  #enumerate(tx: DatabaseTransaction, row: RebuildRow): boolean {
    const [index, cursor] =
      row.page === null
        ? ([0, null] as const)
        : (JSON.parse(row.page) as [number, string | null]);
    const kind = embeddingKinds[index];
    if (!kind) {
      this.#save(tx, { ...row, phase: 'reconciling', page: null });
      return true;
    }
    const provider = this.storage.inputs.forKind(kind);
    const result = provider?.page(
      tx.db,
      row.baseline,
      cursor,
      this.options.pageSize,
    ) ?? { inputs: [], next: null };
    if ('unavailable' in result) {
      if (row.baseline === readLogHead(tx.db).head) return false;
      this.#start(tx, row.spaceId, row);
      return true;
    }
    if (
      result.inputs.length > this.options.pageSize ||
      (result.next !== null &&
        (result.next === cursor || result.next.length > 4096))
    )
      throw new Error('Invalid embedding snapshot page');
    for (const item of result.inputs) {
      const ref = inputIdentity.parse(item);
      if (ref.kind !== kind) throw new Error('Invalid embedding snapshot kind');
      this.#target(tx, row, ref);
    }
    this.#save(tx, {
      ...row,
      page: JSON.stringify(
        result.next === null ? [index + 1, null] : [index, result.next],
      ),
    });
    return true;
  }

  #tail(
    tx: DatabaseTransaction,
    space: Space,
    row: RebuildRow,
    exceptRunningId?: number,
  ): boolean {
    const { head, oldestRetained } = readLogHead(tx.db);
    if (row.processed + 1 < oldestRetained) {
      this.#start(tx, space.id, row);
      return true;
    }
    const changes = readLogPage(
      tx.db,
      row.processed,
      this.options.replayBudget,
    );
    let used = 0;
    for (const change of changes) {
      if (used++ >= this.options.replayBudget) break;
      const registered = this.storage.inputs.change(change.kind);
      if (registered) {
        const ref = inputRef.parse({
          kind: registered.kind,
          id: change.subjectId,
        });
        const version = registered.remove
          ? null
          : this.storage.inputs
              .forKind(ref.kind)!
              .versionAt(tx.db, ref.id, change.position);
        if (version === 'unavailable') {
          this.#start(tx, space.id, row);
          return true;
        }
        if (version === null) {
          tx.db.delete(targets).where(byInput(space.id, ref)).run();
          const current = this.storage.inputs.read(tx.db, ref);
          if (current.status !== 'permitted')
            this.storage.remove(tx.db, space.id, ref);
          else {
            // A later re-add can already have published. Preserve it for its own replay.
            const existing = this.storage.get(tx.db, space.id, ref);
            if (existing && existing.version !== current.version)
              this.storage.remove(tx.db, space.id, ref);
          }
        } else this.#target(tx, row, inputIdentity.parse({ ...ref, version }));
      } else if (change.kind === materialChanged) {
        const remaining = this.options.replayBudget - used + 1;
        const affected = supportedEntries(
          tx.db,
          change.subjectId,
          row.replay,
          remaining + 1,
          space.id,
        );
        for (const entry of affected.slice(0, remaining)) {
          if (!this.storage.eligible(tx.db, entry)) {
            this.storage.remove(tx.db, space.id, entry);
            const current = this.storage.inputs.read(tx.db, entry);
            if (current.status !== 'permitted') {
              tx.db.delete(targets).where(byInput(space.id, entry)).run();
            } else {
              tx.db
                .update(targets)
                .set({ covered: false })
                .where(byInput(space.id, entry))
                .run();
              this.queue(tx, space.id, entry, exceptRunningId);
            }
          }
        }
        if (affected.length > remaining) {
          this.#save(tx, { ...row, replay: affected[remaining - 1]!.entryId });
          return true;
        }
        used += Math.max(0, affected.length - 1);
      }
      row = { ...row, processed: change.position, replay: null };
    }
    this.#save(tx, row);
    if (row.processed !== head || row.replay !== null) return true;

    // Coverage (including empty entries) is independent of model readiness.
    // Replacing the serving space still requires a usable vector route.
    if (
      !this.storage.vectorEnabled ||
      !selectEmbeddingRevision(tx.db, space.id)
    )
      return false;
    if (this.#uncovered(tx.db, row)) {
      // Enumeration may have settled the empty inputs before the model
      // became usable. Resume the uncovered ledger without rebaselining.
      for (const target of tx.db
        .select()
        .from(targets)
        .where(
          and(
            eq(targets.spaceId, row.spaceId),
            eq(targets.epoch, row.epoch),
            eq(targets.covered, false),
          ),
        )
        .orderBy(targets.kind, targets.id)
        .limit(this.options.pageSize)
        .all())
        this.queue(tx, space.id, target, exceptRunningId);
      return false;
    }
    this.options.log?.('fence-check');
    const serving = activeSpaces(tx.db).find(
      ({ status }) => status === 'serving',
    );
    const record = (id: string, status: 'serving' | 'retired') =>
      tx.recordChange({
        kind: 'embedding-space.changed',
        subjectKind: 'embedding-space',
        subjectId: id,
        data: { spaceId: id, status },
      });
    if (serving) {
      tx.db
        .update(embeddingSpaces)
        .set({
          status: 'retired',
          cleanupAfterMs: this.options.now() + this.options.cleanupMs,
        })
        .where(eq(embeddingSpaces.id, serving.id))
        .run();
      record(serving.id, 'retired');
    }
    tx.db
      .update(embeddingSpaces)
      .set({ status: 'serving' })
      .where(eq(embeddingSpaces.id, space.id))
      .run();
    // Keep targets for bounded terminal cleanup; the immutable registry is retained.
    record(space.id, 'serving');
    this.options.log?.('promotion');
    return false;
  }

  cleanup(tx: DatabaseTransaction, spaceId: string): boolean {
    const terminal = tx.db
      .select()
      .from(embeddingSpaces)
      .where(
        and(
          eq(embeddingSpaces.id, spaceId),
          lte(embeddingSpaces.cleanupAfterMs, this.options.now()),
          sql`${embeddingSpaces.status} IN ('retired','discarded')`,
        ),
      )
      .get();
    if (!terminal) return false;
    if (
      !this.storage.vectorEnabled &&
      tx.db
        .select()
        .from(entries)
        .where(and(eq(entries.spaceId, spaceId), eq(entries.hasVector, true)))
        .limit(1)
        .get()
    )
      return false;
    const stored = tx.db
      .select()
      .from(entries)
      .where(eq(entries.spaceId, spaceId))
      .limit(this.options.pageSize)
      .all();
    for (const entry of stored) this.storage.remove(tx.db, spaceId, entry);
    if (stored.length) return true;
    const remaining = tx.db
      .select()
      .from(targets)
      .where(eq(targets.spaceId, spaceId))
      .limit(this.options.pageSize)
      .all();
    for (const target of remaining)
      tx.db.delete(targets).where(byInput(spaceId, target)).run();
    if (remaining.length) return true;
    // Without the extension SQLite cannot open even an empty vec0 table.
    if (!this.storage.vectorEnabled) return false;
    this.storage.drop(tx.db, spaceId);
    tx.db.delete(rebuilds).where(eq(rebuilds.spaceId, spaceId)).run();
    tx.db
      .update(embeddingSpaces)
      .set({ cleanupAfterMs: null })
      .where(eq(embeddingSpaces.id, spaceId))
      .run();
    this.options.log?.('cleanup');
    return false;
  }
}
