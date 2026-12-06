import type { ReadDatabase } from '@accomplice/store';
import { compareKey } from '../units/partition.js';
import { normalizedOperations } from './operation-parts.js';
import {
  affectedPlaces,
  apply,
  changesPastEligibility,
  currentReplayReader,
  growthSince,
  planCache,
  projectionAuthority,
  projectionCache,
  readAt,
  replayBase,
  restore,
  RowIndex,
  storeBasis,
  type Facts,
  type Operation,
  type PlannedReplay,
  type Row,
} from './replay.js';
import type { VisibleFact } from './facts.js';
import {
  type ReplayBuild,
  type ReplayCursor,
  type ReplayRecord,
} from './replay-store.js';

import {
  changes,
  loadRows,
  retirements,
  type Change,
} from './replay-workspace.js';

const servingLane = -1;
const initialHistoricalLane = 0;
type CursorState = {
  lane: number;
  through: number;
  offset: number;
  forceServing: boolean;
  seed?: true;
  incremental?: true;
};
const startState: CursorState = {
  lane: initialHistoricalLane,
  through: 0,
  offset: 0,
  forceServing: false,
};

export function reducerCursor(build: ReplayBuild): CursorState {
  return build.after ? (JSON.parse(build.after) as CursorState) : startState;
}

type Step = {
  records: ReplayRecord[];
  finish: ReplayCursor;
  partial: ReplayCursor;
};
const topology = ({ delta }: Operation) =>
  !!(
    delta.facts ||
    delta.tuning ||
    delta.opened ||
    delta.modelCuts ||
    delta.withdrawnCuts ||
    delta.closed
  );

/** Plan one logical operation or phase boundary. Before-and-after draft
 * versions coexist while a large operation's output is partially committed. */
export function createStagedReducer(db: ReadDatabase, build: ReplayBuild) {
  const { viewer, basePosition, target } = build;
  const base = replayBase(db, viewer);
  const checkpoint = base.checkpoint();
  const legacy =
    (!!checkpoint?.basis && 'gates' in checkpoint.basis) ||
    !!checkpoint?.rows.some((row) => !row.mergeOrigins) ||
    basePosition !== base.position;
  const original =
    checkpoint?.rows.map((row) => ({ ...row, explanations: [] })) ?? [];
  const before = projectionCache(db, viewer);
  const permissionSnapshot = projectionAuthority(db, viewer);
  const facts = new Map<string, { through: number; state: Facts }>();
  const indexes = new Map<number, { through: number; rows: RowIndex }>();

  function factsAt(
    snapshot: ReadDatabase,
    kind: string,
    through: number,
    basis: boolean,
  ) {
    let prior = facts.get(kind);
    if (!prior || prior.through > through) {
      const warm = basis && checkpoint?.basis && base.position <= through;
      prior = {
        through: warm ? base.position : 0,
        state: restore(warm ? checkpoint?.basis : null),
      };
      facts.set(kind, prior);
    }
    for (const operation of normalizedOperations(
      snapshot,
      prior.through,
      through,
    ))
      apply(prior.state, operation.delta, viewer);
    prior.through = through;
    return prior.state;
  }

  function index(
    snapshot: ReadDatabase,
    lane: number,
    through: number,
    state: Facts,
    initial: readonly Row[],
  ) {
    const prior = indexes.get(lane);
    if (prior?.through === through) return prior.rows;
    const rows = new RowIndex(
      loadRows(snapshot, build, lane, through, initial),
      state,
    );
    indexes.set(lane, { through, rows });
    return rows;
  }

  function reduce(
    snapshot: ReadDatabase,
    lane: number,
    through: number,
    operation: Operation,
    kind: string,
    state: Facts,
    authority: Facts,
    readable: (fact: VisibleFact) => boolean,
    initial: readonly Row[],
  ): Change {
    const affected = affectedPlaces(state, operation.delta);
    const rows = index(snapshot, lane, through, state, initial);
    apply(state, operation.delta, viewer);
    facts.get(kind)!.through = operation.sequence;
    const edit = affected.size
      ? rows.update(state, authority, operation, viewer, readable, affected)
      : { before: [], after: [] };
    indexes.set(lane, { through: operation.sequence, rows });
    return edit;
  }

  function step(snapshot: ReadDatabase, active: ReplayBuild): Step {
    const state = reducerCursor(active);
    const move = (
      phase: ReplayCursor['phase'],
      substep: string,
      cursor: CursorState,
      fields: Partial<
        Pick<ReplayCursor, 'completed' | 'operation' | 'historicalCutoff'>
      > = {},
    ): ReplayCursor => ({
      phase,
      substep,
      after: JSON.stringify({ ...cursor, offset: 0 }),
      completed: active.completed,
      operation: active.operation,
      historicalCutoff: active.historicalCutoff,
      ...fields,
    });
    const records = (
      items: ReplayRecord[],
      finish: ReplayCursor,
      operation: number | null,
    ): Step => ({
      records: items,
      finish,
      partial: {
        phase: active.phase,
        completed: active.completed,
        historicalCutoff: active.historicalCutoff,
        operation,
        substep: active.substep || 'outer-operation',
        after: JSON.stringify(state),
      },
    });
    const go = (finish: ReplayCursor) => records([], finish, active.operation);
    const next = (after: number, end: number) => {
      const result = normalizedOperations(snapshot, after, end).next();
      return result.done ? undefined : result.value;
    };
    const initial = state.lane === initialHistoricalLane ? original : [];
    if (active.phase === 'scan') {
      if (!active.substep && basePosition && legacy)
        return go(
          move(
            'historical-prefix',
            'hydrate-lineage',
            { ...state, through: 0, seed: true, forceServing: true },
            { operation: basePosition, historicalCutoff: basePosition },
          ),
        );
      const operation = next(active.completed, target);
      if (!operation) {
        const incremental =
          !state.forceServing &&
          base.generation?.permission === permissionSnapshot.permission &&
          base.generation.position === basePosition &&
          base.staged?.authority === build.authority &&
          !!checkpoint?.basis;
        return go(
          move(
            'reduce',
            incremental ? 'serving-suffix' : 'serving-prefix',
            {
              ...state,
              through: incremental ? basePosition : 0,
              ...(incremental && { incremental: true }),
            },
            { operation: null, historicalCutoff: target },
          ),
        );
      }
      const current = factsAt(snapshot, 'outer', active.completed, true);
      const eligibility = changesPastEligibility(current, operation.delta);
      if (
        eligibility ||
        operation.delta.access?.some((access) => access.viewer === viewer)
      )
        return go(
          move(
            'historical-prefix',
            'eligibility-prefix',
            {
              ...state,
              through: 0,
              forceServing: state.forceServing || eligibility,
            },
            {
              operation: operation.sequence,
              historicalCutoff: operation.sequence,
            },
          ),
        );
      const edit = reduce(
        snapshot,
        state.lane,
        active.completed,
        operation,
        'outer',
        current,
        current,
        (fact) => readAt(current, fact),
        initial,
      );
      return records(
        [
          ...changes(state.lane, operation.sequence, edit),
          ...retirements(operation.sequence, edit),
        ],
        move('scan', 'outer-scan', state, {
          completed: operation.sequence,
          operation: null,
        }),
        operation.sequence,
      );
    }
    if (active.phase === 'historical-prefix') {
      const cutoff = active.historicalCutoff!;
      const operation = next(state.through, cutoff);
      if (!operation)
        return go(
          move(
            'retire',
            state.seed ? 'hydrate-lineage' : 'eligibility-retirements',
            state,
          ),
        );
      const kind = 'historical:' + cutoff;
      const current = factsAt(snapshot, kind, state.through, false);
      const authority = factsAt(snapshot, 'historical-authority', cutoff, true);
      const edit = topology(operation)
        ? reduce(
            snapshot,
            cutoff,
            state.through,
            operation,
            kind,
            current,
            authority,
            (fact) => readAt(authority, fact),
            [],
          )
        : { before: [], after: [] };
      return records(
        changes(cutoff, operation.sequence, edit),
        move('historical-prefix', active.substep, {
          ...state,
          through: operation.sequence,
        }),
        cutoff,
      );
    }
    if (active.phase === 'retire') {
      const cutoff = active.historicalCutoff!;
      const items = state.seed
        ? []
        : retirements(cutoff, {
            before: index(
              snapshot,
              state.lane,
              active.completed,
              factsAt(snapshot, 'outer', active.completed, true),
              initial,
            ).all(),
            after: index(
              snapshot,
              cutoff,
              cutoff,
              factsAt(snapshot, 'historical:' + cutoff, cutoff, false),
              [],
            ).all(),
          });
      if (state.lane) {
        indexes.delete(state.lane);
        facts.delete('historical:' + state.lane);
      }
      return records(
        items,
        move(
          'scan',
          'outer-scan',
          {
            lane: cutoff,
            through: 0,
            offset: 0,
            forceServing: state.forceServing,
          },
          { completed: cutoff, operation: null, historicalCutoff: null },
        ),
        cutoff,
      );
    }
    if (active.phase === 'reduce') {
      const operation = next(state.through, target);
      if (!operation)
        return go(
          move('stage', 'placement-output', state, {
            operation: null,
            historicalCutoff: null,
          }),
        );
      const kind = 'serving-input';
      const current = factsAt(
        snapshot,
        kind,
        state.through,
        !!state.incremental,
      );
      const authority = factsAt(snapshot, 'outer', target, true);
      const edit =
        state.incremental || topology(operation)
          ? reduce(
              snapshot,
              servingLane,
              state.through,
              operation,
              kind,
              current,
              authority,
              currentReplayReader(
                snapshot,
                projectionAuthority(snapshot, viewer),
              ),
              state.incremental ? before : [],
            )
          : { before: [], after: [] };
      return records(
        changes(servingLane, operation.sequence, edit),
        move('reduce', active.substep, {
          ...state,
          through: operation.sequence,
        }),
        operation.sequence,
      );
    }
    throw new Error('Unexpected replay reducer phase');
  }

  function plan(
    snapshot: ReadDatabase,
    active: ReplayBuild,
    notify: boolean,
  ): PlannedReplay {
    const cursor = reducerCursor(active);
    const state = factsAt(snapshot, 'outer', target, true);
    const rows = index(
      snapshot,
      servingLane,
      target,
      state,
      cursor.incremental ? before : [],
    ).all();
    const historical = index(
      snapshot,
      cursor.lane,
      target,
      state,
      cursor.lane === initialHistoricalLane ? original : [],
    ).all();
    // Stable ordinals across replacement readers, independent of Map insertion order.
    rows.sort((a, b) => compareKey(a.id, b.id));
    historical.sort((a, b) => compareKey(a.id, b.id));
    const imported: string[] = [];
    if (notify)
      for (const { kind, delta } of normalizedOperations(
        snapshot,
        basePosition,
        target,
      ))
        if (kind !== 'placement' && delta.imported)
          for (const { id } of delta.facts ?? []) imported.push(id);
    const growth = notify
      ? growthSince(
          snapshot,
          base.generation?.position ?? 0,
          target,
          state,
          before,
          rows,
        )
      : [];
    return {
      viewer,
      rows,
      checkpoint: {
        viewer,
        position: target,
        basis: storeBasis(state),
        rows: historical.map(({ id, born, members, mergeOrigins }) => ({
          id,
          born,
          members,
          mergeOrigins: Object.fromEntries(
            Object.entries(mergeOrigins ?? {}).sort(([a], [b]) =>
              compareKey(a, b),
            ),
          ),
        })),
      },
      projection: {
        position: target,
        permission: projectionAuthority(snapshot, viewer).permission,
        edits: planCache(before, rows, imported, growth),
      },
    };
  }
  return { step, plan };
}
