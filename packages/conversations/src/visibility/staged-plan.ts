import type { ReadDatabase } from '@accomplice/store';
import { sourceMessages } from '@accomplice/sources';
import { eq } from 'drizzle-orm';
import { packReplayState, readReplayState } from './replay-state.js';
import {
  replayBuildCurrent,
  replayStepRecords,
  viewerHead,
  type ReplayBuild,
  type ReplayCursor,
  type ReplayRecord,
} from './replay-store.js';
import type { PlannedReplay } from './replay.js';
import { createStagedReducer, reducerCursor } from './staged-reducer.js';

export type ReplayStageRequest = { build: ReplayBuild; notify: boolean };
export type ReplayStagePage = {
  work: { record: ReplayRecord; next: ReplayCursor }[];
  empty?: ReplayCursor;
};
export type ReplayStagePlanner = (
  request: ReplayStageRequest,
  signal: AbortSignal,
) => Promise<ReplayStagePage | undefined>;

type Step = ReturnType<ReturnType<typeof createStagedReducer>['step']>;

export function createReplayStageReader() {
  let cache:
    | {
        id: number;
        reducer: ReturnType<typeof createStagedReducer>;
        pending?: { key: string; step: Step };
      }
    | undefined;
  return (
    db: ReadDatabase,
    { build, notify }: ReplayStageRequest,
  ): ReplayStagePage | undefined => {
    if (!replayBuildCurrent(db, build)) return;
    if (cache?.id !== build.id)
      cache = { id: build.id, reducer: createStagedReducer(db, build) };
    const state = reducerCursor(build);
    const after = state.offset;
    const key = JSON.stringify([
      build.phase,
      build.completed,
      build.historicalCutoff,
      state.lane,
      state.through,
    ]);
    if (cache.pending?.key !== key) {
      let step: Step;
      if (build.phase === 'stage') {
        const plan = cache.reducer.plan(db, build, notify);
        step = {
          records: [...stageReplayRecords(db, plan)],
          partial: {
            phase: build.phase,
            completed: build.completed,
            operation: build.operation,
            historicalCutoff: build.historicalCutoff,
            substep: build.substep,
            after: build.after,
          },
          finish: {
            phase: 'ready',
            completed: build.target,
            operation: null,
            historicalCutoff: null,
            substep: '',
            after: '',
          },
        };
      } else {
        step = cache.reducer.step(db, build);
      }
      cache.pending = { key, step };
    }
    const { records, finish, partial } = cache.pending.step;
    if (!Number.isSafeInteger(after) || after < 0 || after > records.length)
      throw new Error('Invalid replay output cursor');
    const page = records.slice(after, after + replayStepRecords);
    // Writer measures its own CPU and may stop before the end of this page.
    // Persist the ordinal after the last record actually installed.
    return {
      work: page.map((record, i) => ({
        record,
        next:
          after + i + 1 === records.length
            ? finish
            : {
                ...partial,
                after: JSON.stringify({ ...state, offset: after + i + 1 }),
              },
      })),
      ...(!page.length && { empty: finish }),
    };
  };
}

/**
 * Translate a reducer result outside the publication permit. The storage
 * turns apply individual rows/members, not a serialized plan or whole basis.
 * Keep this adapter separate from replay order/identity decisions.
 */
export function* stageReplayRecords(
  db: ReadDatabase,
  plan: PlannedReplay,
): Generator<ReplayRecord> {
  const { viewer, projection, checkpoint } = plan;
  if (checkpoint?.basis) {
    const base = viewerHead(db, viewer);
    const known = new Map(
      base?.serving
        ? Array.from(
            readReplayState(db, viewer, base.serving, base.origin),
            (row) => [JSON.stringify([row.kind, row.key]), row] as const,
          )
        : [],
    );
    for (const row of packReplayState({
      ...checkpoint,
      basis: checkpoint.basis,
    })) {
      const key = JSON.stringify([row.kind, row.key]);
      const prior = known.get(key);
      known.delete(key);
      if (!prior || JSON.stringify(prior) !== JSON.stringify(row))
        yield { kind: 'fact', row };
    }
    for (const removed of known.values())
      yield { kind: 'fact', row: { ...removed, removed: true } };
  }
  for (const { position, row } of plan.freezes ?? [])
    for (const messageId of row.members)
      yield {
        kind: 'retirement',
        row: { address: row.id, sequence: position, messageId },
      };

  if (!projection) return;
  yield {
    kind: 'fact',
    row: {
      kind: 'checkpoint',
      key: 'permission',
      value: projection.permission,
    },
  };
  const { position, edits } = projection;
  const replacement = new Map(
    edits.changed.flatMap((row) =>
      row.members.map((messageId) => [messageId, row.id] as const),
    ),
  );
  const facts = new Map(
    (checkpoint?.basis?.messages ?? []).map((fact) => [fact.id, fact]),
  );
  for (const { id, born } of edits.retired)
    yield {
      kind: 'row',
      row: { address: id, born, explanations: [], removed: true },
    };
  for (const old of edits.existing.values())
    for (const [ordinal, messageId] of old.members.entries()) {
      if (replacement.has(messageId)) continue;
      const place = facts.get(messageId);
      yield {
        kind: 'member',
        row: {
          messageId,
          address: old.id,
          ordinal,
          mergeOrigin: null,
          removed: true,
          sourceId: place?.sourceId ?? '',
          placeId: place?.placeId ?? '',
        },
      };
    }
  // Origins can change without the row's membership changing.
  const originChanges = new Set(
    edits.origins.map(({ messageId }) => messageId),
  );
  const changed = new Set(edits.changed.map(({ id }) => id));
  for (const row of plan.rows) {
    const replace = changed.has(row.id);
    if (replace)
      yield {
        kind: 'row',
        row: {
          address: row.id,
          born: row.born,
          explanations: row.explanations,
        },
      };
    for (const [ordinal, messageId] of row.members.entries()) {
      if (!replace && !originChanges.has(messageId)) continue;
      const place =
        facts.get(messageId) ??
        db
          .select({
            sourceId: sourceMessages.sourceId,
            placeId: sourceMessages.placeId,
          })
          .from(sourceMessages)
          .where(eq(sourceMessages.id, messageId))
          .get();
      if (!place) throw new Error('Staged member has no checkpoint fact');
      yield {
        kind: 'member',
        row: {
          messageId,
          address: row.id,
          ordinal,
          mergeOrigin: row.mergeOrigins?.[messageId] ?? null,
          sourceId: place.sourceId,
          placeId: place.placeId,
        },
      };
    }
  }
  // Transfer identities before retiring their former rows. Scope/growth
  // reconciliation for an address follows all incoming transfers.
  for (const transfer of edits.transfers)
    yield {
      kind: 'transition',
      row: {
        consumer: 'structure',
        address: transfer.to,
        kind: 'transfer',
        key: '0:' + transfer.messageId,
        sequence: position,
        members: [
          transfer.messageId,
          transfer.from,
          transfer.mergeOrigin ?? '',
          String(!!transfer.fullRetirement),
        ],
      },
    };
  const touched = new Set(edits.changed.map(({ id }) => id));
  const owner = new Map(
    plan.rows.flatMap((row) => row.members.map((id) => [id, row.id] as const)),
  );
  for (const id of edits.imported) {
    const address = owner.get(id);
    if (address) touched.add(address);
  }
  for (const { address, messageId, parents } of edits.growth)
    for (const parent of parents)
      yield {
        kind: 'transition',
        row: {
          consumer: 'growth',
          address,
          kind: 'growth',
          key: JSON.stringify([messageId, parent]),
          sequence: position,
          members: [messageId, parent],
        },
      };
  for (const address of touched)
    yield {
      kind: 'transition',
      row: {
        consumer: 'structure',
        address,
        kind: 'placement',
        key: '2:' + address,
        sequence: position,
        members: edits.reshaped.has(address) ? [address] : [],
      },
    };
  for (const { id: address } of edits.retired)
    yield {
      kind: 'transition',
      row: {
        consumer: 'structure',
        address,
        kind: 'retirement',
        key: '1:' + address,
        sequence: position,
        members: [],
      },
    };
}
