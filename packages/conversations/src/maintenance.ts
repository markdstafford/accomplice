import { and, eq, sql } from 'drizzle-orm';
import type { Jobs } from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  sourceMessages,
  sourceEvidence,
  sourcePlaceAccess,
  slackLiveState,
} from '@accomplice/sources';
import { z } from 'zod';
import { groupingFact } from './identity/proof.js';
import { recordOperation } from './identity/storage.js';
import {
  conversationMaintenance,
  conversationNeighborhoods,
} from './schema/conversations.js';
import { readTuning } from './tuning.js';
import { place } from './units/placement.js';
import { placeKey } from './units/partition.js';

const task = 'conversations.reflow';
const key = 'slack';
const guards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};
const payload = z.strictObject({ revision: z.int().nonnegative() });

export class Maintenance {
  constructor(
    private db: ApplicationDatabase,
    private config: ConfigurationStore,
    private jobs: Jobs,
    private now: () => number,
    private invalidate: (
      tx: DatabaseTransaction,
      dependencies: string[],
    ) => void,
    private dirty: (tx: DatabaseTransaction) => void,
    private unitsChanged?: (tx: DatabaseTransaction, ids: string[]) => void,
    private seedComplete?: (tx: DatabaseTransaction) => void,
  ) {
    jobs.defineJobType({
      type: task,
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 0,
      maxWaitMs: 0,
      payload,
      handler: (ctx, input) => {
        ctx.commitIfCurrent(guards, (tx) => {
          this.#step(tx, input.revision);
        });
      },
    });
    jobs.registerRecovery((tx) => {
      const existing = this.state(tx.db);
      if (existing && !existing.complete) this.#enqueue(tx, existing.revision);
    });
  }

  state(db: ReadDatabase) {
    return db
      .select()
      .from(conversationMaintenance)
      .where(eq(conversationMaintenance.key, key))
      .get();
  }

  initialize(): void {
    this.db.transaction((tx) => {
      if (this.state(tx.db)) return;
      this.#reset(tx, 0);
      const gates = tx.db
        .select()
        .from(slackLiveState)
        .all()
        .map((row) => ({
          sourceId: row.sourceId,
          held: row.held,
          validFrom: row.opening === null ? null : row.confirmed,
          validUntil:
            row.opening === null || row.confirmed === null
              ? null
              : row.confirmed + 20_000,
        }));
      const access = tx.db
        .select()
        .from(sourcePlaceAccess)
        .all()
        .map((row) => ({
          key: placeKey({ sourceId: row.sourceId, placeId: row.place }),
          viewer: row.viewer,
          visible: row.visible,
        }));
      const proofs = tx.db
        .select()
        .from(sourceEvidence)
        .where(eq(sourceEvidence.current, true))
        .all()
        .flatMap((record) => groupingFact(record) ?? []);
      if (access.length || gates.length || proofs.length)
        recordOperation(tx, 'visibility', 'seed-baseline', this.now(), [], {
          access,
          gates,
          proofs,
        });
      if (
        !tx.db
          .select({ id: sourceMessages.id })
          .from(sourceMessages)
          .limit(1)
          .get()
      )
        tx.db
          .update(conversationMaintenance)
          .set({ complete: true, seeded: true, seedFinished: this.now() })
          .where(eq(conversationMaintenance.key, key))
          .run();
      else this.#enqueue(tx, 0);
    });
  }

  #reset(tx: DatabaseTransaction, revision: number): void {
    const previous = this.state(tx.db);
    const row = {
      key,
      revision,
      cursorSource: '',
      cursorPlace: '',
      complete: false,
      seeded: previous?.seeded ?? false,
      seedStarted: previous?.seedStarted ?? this.now(),
      seedFinished: previous?.seedFinished ?? null,
    };
    tx.db
      .insert(conversationMaintenance)
      .values(row)
      .onConflictDoUpdate({ target: conversationMaintenance.key, set: row })
      .run();
  }

  #enqueue(tx: DatabaseTransaction, revision: number): void {
    this.jobs.enqueue(tx, {
      type: task,
      key: `${task}:${revision}`,
      payload: { revision },
    });
  }

  reflow(tx: DatabaseTransaction): void {
    const current = this.state(tx.db);
    const revision = (current?.revision ?? 0) + 1;
    this.#reset(tx, revision);
    this.#enqueue(tx, revision);
    recordOperation(tx, 'visibility', 'tuning-changed', this.now(), [], {});
  }

  place(
    tx: DatabaseTransaction,
    source: string,
    neighborhood: string,
    changed?: string,
  ): void {
    const state = this.state(tx.db);
    const revision = state?.revision ?? 0;
    const tuning = readTuning(this.config, tx.db);
    if (
      changed &&
      !state?.seeded &&
      !tx.db
        .select({ id: conversationNeighborhoods.placeId })
        .from(conversationNeighborhoods)
        .where(
          and(
            eq(conversationNeighborhoods.sourceId, source),
            eq(conversationNeighborhoods.placeId, neighborhood),
          ),
        )
        .get()
    ) {
      // Establish the legacy slice before applying the touched accepted
      // message, but commit both with the source write.
      place(
        tx,
        source,
        neighborhood,
        tuning,
        revision,
        this.now(),
        this.invalidate,
        undefined,
        changed,
        this.unitsChanged,
      );
    }
    if (
      place(
        tx,
        source,
        neighborhood,
        tuning,
        revision,
        this.now(),
        this.invalidate,
        changed,
        undefined,
        this.unitsChanged,
      )
    )
      this.dirty(tx);
  }

  #step(tx: DatabaseTransaction, revision: number): void {
    const current = this.state(tx.db);
    if (!current || current.revision !== revision || current.complete) return;
    // Walk the indexed source/place key, not an offset into concurrently
    // arriving messages. Live writes behind this cursor place themselves.
    const next = tx.db
      .selectDistinct({
        sourceId: sourceMessages.sourceId,
        placeId: sourceMessages.placeId,
      })
      .from(sourceMessages)
      .where(
        sql`(${sourceMessages.sourceId}, ${sourceMessages.placeId}) > (${current.cursorSource}, ${current.cursorPlace})`,
      )
      .orderBy(sourceMessages.sourceId, sourceMessages.placeId)
      .limit(1)
      .get();
    if (next) {
      const placed = tx.db
        .select()
        .from(conversationNeighborhoods)
        .where(
          and(
            eq(conversationNeighborhoods.sourceId, next.sourceId),
            eq(conversationNeighborhoods.placeId, next.placeId),
          ),
        )
        .get();
      if (!placed || placed.revision < revision)
        this.place(tx, next.sourceId, next.placeId);
      tx.db
        .update(conversationMaintenance)
        .set({ cursorSource: next.sourceId, cursorPlace: next.placeId })
        .where(eq(conversationMaintenance.key, key))
        .run();
      this.#enqueue(tx, revision);
    } else {
      tx.db
        .update(conversationMaintenance)
        .set({
          complete: true,
          seeded: true,
          seedFinished: current.seedFinished ?? this.now(),
        })
        .where(eq(conversationMaintenance.key, key))
        .run();
      this.dirty(tx);
      this.seedComplete?.(tx);
    }
  }
}
