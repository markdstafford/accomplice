import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { blocked, type Jobs } from '@accomplice/jobs';
import type { Properties } from '@accomplice/properties';
import { slackLiveState, slackModelOpen } from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  binding,
  fences,
  idle,
  item,
  payload,
  retry,
  row,
  work,
} from './context.js';
import { sourceHold } from './fidelity/recovery.js';
import { lifecycleRows } from './schema/lifecycle.js';
import { firstEvidenceTiming } from './tuning.js';

const epoch = z.int().nonnegative();
const windowSchema = z
  .strictObject({
    phase: z.enum(['initial', 'extended', 'timeout-ready']),
    startedAt: epoch,
    deadline: epoch,
    gateGeneration: epoch,
    accessGeneration: epoch,
  })
  .refine(({ startedAt, deadline, phase }) => {
    const duration = deadline - startedAt;
    if (phase === 'initial') return duration === firstEvidenceTiming.initialMs;
    if (phase === 'extended') return duration === firstEvidenceTiming.maximumMs;
    return (
      duration === firstEvidenceTiming.initialMs ||
      duration === firstEvidenceTiming.maximumMs
    );
  });
const schema = z.union([
  z.strictObject({ phase: z.literal('released') }),
  windowSchema,
]);
export type EvidenceGate = z.infer<typeof schema>;
type Window = z.infer<typeof windowSchema>;
const timer = 'lifecycle.first-evidence-deadline';
const dependency = (address: string) => 'lifecycle.first-evidence:' + address;

function read(db: ReadDatabase, address: string) {
  return schema.nullable().parse(fences(db, address)?.evidenceGate ?? null);
}

function save(tx: DatabaseTransaction, address: string, gate: EvidenceGate) {
  const evidenceGate = schema.parse(gate);
  tx.db
    .insert(lifecycleRows)
    .values({ address, topology: 0, evidenceGate })
    .onConflictDoUpdate({
      target: lifecycleRows.address,
      set: { evidenceGate },
    })
    .run();
}

export class FirstEvidenceGate {
  constructor(
    database: ApplicationDatabase,
    private jobs: Jobs,
    private properties: Properties,
    private now: () => number,
    private outstanding: (tx: DatabaseTransaction, address: string) => boolean,
  ) {
    jobs.defineJobType({
      type: timer,
      payload: payload.extend({ topology: epoch }),
      keyFor: ({ address }) => work(timer, address).key,
      priorityClass: 'normal',
      debounceMs: 0,
      maxWaitMs: 0,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { address, topology }) => {
        const hold = database.read((db) => {
          const live = binding(db);
          return live &&
            row(db, live.viewer, address) &&
            (fences(db, address)?.topology ?? 0) === topology &&
            !slackModelOpen(db, live.sourceId) &&
            read(db, address)?.phase !== 'released'
            ? sourceHold(live.sourceId)
            : undefined;
        });
        if (hold) return blocked(hold);
        job.commitIfCurrent(idle, (tx) => {
          const live = binding(tx.db);
          if (
            !live ||
            !row(tx.db, live.viewer, address) ||
            (fences(tx.db, address)?.topology ?? 0) !== topology
          )
            return;
          const gate = read(tx.db, address);
          if (
            !gate ||
            gate.phase === 'released' ||
            gate.phase === 'timeout-ready'
          )
            return;
          if (!this.#sameWindow(tx.db, live.sourceId, gate)) {
            // Only the next eligible evidence handler starts a fresh window.
            this.jobs.unblock(tx, dependency(address));
            return;
          }
          if (this.now() < gate.deadline) return;
          if (
            gate.phase === 'initial' &&
            this.now() < gate.startedAt + firstEvidenceTiming.maximumMs &&
            this.outstanding(tx, address)
          ) {
            const extended = {
              ...gate,
              phase: 'extended',
              deadline: gate.startedAt + firstEvidenceTiming.maximumMs,
            } as const;
            save(tx, address, extended);
            this.#schedule(tx, address, topology, extended.deadline);
          } else {
            save(tx, address, { ...gate, phase: 'timeout-ready' });
            this.jobs.unblock(tx, dependency(address));
          }
        });
      },
    });
  }

  #generation(db: ReadDatabase, sourceId: string) {
    return {
      gateGeneration: this.properties.sourceGateGeneration(db, sourceId),
      accessGeneration:
        db
          .select({ generation: slackLiveState.accessGeneration })
          .from(slackLiveState)
          .where(eq(slackLiveState.sourceId, sourceId))
          .get()?.generation ?? 0,
    };
  }

  #sameWindow(db: ReadDatabase, sourceId: string, gate: Window) {
    const current = this.#generation(db, sourceId);
    return (
      gate.gateGeneration === current.gateGeneration &&
      gate.accessGeneration === current.accessGeneration
    );
  }

  #schedule(
    tx: DatabaseTransaction,
    address: string,
    topology: number,
    deadline: number,
  ) {
    const obligation = work(timer, address);
    this.jobs.replaceDeadline(
      tx,
      { ...obligation, payload: { address, topology } },
      deadline,
    );
  }

  release(tx: DatabaseTransaction, address: string) {
    if (read(tx.db, address)?.phase === 'released') return;
    save(tx, address, { phase: 'released' });
    this.jobs.retireUnclaimed(tx, work(timer, address).key);
    this.jobs.unblock(tx, dependency(address));
  }

  retire(tx: DatabaseTransaction, address: string) {
    this.jobs.retireUnclaimed(tx, work(timer, address).key);
  }

  reshape(tx: DatabaseTransaction, address: string) {
    // The old timer belongs to a different topology. A waiting handler will
    // schedule against the new topology without moving the window's deadline.
    const gate = read(tx.db, address);
    if (gate && gate.phase !== 'released') {
      this.retire(tx, address);
      this.jobs.unblock(tx, dependency(address));
    }
  }

  admit(
    tx: DatabaseTransaction,
    address: string,
    sourceId: string,
    acceptedEvidence: boolean,
  ) {
    let gate = read(tx.db, address);
    if (gate?.phase === 'released') return { kind: 'released' } as const;
    const outcome = this.properties.readValue(tx, item(address), 'outcome');
    if (acceptedEvidence || (outcome.state !== 'pending' && !outcome.stale)) {
      this.release(tx, address);
      return { kind: 'released' } as const;
    }
    if (!gate || !this.#sameWindow(tx.db, sourceId, gate)) {
      const startedAt = this.now();
      gate = {
        phase: 'initial',
        startedAt,
        deadline: startedAt + firstEvidenceTiming.initialMs,
        ...this.#generation(tx.db, sourceId),
      };
      save(tx, address, gate);
    }
    if (gate.phase === 'timeout-ready')
      return { kind: 'timeout', gate } as const;
    this.#schedule(
      tx,
      address,
      fences(tx.db, address)?.topology ?? 0,
      gate.deadline,
    );
    return { kind: 'held', reason: dependency(address) } as const;
  }

  timeoutIntact(
    db: ReadDatabase,
    address: string,
    sourceId: string,
    captured: Window,
  ) {
    const gate = read(db, address);
    return (
      gate?.phase === 'released' ||
      (gate?.phase === 'timeout-ready' &&
        gate.startedAt === captured.startedAt &&
        gate.deadline === captured.deadline &&
        this.#sameWindow(db, sourceId, gate) &&
        gate.gateGeneration === captured.gateGeneration &&
        gate.accessGeneration === captured.accessGeneration)
    );
  }
}
