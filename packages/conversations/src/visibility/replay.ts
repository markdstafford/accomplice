import { createHash } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, lte, sql } from 'drizzle-orm';
import {
  readLogHead,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import type { JobContext } from '@accomplice/jobs';
import { setImmediate } from 'node:timers/promises';
import { readSlackSource, sourcePlaceAccess } from '@accomplice/sources';
import {
  Components,
  continueIdentitySteps,
  type Identity,
} from '../identity/components.js';
import { connectEdgeSteps } from '../identity/grouping.js';
import {
  readMaterialEvidence,
  PropertyAccessError,
} from '@accomplice/properties';
import { messageIdOf, messageRef } from '../identity/proof.js';
import type { Operation } from '../identity/storage.js';
import {
  conversationAddressMembers,
  conversationAddresses,
  conversationHistory,
  conversationReplay,
  conversationProjectionGeneration,
} from '../schema/conversations.js';
import {
  compareSource,
  partitionSteps,
  ticks,
  placeKey,
  type Neighborhood,
} from '../units/partition.js';
import { structuralPartsSteps, retainCuts } from '../units/boundaries.js';
import { complete } from '../units/steps.js';
import type {
  Delta,
  Edge,
  MessageFact,
  ModelCut,
  ReplayBasis,
  SupportFact,
  VisibleFact,
} from './facts.js';

import {
  applyProjectionBatches,
  cacheProjection,
  growthSince,
  observe,
  prepareProjectionBatches,
  projectionCache,
  projectionDiff,
  writeGeneration,
  type ProjectionChanges,
} from './projection.js';
export type {
  ProjectionChanges,
  VisibleGrowth,
  VisibleRowTransfer,
} from './projection.js';

export interface Facts {
  messages: Map<string, MessageFact>;
  proofs: Map<string, SupportFact>;
  byPlace: Map<string, Set<string>>;
  neighborhoods: Map<string, Neighborhood>;
  edges: Map<string, Edge>;
  cuts: Map<string, ModelCut>;
  proofRefs: Set<string>;
  access: Map<string, boolean>;
}
export type Row = Identity & {
  members: string[];
  explanations: Edge['proof'];
  mergeOrigins?: Record<string, string>;
};

// Replay inputs contain source IDs and versions, never source content.
const empty = (): Facts => ({
  messages: new Map(),
  byPlace: new Map(),
  proofs: new Map(),
  neighborhoods: new Map(),
  edges: new Map(),
  cuts: new Map(),
  proofRefs: new Set(),
  access: new Map(),
});
function apply(state: Facts, delta: Delta, viewer: string): void {
  complete(applySteps(state, delta, viewer, false));
}

function* applySteps(
  state: Facts,
  delta: Delta,
  viewer: string,
  paced: boolean,
): Generator<void> {
  let work = 0;
  for (const m of delta.facts ?? []) {
    const prior = state.messages.get(m.id);
    const key = placeKey(m);
    if (prior && placeKey(prior) !== key)
      state.byPlace.get(placeKey(prior))?.delete(m.id);
    state.messages.set(m.id, m);
    const ids = state.byPlace.get(key) ?? new Set<string>();
    ids.add(m.id);
    state.byPlace.set(key, ids);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const proof of delta.proofs ?? []) {
    state.proofs.set(proof.ref, proof);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const ref of delta.removedProofs ?? []) {
    state.proofs.delete(ref);
    if (paced && (++work & 127) === 0) yield;
  }
  if (delta.tuning)
    state.neighborhoods.set(delta.tuning.key, delta.tuning.value);
  function* proofRefs(proof: Edge['proof']) {
    for (const bundle of proof)
      for (const ref of bundle) {
        state.proofRefs.add(ref.materialRef);
        if (paced && (++work & 127) === 0) yield;
      }
  }
  for (const edge of delta.opened ?? []) {
    state.edges.set(edge.id, edge);
    yield* proofRefs(edge.proof);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const cut of delta.modelCuts ?? []) {
    state.cuts.set(cut.id, cut);
    yield* proofRefs(cut.proof);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const id of delta.withdrawnCuts ?? []) {
    state.cuts.delete(id);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const edge of delta.closed ?? []) {
    state.edges.delete(edge);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const access of delta.access ?? []) {
    if (access.viewer === viewer) state.access.set(access.key, access.visible);
    if (paced && (++work & 127) === 0) yield;
  }
}

function restore(basis: ReplayBasis | null | undefined): Facts {
  const state = empty();
  if (!basis) return state;
  apply(
    state,
    {
      facts: basis.messages,
      proofs: basis.proofs,
      opened: basis.edges,
      ...(basis.modelCuts && { modelCuts: basis.modelCuts }),
    },
    '',
  );
  state.neighborhoods = new Map(basis.neighborhoods);
  state.access = new Map(basis.access);
  state.proofRefs = new Set(basis.proofRefs);
  return state;
}

function storeBasis(state: Facts): ReplayBasis {
  return {
    messages: [...state.messages.values()],
    proofs: [...state.proofs.values()],
    neighborhoods: [...state.neighborhoods],
    edges: [...state.edges.values()],
    modelCuts: [...state.cuts.values()],
    proofRefs: [...state.proofRefs],
    access: [...state.access],
  };
}

function changesPastEligibility(state: Facts, delta: Delta): boolean {
  return (
    !!delta.withdrawnCuts?.length ||
    delta.modelCuts?.some((cut) => state.cuts.has(cut.id)) === true ||
    delta.proofs?.some(
      (fact) =>
        state.proofRefs.has(fact.ref) &&
        state.proofs.get(fact.ref)?.version !== fact.version,
    ) === true ||
    delta.removedProofs?.some((ref) => state.proofRefs.has(ref)) === true ||
    delta.facts?.some((fact) => {
      const old = state.messages.get(fact.id);
      return (
        !!old &&
        ((old.deletion === 'inferred') !== (fact.deletion === 'inferred') ||
          (state.proofRefs.has(messageRef(fact.id)) &&
            (old.version !== fact.version || old.deletion !== fact.deletion)))
      );
    }) === true
  );
}

type ReplayOperation = Pick<Operation, 'id' | 'sequence' | 'kind' | 'delta'>;

function birth(viewer: string, operation: ReplayOperation, anchor: string) {
  return {
    id: createHash('sha256')
      .update(JSON.stringify([viewer, operation.id, anchor]))
      .digest('base64url'),
    born: operation.sequence,
  };
}

function* nextRowSteps(
  previous: Row[],
  state: Facts,
  authority: Facts,
  operation: ReplayOperation,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
  affected: Set<string>,
  proofCurrent: (ref: string) => boolean,
  paced: boolean,
): Generator<void, Row[]> {
  let work = 0;
  const visible = new Map<string, MessageFact>();
  const byPlace = new Map<string, MessageFact[]>();
  for (const key of affected) {
    for (const id of state.byPlace.get(key) ?? []) {
      const current = authority.messages.get(id);
      if (current && readable(current)) {
        const fact = state.messages.get(id)!;
        visible.set(id, fact);
        let facts = byPlace.get(key);
        if (!facts) byPlace.set(key, (facts = []));
        facts.push(fact);
      }
      if (paced && (++work & 127) === 0) yield;
    }
    if (paced && (++work & 127) === 0) yield;
  }
  if (!visible.size) return [];
  const graph = new Components();
  function* admit(proof: Edge['proof']): Generator<void, Edge['proof']> {
    const admitted: Edge['proof'] = [];
    for (const bundle of proof) {
      let complete = true;
      for (const { materialRef, observedVersion, accessEpoch } of bundle) {
        if (paced && (++work & 127) === 0) yield;
        const id = messageIdOf(materialRef);
        const fact = id
          ? authority.messages.get(id)
          : authority.proofs.get(materialRef);
        if (
          !fact ||
          fact.deletion !== 'none' ||
          fact.version !== observedVersion ||
          ('accessEpoch' in fact && fact.accessEpoch !== accessEpoch) ||
          !proofCurrent(materialRef) ||
          ('viewer' in fact && fact.viewer !== viewer) ||
          !readable(fact)
        ) {
          complete = false;
          break;
        }
      }
      if (complete) admitted.push(bundle);
      if (paced && (++work & 127) === 0) yield;
    }
    return admitted;
  }
  const admittedCuts = new Set<string>();
  for (const id of state.cuts.keys()) {
    const active = authority.cuts.get(id);
    if (active && (yield* admit(active.proof)).length) admittedCuts.add(id);
    if (paced && (++work & 127) === 0) yield;
  }
  const parts = new Map<string, string | null>();
  for (const [id, fact] of visible) {
    if (fact.part === null) {
      if (paced && (++work & 127) === 0) yield;
      continue;
    }
    const value = retainCuts(fact.part, (key) => {
      const i = key.lastIndexOf(':');
      return i < 0 || admittedCuts.has(key.slice(0, i));
    });
    parts.set(id, value);
    if (paced && (fact.part.length >= 1024 || (++work & 127) === 0)) yield;
  }
  const part = (id: string) => parts.get(id) ?? null;
  for (const [key, facts] of byPlace) {
    const tuning = state.neighborhoods.get(key);
    if (!tuning) continue;
    for (const unit of yield* partitionSteps(facts, tuning, paced))
      for (const members of yield* structuralPartsSteps(
        unit,
        (m) => part(m.id),
        paced,
      )) {
        for (let i = 1; i < members.length; i++) {
          const first = members[0]!.id;
          const next = members[i]!.id;
          if (paced) yield* graph.joinSteps(first, next);
          else graph.join(first, next);
          if (paced && (++work & 127) === 0) yield;
        }
        if (paced && (++work & 127) === 0) yield;
      }
  }
  const applied: { anchor: string; proof: Edge['proof'] }[] = [];
  for (const edge of state.edges.values()) {
    const proof = yield* admit(edge.proof);
    if (proof.length) {
      const anchor = yield* connectEdgeSteps(graph, edge, visible, part, paced);
      if (anchor) applied.push({ anchor, proof });
    }
    if (paced && (++work & 127) === 0) yield;
  }
  const before = new Map<string, Row>();
  for (const row of previous)
    for (const id of row.members) {
      before.set(id, row);
      if (paced && (++work & 127) === 0) yield;
    }
  const groupMap = new Map<string, string[]>();
  for (const id of visible.keys()) {
    const root = paced ? yield* graph.rootSteps(id) : graph.root(id);
    let ids = groupMap.get(root);
    if (!ids) groupMap.set(root, (ids = []));
    ids.push(id);
    if (paced && (++work & 127) === 0) yield;
  }
  const groups: string[][] = [];
  for (const group of groupMap.values()) {
    groups.push(group);
    if (paced && (++work & 127) === 0) yield;
  }
  const explanations = new Map<string, Edge['proof']>();
  for (const { anchor, proof } of applied) {
    const root = paced ? yield* graph.rootSteps(anchor) : graph.root(anchor);
    let bundles = explanations.get(root);
    if (!bundles) explanations.set(root, (bundles = []));
    for (const bundle of proof) {
      bundles.push(bundle);
      if (paced && (++work & 127) === 0) yield;
    }
  }
  const rows: Row[] = [];
  for (const { id, born, members } of yield* continueIdentitySteps(
    before,
    groups,
    visible,
    (anchor) => birth(viewer, operation, anchor),
    paced,
  )) {
    let merged = false;
    if (operation.kind === 'merge') {
      let first: string | undefined;
      for (const member of members) {
        const old = before.get(member)?.id;
        if (first !== undefined && old !== undefined && first !== old) {
          merged = true;
          break;
        }
        first ??= old;
        if (paced && (++work & 127) === 0) yield;
      }
    }
    const mergeOrigins: Record<string, string> = {};
    for (const member of members) {
      const old = before.get(member);
      const origin =
        merged && old && old.id !== id
          ? operation.id
          : old?.mergeOrigins?.[member];
      if (origin) mergeOrigins[member] = origin;
      if (paced && (++work & 127) === 0) yield;
    }
    const root = paced
      ? yield* graph.rootSteps(members[0]!)
      : graph.root(members[0]!);
    rows.push({
      id,
      born,
      members,
      mergeOrigins,
      explanations: explanations.get(root) ?? [],
    });
    if (paced && (++work & 127) === 0) yield;
  }
  return rows;
}

function readAt(state: Facts, fact: VisibleFact): boolean {
  return (
    fact.deletion !== 'inferred' &&
    (fact.placeId === null ||
      state.access.get(
        placeKey({ sourceId: fact.sourceId, placeId: fact.placeId }),
      ) === true)
  );
}

/** A dirty structural slice expands across both pre- and post-operation
 * edge endpoints, never from a shared redirect or a saved address. */
function affectedPlaces(state: Facts, delta: Delta) {
  return complete(affectedPlaceSteps(state, delta, false));
}

function* affectedPlaceSteps(
  state: Facts,
  delta: Delta,
  paced: boolean,
): Generator<void, Set<string>> {
  let work = 0;
  const places = new Set<string>();
  for (const fact of delta.facts ?? []) {
    places.add(placeKey(fact));
    if (paced && (++work & 127) === 0) yield;
  }
  // Preserve the ordering of new-place seeds before old-place seeds.
  for (const fact of delta.facts ?? []) {
    const old = state.messages.get(fact.id);
    if (old) places.add(placeKey(old));
    if (paced && (++work & 127) === 0) yield;
  }
  if (delta.tuning) places.add(delta.tuning.key);
  function* include(cohort: readonly string[]) {
    for (const id of cohort) {
      const m = state.messages.get(id);
      if (m) places.add(placeKey(m));
      if (paced && (++work & 127) === 0) yield;
    }
    if (paced && (++work & 127) === 0) yield;
  }
  for (const cut of delta.modelCuts ?? []) yield* include(cut.cohort);
  for (const id of delta.withdrawnCuts ?? [])
    yield* include(state.cuts.get(id)?.cohort ?? []);
  const changed = new Set<string>();
  for (const edge of delta.opened ?? []) {
    changed.add(edge.id);
    if (paced && (++work & 127) === 0) yield;
  }
  for (const id of delta.closed ?? []) {
    changed.add(id);
    if (paced && (++work & 127) === 0) yield;
  }
  if (!places.size && !changed.size) return places;
  const edges: Set<string>[] = [];
  for (const collection of [
    state.edges.values(),
    (delta.opened ?? []).values(),
  ]) {
    for (const edge of collection) {
      const endpoints = new Set<string>();
      for (const side of [edge.left, edge.right])
        for (const id of side) {
          const fact = state.messages.get(id);
          if (fact) endpoints.add(placeKey(fact));
          if (paced && (++work & 127) === 0) yield;
        }
      edges.push(endpoints);
      if (changed.has(edge.id))
        for (const place of endpoints) {
          places.add(place);
          if (paced && (++work & 127) === 0) yield;
        }
      if (paced && (++work & 127) === 0) yield;
    }
  }
  let size: number;
  do {
    size = places.size;
    for (const endpoints of edges) {
      if (paced && (++work & 127) === 0) yield;
      let touches = false;
      for (const place of endpoints) {
        if (places.has(place)) {
          touches = true;
          break;
        }
        if (paced && (++work & 127) === 0) yield;
      }
      if (touches)
        for (const place of endpoints) {
          places.add(place);
          if (paced && (++work & 127) === 0) yield;
        }
    }
  } while (places.size !== size);
  return places;
}

class RowIndex {
  readonly #rows = new Map<string, Row>();
  readonly #placeRows = new Map<string, Set<string>>();
  readonly #rowPlaces = new Map<string, Set<string>>();
  constructor(rows: Row[], state: Facts) {
    for (const row of rows) this.addSimple(row, state);
  }
  all(): Row[] {
    return [...this.values()];
  }
  values() {
    return this.#rows.values();
  }
  *#add(row: Row, state: Facts, paced: boolean): Generator<void> {
    this.#rows.set(row.id, row);
    const places = new Set<string>();
    let work = 0;
    for (const id of row.members) {
      places.add(placeKey(state.messages.get(id)!));
      if (paced && (++work & 127) === 0) yield;
    }
    this.#rowPlaces.set(row.id, places);
    for (const place of places) {
      const rows = this.#placeRows.get(place) ?? new Set<string>();
      rows.add(row.id);
      this.#placeRows.set(place, rows);
      if (paced && (++work & 127) === 0) yield;
    }
  }
  addSimple(row: Row, state: Facts) {
    complete(this.#add(row, state, false));
  }
  update(
    state: Facts,
    authority: Facts,
    operation: ReplayOperation,
    viewer: string,
    readable: (fact: VisibleFact) => boolean,
    affected: Set<string>,
  ): { before: Row[]; after: Row[] } {
    return complete(
      this.updateSteps(
        state,
        authority,
        operation,
        viewer,
        readable,
        affected,
        () => true,
        false,
      ),
    );
  }
  *updateSteps(
    state: Facts,
    authority: Facts,
    operation: ReplayOperation,
    viewer: string,
    readable: (fact: VisibleFact) => boolean,
    affected: Set<string>,
    proofCurrent: (ref: string) => boolean,
    paced: boolean,
  ): Generator<void, { before: Row[]; after: Row[] }> {
    const ids = new Set<string>();
    let work = 0;
    for (const key of affected) {
      for (const id of this.#placeRows.get(key) ?? []) {
        ids.add(id);
        if (paced && (++work & 127) === 0) yield;
      }
      if (paced && (++work & 127) === 0) yield;
    }
    const before: Row[] = [];
    for (const id of ids) {
      before.push(this.#rows.get(id)!);
      if (paced && (++work & 127) === 0) yield;
    }
    const after = yield* nextRowSteps(
      before,
      state,
      authority,
      operation,
      viewer,
      readable,
      affected,
      proofCurrent,
      paced,
    );
    for (const id of ids) {
      this.#rows.delete(id);
      for (const place of this.#rowPlaces.get(id) ?? []) {
        this.#placeRows.get(place)?.delete(id);
        if (paced && (++work & 127) === 0) yield;
      }
      this.#rowPlaces.delete(id);
      if (paced && (++work & 127) === 0) yield;
    }
    for (const row of after) {
      yield* this.#add(row, state, paced);
      if (paced && (++work & 127) === 0) yield;
    }
    return { before, after };
  }
}

function replayOperation(
  current: Facts,
  rows: RowIndex,
  op: ReplayOperation,
  authority: Facts,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
) {
  if (
    !op.delta.facts &&
    !op.delta.tuning &&
    !op.delta.opened &&
    !op.delta.modelCuts &&
    !op.delta.withdrawnCuts &&
    !op.delta.closed
  )
    return;
  const affected = affectedPlaces(current, op.delta);
  apply(current, op.delta, viewer);
  rows.update(current, authority, op, viewer, readable, affected);
}

function replay(
  history: Operation[],
  authority: Facts,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
): RowIndex {
  const current = empty();
  const rows = new RowIndex([], current);
  for (const op of history)
    replayOperation(current, rows, op, authority, viewer, readable);
  return rows;
}

type GapBand = { from: bigint; until: bigint | undefined };
function runGap(tuning: Neighborhood) {
  return tuning.kind === 'dm' || tuning.kind === 'group-dm'
    ? tuning.dmSegmentGapMs
    : tuning.runGapMs;
}

/** All adjacent non-thread pairs must take the same side of the gap test.
 * For a fixed set of structural facts under final authority, this interval
 * proves that a tuning-only event changes no unit and cannot change a birth. */
function* stableGapBand(
  state: Facts,
  authority: Facts,
  key: string,
  tuning: Neighborhood,
  readable: (fact: VisibleFact) => boolean,
): Generator<void, GapBand> {
  const facts: MessageFact[] = [];
  let work = 0;
  for (const id of state.byPlace.get(key) ?? []) {
    const final = authority.messages.get(id);
    if (final && readable(final)) facts.push(state.messages.get(id)!);
    if ((++work & 127) === 0) yield;
  }
  const band: GapBand = { from: 0n, until: undefined };
  yield* partitionSteps(facts, tuning, true, (distance, threshold) => {
    if (distance <= threshold) {
      if (distance > band.from) band.from = distance;
    } else if (band.until === undefined || distance < band.until) {
      band.until = distance;
    }
  });
  return band;
}

/** Apply the serving recurrence to a closed, ordered routing slice. The
 * caller supplies the final authority (including witness-only side facts). */
export function* replayBrowseSlice(
  history: Iterable<ReplayOperation>,
  viewer: string,
  sideFacts: ReadonlyMap<string, VisibleFact>,
  readable: (fact: VisibleFact) => boolean,
  proofCurrent: (ref: string) => boolean,
): Generator<void, Iterable<Row>> {
  const authority = empty();
  const current = empty();
  const rows = new RowIndex([], current);
  for (const operation of history) {
    yield* applySteps(authority, operation.delta, viewer, true);
    yield;
  }
  // Witness-only messages gate edges, but must never enter the structural
  // timeline. In particular, do not add their places to byPlace.
  for (const [ref, fact] of sideFacts) {
    if ('ref' in fact) authority.proofs.set(ref, fact);
    else if (!authority.messages.has(fact.id))
      authority.messages.set(fact.id, fact);
    yield;
  }
  // A monotone append to uncut top-level runs changes only the tail.
  // Keep the full recurrence when partition or graph effects are possible.
  const tails = new Map<string, { fact: MessageFact; row: Row }>();
  const complex = new Set<string>();
  const stableGaps = new Map<string, GapBand>();
  for (const operation of history) {
    const { delta } = operation;
    for (const input of delta.facts ?? []) {
      stableGaps.delete(placeKey(input));
      const prior = current.messages.get(input.id);
      if (prior) stableGaps.delete(placeKey(prior));
      yield;
    }
    if (
      operation.kind === 'placement' &&
      delta.tuning &&
      !delta.facts?.length &&
      !delta.opened?.length &&
      !delta.closed?.length &&
      !delta.modelCuts?.length &&
      !delta.withdrawnCuts?.length
    ) {
      const { key, value } = delta.tuning;
      const previous = current.neighborhoods.get(key);
      if (previous && previous.kind === value.kind) {
        let band = stableGaps.get(key);
        if (!band) {
          band = yield* stableGapBand(
            current,
            authority,
            key,
            previous,
            readable,
          );
          stableGaps.set(key, band);
        }
        const gap = BigInt(runGap(value)) * 1_000_000_000n;
        if (
          gap >= band.from &&
          (band.until === undefined || gap < band.until)
        ) {
          yield* applySteps(current, delta, viewer, true);
          yield;
          continue;
        }
      }
    }
    if (delta.tuning) stableGaps.delete(delta.tuning.key);
    const fact = delta.facts?.length === 1 ? delta.facts[0] : undefined;
    const key = fact && placeKey(fact);
    const tail = key === undefined ? undefined : tails.get(key);
    const tuning =
      key === undefined
        ? undefined
        : (delta.tuning?.value ?? current.neighborhoods.get(key));
    const prior = fact && current.messages.get(fact.id);
    const structural =
      delta.tuning ||
      delta.opened?.length ||
      delta.closed?.length ||
      delta.modelCuts?.length ||
      delta.withdrawnCuts?.length;
    if (
      prior &&
      fact &&
      !structural &&
      prior.sourceId === fact.sourceId &&
      prior.placeId === fact.placeId &&
      prior.timestamp === fact.timestamp &&
      prior.identifier === fact.identifier &&
      prior.parentId === fact.parentId &&
      prior.part === fact.part
    ) {
      yield* applySteps(current, delta, viewer, true);
    } else if (
      fact &&
      key !== undefined &&
      tuning &&
      !prior &&
      (!structural ||
        (delta.tuning?.key === key &&
          !current.byPlace.has(key) &&
          !delta.opened?.length &&
          !delta.closed?.length &&
          !delta.modelCuts?.length &&
          !delta.withdrawnCuts?.length)) &&
      !current.edges.size &&
      !current.cuts.size &&
      !complex.has(key) &&
      fact.parentId === null &&
      fact.part === null &&
      (!tail || compareSource(tail.fact, fact) <= 0)
    ) {
      yield* applySteps(current, delta, viewer, true);
      const final = authority.messages.get(fact.id);
      if (final && readable(final)) {
        const gap = runGap(tuning);
        let row: Row;
        if (
          tail &&
          tuning.kind &&
          ticks(fact.timestamp) - ticks(tail.fact.timestamp) <=
            BigInt(gap) * 1_000_000_000n
        ) {
          row = tail.row;
          row.members.push(fact.id);
        } else {
          row = {
            ...birth(viewer, operation, fact.id),
            members: [fact.id],
            explanations: [],
          };
          rows.addSimple(row, current);
        }
        tails.set(key, { fact, row });
      }
    } else {
      const affected = yield* affectedPlaceSteps(current, delta, true);
      for (const place of affected) {
        complex.add(place);
        tails.delete(place);
        yield;
      }
      yield* applySteps(current, delta, viewer, true);
      if (affected.size)
        yield* rows.updateSteps(
          current,
          authority,
          operation,
          viewer,
          readable,
          affected,
          proofCurrent,
          true,
        );
    }
    yield;
  }
  return rows.values();
}

function advanceProjection(
  suffix: Operation[],
  current: Facts,
  before: Row[],
  authority: Facts,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
): Row[] | undefined {
  const rows = new RowIndex(before, current);
  for (const op of suffix) {
    // A withdrawn proof or a message becoming unreadable can change earlier
    // addresses. Re-evaluate those inputs in the exceptional full replay.
    if (changesPastEligibility(current, op.delta)) return undefined;
    const affected = affectedPlaces(current, op.delta);
    apply(current, op.delta, viewer);
    if (affected.size)
      rows.update(current, authority, op, viewer, readable, affected);
  }
  return rows.all();
}

function freeze(
  tx: DatabaseTransaction,
  viewer: string,
  position: number,
  retired: Row,
): void {
  tx.db
    .insert(conversationAddresses)
    .values({ viewer, address: retired.id, retired: position })
    .onConflictDoUpdate({
      target: [conversationAddresses.viewer, conversationAddresses.address],
      set: { retired: position },
    })
    .run();
  for (const messageId of retired.members)
    tx.db
      .insert(conversationAddressMembers)
      .values({ viewer, address: retired.id, position, messageId })
      .run();
}

function currentSupport(db: ReadDatabase, fact: SupportFact) {
  if (fact.ref.startsWith('source-evidence:') && !fact.metadata) return true;
  try {
    const current = readMaterialEvidence(db, fact.ref, false, true);
    return (
      current.observedVersion === fact.version &&
      (fact.accessEpoch === undefined ||
        current.accessEpoch === fact.accessEpoch)
    );
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
    return false;
  }
}

export function projectionPosition(db: ReadDatabase, viewer: string): number {
  return (
    db
      .select({ position: conversationProjectionGeneration.position })
      .from(conversationProjectionGeneration)
      .where(eq(conversationProjectionGeneration.viewer, viewer))
      .get()?.position ?? 0
  );
}
export function projectionLedgerHead(db: ReadDatabase): number {
  return (
    db
      .select({ position: conversationHistory.sequence })
      .from(conversationHistory)
      .orderBy(desc(conversationHistory.sequence))
      .limit(1)
      .get()?.position ?? 0
  );
}

function storedAccess(db: ReadDatabase, viewer: string) {
  const source = readSlackSource(db);
  const connected =
    source?.status === 'connected' && !source.health.accessIssue;
  const places = connected
    ? db
        .select({
          sourceId: sourcePlaceAccess.sourceId,
          placeId: sourcePlaceAccess.place,
          visible: sourcePlaceAccess.visible,
          epoch: sourcePlaceAccess.epoch,
        })
        .from(sourcePlaceAccess)
        .where(
          and(
            eq(sourcePlaceAccess.sourceId, source.id),
            eq(sourcePlaceAccess.viewer, viewer),
          ),
        )
        .orderBy(sourcePlaceAccess.place)
        .all()
    : [];
  const access = new Map(
    places.map((place) => [placeKey(place), place.visible]),
  );
  const permission = digest([
    'stored-permissions-merge-origins-v1',
    connected,
    ...access,
  ]);
  return {
    access,
    permission,
    sourceId: connected ? source.id : undefined,
    bindingFence: () =>
      digest(
        connected
          ? [
              source.id,
              source.createdAt,
              source.identity.workspaceId,
              source.identity.slackUserId,
              places.map(({ epoch }) => epoch),
              permission,
            ]
          : [false],
      ),
  };
}

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function currentReader(
  access: ReturnType<typeof storedAccess>,
  supported: (fact: SupportFact) => boolean,
) {
  return (fact: VisibleFact) =>
    (!('ref' in fact) || !fact.ref.startsWith('source-message:')) &&
    fact.sourceId === access.sourceId &&
    fact.deletion !== 'inferred' &&
    (fact.placeId === null ||
      access.access.get(
        placeKey({ sourceId: fact.sourceId, placeId: fact.placeId }),
      ) === true) &&
    (!('ref' in fact) || supported(fact));
}

export type Retirement = { sequence: number; row: Row };
type CommittedBasis = {
  viewer: string;
  position: number;
  basis: ReplayBasis;
  rows: HistoricalRows;
};
type HistoricalRows = NonNullable<
  (typeof conversationReplay.$inferSelect)['rows']
>;
type Generation = Omit<
  typeof conversationProjectionGeneration.$inferSelect,
  'viewer'
>;
type RebuildInput = {
  viewer: string;
  base: number;
  generation: Generation | null;
  target: number;
  observedHead: number;
  binding: string;
};
type RebuildStart = {
  kind: 'rebuild';
  input: RebuildInput;
  basis?: ReplayBasis;
  rows: Row[];
  hydrateRows: boolean;
};
type ProjectionPlan =
  | { kind: 'cached'; rows: Row[] }
  | {
      kind: 'publish';
      next: CommittedBasis | undefined;
      retirements: Retirement[];
      rows: Row[];
      serving?: {
        head: number;
        permission: string;
        previous: number;
        suffix: Operation[];
        state: Facts;
      };
    };

function readGeneration(db: ReadDatabase, viewer: string): Generation | null {
  return (
    db
      .select({
        position: conversationProjectionGeneration.position,
        permission: conversationProjectionGeneration.permission,
      })
      .from(conversationProjectionGeneration)
      .where(eq(conversationProjectionGeneration.viewer, viewer))
      .get() ?? null
  );
}

function replayPosition(db: ReadDatabase, viewer: string) {
  return (
    db
      .select({ position: conversationReplay.position })
      .from(conversationReplay)
      .where(eq(conversationReplay.viewer, viewer))
      .get()?.position ?? 0
  );
}

function servingRows(
  db: ReadDatabase,
  viewer: string,
  head: number,
  position: number,
  { permission, sourceId }: ReturnType<typeof storedAccess>,
  generation: Generation | null,
) {
  if (position !== head) return;
  if (!sourceId) return [];
  if (generation?.position === head && generation.permission === permission)
    return projectionCache(db, viewer);
}

/** Only admit the published serving generation for the current inputs. */
export function settledProjection(db: ReadDatabase, viewer: string) {
  return servingRows(
    db,
    viewer,
    projectionLedgerHead(db),
    replayPosition(db, viewer),
    storedAccess(db, viewer),
    readGeneration(db, viewer),
  );
}

export function prepareProject(
  db: ReadDatabase,
  viewer: string,
  pageSize?: number,
  stepped = false,
): ProjectionPlan | RebuildStart {
  const observedHead = projectionLedgerHead(db);
  let head = observedHead;
  const access = storedAccess(db, viewer);
  const { permission, sourceId } = access;
  const generation = readGeneration(db, viewer);
  const checkpointKey = eq(conversationReplay.viewer, viewer);
  const position = replayPosition(db, viewer);
  const cached = servingRows(db, viewer, head, position, access, generation);
  if (cached) return { kind: 'cached', rows: cached };

  const checkpoint = db
    .select({ basis: conversationReplay.basis, rows: conversationReplay.rows })
    .from(conversationReplay)
    .where(checkpointKey)
    .get();
  // Older checkpoints could have retired rows during a temporary hold. The
  // permission cache key above changes with this replay policy.
  const legacyBasis = !!checkpoint?.basis && 'gates' in checkpoint.basis;
  const legacyOrigins = !!checkpoint?.rows.some((row) => !row.mergeOrigins);
  let prefix: Operation[] | undefined;
  const readPrefix = () =>
    (prefix ??=
      position === 0
        ? []
        : db
            .select()
            .from(conversationHistory)
            .where(lte(conversationHistory.sequence, position))
            .orderBy(conversationHistory.sequence)
            .all());
  const suffixQuery = db
    .select()
    .from(conversationHistory)
    .where(gt(conversationHistory.sequence, position))
    .orderBy(conversationHistory.sequence);
  const suffix =
    pageSize === undefined
      ? suffixQuery.all()
      : suffixQuery.limit(pageSize).all();
  if (pageSize !== undefined) head = suffix.at(-1)?.sequence ?? position;
  const projectedAtCheckpoint =
    checkpoint?.rows.map((row) => ({ ...row, explanations: [] })) ?? [];
  const needsServingPrefix =
    generation?.permission !== permission ||
    generation.position !== position ||
    !checkpoint?.basis;
  const rebuild = (): RebuildStart => ({
    kind: 'rebuild',
    input: {
      viewer,
      base: position,
      generation,
      target: head,
      observedHead,
      binding: access.bindingFence(),
    },
    ...(checkpoint?.basis && { basis: checkpoint.basis }),
    rows: projectedAtCheckpoint,
    hydrateRows: legacyBasis || legacyOrigins,
  });
  if (
    stepped &&
    position > 0 &&
    (!checkpoint?.basis ||
      legacyBasis ||
      legacyOrigins ||
      (sourceId && needsServingPrefix))
  )
    return rebuild();

  const state = restore(checkpoint?.basis);
  if (!checkpoint?.basis) {
    // One-time hydration of a checkpoint written before the basis was stored.
    for (const operation of readPrefix()) apply(state, operation.delta, viewer);
  }
  const admitted = (fact: VisibleFact) => readAt(state, fact);
  const retirements: Retirement[] = [];
  let projected =
    legacyBasis || legacyOrigins
      ? replay(readPrefix(), state, viewer, admitted)
      : new RowIndex(projectedAtCheckpoint, state);
  const through = (count: number) => [
    ...readPrefix(),
    ...suffix.slice(0, count),
  ];
  const chunkStarted = process.threadCpuUsage();
  for (const [index, operation] of suffix.entries()) {
    if (pageSize !== undefined && index > 0) {
      const elapsed = process.threadCpuUsage(chunkStarted);
      if (elapsed.user + elapsed.system > 20_000) {
        suffix.splice(index);
        head = suffix.at(-1)!.sequence;
        break;
      }
    }
    const { delta } = operation;
    const accessTransition = delta.access?.some((row) => row.viewer === viewer);
    const eligibilityTransition = changesPastEligibility(state, delta);
    if (stepped && position > 0 && (accessTransition || eligibilityTransition))
      return rebuild();
    const affected = affectedPlaces(state, delta);
    apply(state, delta, viewer);
    if (!accessTransition && !eligibilityTransition && !affected.size) continue;
    let transition: { before: Row[]; after: Row[] };
    if (accessTransition || eligibilityTransition) {
      const before = projected.all();
      projected = replay(through(index + 1), state, viewer, admitted);
      transition = { before, after: projected.all() };
    } else {
      transition = projected.update(
        state,
        state,
        operation,
        viewer,
        admitted,
        affected,
      );
    }
    const active = new Set(transition.after.map((row) => row.id));
    for (const row of transition.before)
      if (!active.has(row.id))
        retirements.push({ sequence: operation.sequence, row });
  }
  const next =
    !checkpoint?.basis || legacyBasis || legacyOrigins || position !== head
      ? {
          viewer,
          position: head,
          rows: historicalRows(projected),
          basis: storeBasis(state),
        }
      : undefined;
  // Preserve the last cohort across a binding loss; it is never readable
  // until permissions are restored and the projection is reconciled.
  if (!sourceId) return { kind: 'publish', next, retirements, rows: [] };

  const readable = currentReader(access, (fact) => currentSupport(db, fact));
  const advanced =
    !needsServingPrefix && checkpoint?.basis
      ? advanceProjection(
          suffix,
          restore(checkpoint.basis),
          projectionCache(db, viewer),
          state,
          viewer,
          readable,
        )
      : undefined;
  if (!advanced && stepped && position > 0) return rebuild();
  const rows =
    advanced ?? replay(through(suffix.length), state, viewer, readable).all();
  return {
    kind: 'publish',
    next,
    retirements,
    rows,
    serving: {
      head,
      permission,
      previous: generation?.position ?? 0,
      suffix,
      state,
    },
  };
}

function historicalRows(rows: RowIndex): HistoricalRows {
  return rows.all().map(({ id, born, members, mergeOrigins }) => ({
    id,
    born,
    members,
    mergeOrigins: mergeOrigins ?? {},
  }));
}

function writeBasis(
  tx: DatabaseTransaction,
  next: CommittedBasis,
  encoded?: { rows: string; basis: string },
) {
  if (encoded) {
    tx.db.run(sql`
      INSERT INTO conversation_replay (viewer, position, rows, basis, work_progress)
      VALUES (${next.viewer}, ${next.position}, ${encoded.rows}, ${encoded.basis}, NULL)
      ON CONFLICT (viewer) DO UPDATE SET position = excluded.position,
        rows = excluded.rows, basis = excluded.basis, work_progress = NULL
    `);
  } else {
    const row = { ...next, workProgress: null };
    tx.db
      .insert(conversationReplay)
      .values(row)
      .onConflictDoUpdate({
        target: conversationReplay.viewer,
        set: row,
      })
      .run();
  }
}

function importedIds(suffix: Operation[]): string[] {
  return suffix.flatMap(({ kind, delta }) =>
    kind !== 'placement' && delta.imported
      ? (delta.facts ?? []).map(({ id }) => id)
      : [],
  );
}

export function publishProject(
  tx: DatabaseTransaction,
  viewer: string,
  plan: ProjectionPlan,
  onChange?: ProjectionChanges,
): Row[] {
  if (plan.kind === 'cached') return plan.rows;
  for (const { sequence, row } of plan.retirements)
    freeze(tx, viewer, sequence, row);
  if (plan.next) writeBasis(tx, plan.next);
  if (plan.serving) {
    if (!plan.next) clearRebuild(tx, viewer);
    const { head, permission, suffix, previous, state } = plan.serving;
    cacheProjection(
      tx,
      viewer,
      head,
      permission,
      plan.rows,
      onChange,
      onChange ? importedIds(suffix) : [],
      onChange ? { position: previous, state } : undefined,
    );
  }
  return plan.rows;
}

export function project(
  tx: DatabaseTransaction,
  viewer: string,
  onChange?: ProjectionChanges,
  pageSize?: number,
): Row[] {
  const plan = prepareProject(tx.db, viewer, pageSize);
  if (plan.kind === 'rebuild') throw new Error('Unexpected foreground rebuild');
  return publishProject(tx, viewer, plan, onChange);
}

// Bound both the history read and the checkpoint interval. The separate
// foreground/suffix page and its CPU check are unchanged.
const rebuildPageSize = 32;
const slicesPerStep = 8;
const sliceCpuUs = 20_000;

type Phase =
  'basis' | 'hydrate' | 'timeline' | 'transition' | 'serving' | 'publish';
type Scan = { cursor: number; basis: ReplayBasis; rows: Row[] };
type RebuildWork = RebuildInput & {
  version: 1;
  phase: Phase;
  ordinal: number;
  cursor: number;
  hydrateRows: boolean;
  history: ReplayBasis;
  rows: Row[];
  retirements: Retirement[];
  imported: string[];
  scan?: Scan;
  support?: string;
};

export type RebuildWrite = {
  phase: 'handoff' | Phase;
  ordinal: number;
  cursor: number;
  target: number;
  nextPhase: Phase | null;
  nextCursor: number | null;
};

const keyFor = (viewer: string) => eq(conversationReplay.viewer, viewer);
const emptyScan = (): Scan => ({
  cursor: 0,
  basis: storeBasis(empty()),
  rows: [],
});
const workCursor = (work: RebuildWork) => work.scan?.cursor ?? work.cursor;

export function readRebuild(db: ReadDatabase, viewer: string) {
  const value = db
    .select({ progress: conversationReplay.workProgress })
    .from(conversationReplay)
    .where(keyFor(viewer))
    .get()?.progress;
  if (!value) return undefined;
  try {
    const work = JSON.parse(value) as RebuildWork | null;
    if (work?.version === 1 && work.viewer === viewer) return work;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return undefined;
}

export function hasRebuild(db: ReadDatabase, viewer: string) {
  return !!db
    .select({ viewer: conversationReplay.viewer })
    .from(conversationReplay)
    .where(and(keyFor(viewer), isNotNull(conversationReplay.workProgress)))
    .get();
}

export function clearRebuild(tx: DatabaseTransaction, viewer?: string) {
  tx.db
    .update(conversationReplay)
    .set({ workProgress: null })
    .where(
      and(
        viewer === undefined ? undefined : keyFor(viewer),
        isNotNull(conversationReplay.workProgress),
      ),
    )
    .run();
}

function writeRebuild(
  tx: DatabaseTransaction,
  viewer: string,
  encoded: string,
) {
  // Exceptional replay always starts from a nonempty committed prefix.
  tx.db
    .update(conversationReplay)
    .set({ workProgress: encoded })
    .where(keyFor(viewer))
    .run();
}

function sameBase(db: ReadDatabase, input: RebuildInput) {
  const generation = readGeneration(db, input.viewer);
  return (
    generation?.position === input.generation?.position &&
    generation?.permission === input.generation?.permission &&
    db
      .select({ position: conversationReplay.position })
      .from(conversationReplay)
      .where(keyFor(input.viewer))
      .get()?.position === input.base
  );
}

function matchesRebuild(db: ReadDatabase, input: RebuildInput) {
  return (
    sameBase(db, input) &&
    storedAccess(db, input.viewer).bindingFence() === input.binding
  );
}

export function rebuildHandoff(start: RebuildStart) {
  const phase = !start.basis
    ? 'basis'
    : start.hydrateRows
      ? 'hydrate'
      : 'timeline';
  const work: RebuildWork = {
    ...start.input,
    version: 1,
    ordinal: 1,
    phase,
    cursor: start.basis ? start.input.base : 0,
    hydrateRows: start.hydrateRows,
    history: start.basis ?? storeBasis(empty()),
    rows: start.rows,
    retirements: [],
    imported: [],
    ...(phase === 'hydrate' && { scan: emptyScan() }),
  };
  return checkpointStep('handoff', 0, start.input.base, work);
}

type Step = {
  tag: RebuildWrite;
  commit(
    tx: DatabaseTransaction,
    onChange?: ProjectionChanges,
    beforePublish?: () => void,
  ): 'continue' | 'published';
};

function checkpointStep(
  phase: RebuildWrite['phase'],
  ordinal: number,
  cursor: number,
  work: RebuildWork,
  logHead?: number,
): Step {
  const encoded = JSON.stringify(work);
  return {
    tag: {
      phase,
      ordinal,
      cursor,
      target: work.target,
      nextPhase: work.phase,
      nextCursor: workCursor(work),
    },
    commit(tx) {
      if (!matchesRebuild(tx.db, work)) {
        // A foreground publication or binding change can already have erased it.
        clearRebuild(tx, work.viewer);
      } else if (
        logHead === undefined ||
        (hasRebuild(tx.db, work.viewer) && readLogHead(tx.db).head === logHead)
      )
        writeRebuild(tx, work.viewer, encoded);
      return 'continue';
    },
  };
}

function discardStep(work: RebuildWork): Step {
  return {
    tag: {
      phase: work.phase,
      ordinal: work.ordinal,
      cursor: workCursor(work),
      target: work.target,
      nextPhase: null,
      nextCursor: null,
    },
    commit(tx) {
      clearRebuild(tx, work.viewer);
      return 'continue';
    },
  };
}

function historyPage(db: ReadDatabase, after: number, through: number) {
  return db
    .select()
    .from(conversationHistory)
    .where(
      and(
        gt(conversationHistory.sequence, after),
        lte(conversationHistory.sequence, through),
      ),
    )
    .orderBy(conversationHistory.sequence)
    .limit(rebuildPageSize)
    .all();
}

function recordRetirements(
  work: RebuildWork,
  sequence: number,
  before: Row[],
  after: Row[],
) {
  const active = new Set(after.map(({ id }) => id));
  for (const row of before)
    if (!active.has(row.id)) work.retirements.push({ sequence, row });
}

function servingInputs(db: ReadDatabase, work: RebuildWork, authority: Facts) {
  const access = storedAccess(db, work.viewer);
  const permitted = new Set<string>();
  const evidence: unknown[] = [];
  for (const ref of authority.proofRefs) {
    const fact = authority.proofs.get(ref);
    if (!fact || ref.startsWith('source-message:')) continue;
    if (ref.startsWith('source-evidence:') && !fact.metadata) {
      permitted.add(ref);
      continue; // CommonRecords records these changes in the ledger.
    }
    try {
      const actual = readMaterialEvidence(db, ref, false, true);
      if (
        actual.observedVersion === fact.version &&
        (fact.accessEpoch === undefined ||
          actual.accessEpoch === fact.accessEpoch)
      )
        permitted.add(ref);
      evidence.push(actual);
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      evidence.push(ref);
    }
  }
  return {
    permission: access.permission,
    support: digest(evidence),
    readable: currentReader(access, (fact) => permitted.has(fact.ref)),
  };
}

/** Prepare one bounded reservation of work without a SQLite write transaction.
 * Only the replay position of the active scan moves between pages. In
 * particular, a historical transition's before-cohort is kept until the
 * complete replay under that transition's authority can supply its after-state. */
export async function prepareRebuildStep(
  ctx: JobContext,
  work: RebuildWork,
  ownsAttempt: (db: ReadDatabase) => boolean,
  observeChanges: boolean,
): Promise<Step | undefined> {
  const phase = work.phase;
  const ordinal = work.ordinal;
  const cursor = workCursor(work);
  const yieldSlice = async () => {
    ctx.signal.throwIfAborted();
    await setImmediate(undefined, { signal: ctx.signal });
    ctx.signal.throwIfAborted();
    return ctx.read(ownsAttempt);
  };
  if (!(await yieldSlice())) return;
  if (!ctx.read((db) => matchesRebuild(db, work))) return discardStep(work);
  const state = restore(work.history);
  const currentPhase = phase === 'serving' || phase === 'publish';
  // Later topology-only writes can be handled by the next refresh page.
  // Changes to proof eligibility cannot publish behind a pinned result.
  if (currentPhase) {
    const head = ctx.read(projectionLedgerHead);
    while (work.observedHead < head) {
      const appended = ctx.read((db) =>
        historyPage(db, work.observedHead, head),
      );
      if (!appended.length) break;
      for (const { delta } of appended)
        if (
          delta.access?.some(({ viewer }) => viewer === work.viewer) ||
          changesPastEligibility(state, delta)
        )
          return discardStep(work);
      work.observedHead = appended.at(-1)!.sequence;
      if (!(await yieldSlice())) return;
    }
  }
  const admitted = currentPhase
    ? ctx.read((db) => servingInputs(db, work, state))
    : undefined;
  if (admitted && work.support !== admitted.support) {
    work.support = admitted.support;
    work.scan = emptyScan();
    work.phase = 'serving';
  }
  const freshInputs = () =>
    ctx.read((db) => {
      if (!matchesRebuild(db, work)) return undefined;
      return {
        log: readLogHead(db).head,
        ready:
          !admitted ||
          (projectionLedgerHead(db) === work.observedHead &&
            servingInputs(db, work, state).support === admitted.support),
      };
    });
  const retry: Step = {
    tag: {
      phase,
      ordinal,
      cursor,
      target: work.target,
      nextPhase: phase,
      nextCursor: cursor,
    },
    commit: () => 'continue',
  };
  if (work.phase === 'publish' && admitted) {
    const publication = await prepareRebuildPublication(
      ctx,
      work,
      state,
      admitted.permission,
      observeChanges,
      yieldSlice,
    );
    if (!publication) return;
    const fresh = freshInputs();
    if (!fresh) return discardStep(work);
    if (!fresh.ready) return retry;
    const logHead = fresh.log;
    return {
      tag: {
        phase,
        ordinal,
        cursor,
        target: work.target,
        nextPhase: null,
        nextCursor: null,
      },
      commit(tx, onChange, beforePublish) {
        if (!matchesRebuild(tx.db, work)) {
          clearRebuild(tx, work.viewer);
          return 'continue';
        }
        if (
          !hasRebuild(tx.db, work.viewer) ||
          readLogHead(tx.db).head !== logHead ||
          projectionLedgerHead(tx.db) !== work.observedHead
        )
          return 'continue';
        beforePublish?.();
        publishRebuild(tx, publication, onChange);
        return 'published';
      },
    };
  }

  // Beginning of a scan is also a durable sub-step boundary. Restore the
  // working indexes once per attempt, not once per page or CPU slice.
  const running = work.phase;
  const scan = work.scan;
  const facts = scan ? restore(scan.basis) : state;
  const rows = new RowIndex(
    running === 'basis' ? [] : (scan?.rows ?? work.rows),
    facts,
  );
  const viewer = work.viewer;
  const read =
    admitted?.readable ?? ((fact: VisibleFact) => readAt(state, fact));
  const through =
    running === 'basis' || running === 'hydrate'
      ? work.base
      : running === 'transition'
        ? work.cursor
        : work.target;
  let after = workCursor(work);
  let slices = 0;
  const page = ctx.read((db) => historyPage(db, after, through));
  let start = process.threadCpuUsage();
  for (const op of page) {
    after = op.sequence;
    if (running === 'basis') {
      apply(state, op.delta, viewer);
    } else if (running === 'timeline') {
      const transition =
        op.delta.access?.some((row) => row.viewer === viewer) ||
        changesPastEligibility(state, op.delta);
      const affected = transition ? undefined : affectedPlaces(state, op.delta);
      apply(state, op.delta, viewer);
      work.imported.push(...importedIds([op]));
      if (transition) {
        work.phase = 'transition';
        work.scan = emptyScan();
        break;
      }
      if (affected?.size) {
        const updated = rows.update(state, state, op, viewer, read, affected);
        recordRetirements(work, op.sequence, updated.before, updated.after);
      }
    } else {
      replayOperation(facts, rows, op, state, viewer, read);
    }
    const elapsed = process.threadCpuUsage(start);
    if (elapsed.user + elapsed.system >= sliceCpuUs) {
      if (++slices >= slicesPerStep) break;
      if (!(await yieldSlice())) return;
      start = process.threadCpuUsage();
    }
  }
  const completed =
    work.phase === running &&
    (!page.length ||
      after === through ||
      (after === page.at(-1)?.sequence && page.length < rebuildPageSize));
  if (!(await yieldSlice())) return;
  const fresh = freshInputs();
  if (!fresh) return discardStep(work);
  // A relevant append or support change only invalidates serving work.
  // The next attempt validates the tail against the pinned authority.
  if (!fresh.ready) return retry;

  if (scan) {
    scan.cursor = after;
    scan.basis = storeBasis(facts);
    scan.rows = rows.all();
  } else {
    work.cursor = after;
    work.history = storeBasis(state);
    if (running === 'timeline') work.rows = rows.all();
  }
  if (completed) {
    if (running === 'basis') {
      work.phase = work.hydrateRows ? 'hydrate' : 'timeline';
      if (work.hydrateRows) work.scan = emptyScan();
    } else if (running === 'hydrate' || running === 'transition') {
      if (running === 'transition')
        recordRetirements(work, work.cursor, work.rows, rows.all());
      work.rows = rows.all();
      work.phase = 'timeline';
      delete work.scan;
    } else if (running === 'timeline') {
      work.phase = 'serving';
      work.scan = emptyScan();
    } else {
      work.phase = 'publish';
    }
  }
  work.ordinal++;
  return checkpointStep(phase, ordinal, cursor, work, fresh.log);
}

async function prepareRebuildPublication(
  ctx: JobContext,
  work: RebuildWork,
  state: Facts,
  permission: string,
  observeChanges: boolean,
  yieldSlice: () => Promise<boolean>,
) {
  const { viewer, target: position } = work;
  const rows = work.scan!.rows;
  const before = ctx.read((db) => projectionCache(db, viewer));
  if (!(await yieldSlice())) return;
  const growth = observeChanges
    ? ctx.read((db) =>
        growthSince(
          db,
          work.generation?.position ?? 0,
          state,
          before,
          rows,
          position,
        ),
      )
    : [];
  const diff = projectionDiff(before, rows, work.imported, growth);
  if (!(await yieldSlice())) return;
  const batch = prepareProjectionBatches(before, rows, diff, work.retirements);
  const next = {
    viewer,
    position,
    basis: work.history,
    rows: historicalRows(new RowIndex(work.rows, state)),
  };
  return {
    next,
    permission,
    diff,
    basis: {
      rows: JSON.stringify(next.rows),
      basis: JSON.stringify(next.basis),
    },
    batch,
  };
}

function publishRebuild(
  tx: DatabaseTransaction,
  publication: NonNullable<
    Awaited<ReturnType<typeof prepareRebuildPublication>>
  >,
  onChange?: ProjectionChanges,
) {
  const { viewer, position } = publication.next;
  applyProjectionBatches(tx, viewer, publication.batch);
  writeBasis(tx, publication.next, publication.basis);
  observe(publication.diff, onChange);
  writeGeneration(tx, viewer, position, publication.permission);
}

export function destinations(
  db: ReadDatabase,
  address: string,
  viewer: string,
  rows: Row[],
): Row[] {
  const exact = rows.find((row) => row.id === address);
  if (exact) return [exact];
  const latest = db
    .select({ sequence: conversationAddresses.retired })
    .from(conversationAddresses)
    .where(
      and(
        eq(conversationAddresses.viewer, viewer),
        eq(conversationAddresses.address, address),
      ),
    )
    .get();
  if (!latest) return [];
  const cohort = new Set(
    db
      .select({ id: conversationAddressMembers.messageId })
      .from(conversationAddressMembers)
      .where(
        and(
          eq(conversationAddressMembers.viewer, viewer),
          eq(conversationAddressMembers.address, address),
          eq(conversationAddressMembers.position, latest.sequence),
        ),
      )
      .all()
      .map(({ id }) => id),
  );
  return rows.filter((row) => row.members.some((id) => cohort.has(id)));
}
