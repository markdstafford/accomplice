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
  continueIdentities,
  type Identity,
} from '../identity/components.js';
import { connectEdge } from '../identity/grouping.js';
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
  grouped,
  partition,
  ticks,
  placeKey,
  type Neighborhood,
} from '../units/partition.js';
import { structuralParts, retainCuts } from '../units/boundaries.js';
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
  for (const m of delta.facts ?? []) {
    const prior = state.messages.get(m.id);
    const key = placeKey(m);
    if (prior && placeKey(prior) !== key)
      state.byPlace.get(placeKey(prior))?.delete(m.id);
    state.messages.set(m.id, m);
    const ids = state.byPlace.get(key) ?? new Set<string>();
    ids.add(m.id);
    state.byPlace.set(key, ids);
  }
  for (const proof of delta.proofs ?? []) state.proofs.set(proof.ref, proof);
  for (const ref of delta.removedProofs ?? []) state.proofs.delete(ref);
  if (delta.tuning)
    state.neighborhoods.set(delta.tuning.key, delta.tuning.value);
  for (const edge of delta.opened ?? []) {
    state.edges.set(edge.id, edge);
    for (const bundle of edge.proof)
      for (const ref of bundle) state.proofRefs.add(ref.materialRef);
  }
  for (const cut of delta.modelCuts ?? []) {
    state.cuts.set(cut.id, cut);
    for (const bundle of cut.proof)
      for (const ref of bundle) state.proofRefs.add(ref.materialRef);
  }
  for (const id of delta.withdrawnCuts ?? []) state.cuts.delete(id);
  for (const edge of delta.closed ?? []) state.edges.delete(edge);
  for (const access of delta.access ?? [])
    if (access.viewer === viewer) state.access.set(access.key, access.visible);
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

function nextRows(
  previous: Row[],
  state: Facts,
  authority: Facts,
  operation: ReplayOperation,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
  affected: Set<string>,
  proofCurrent: (ref: string) => boolean,
): Row[] {
  const ids = [...affected].flatMap((key) => [
    ...(state.byPlace.get(key) ?? []),
  ]);
  const visible = new Map(
    ids
      .map((id) => [id, state.messages.get(id)!] as const)
      .filter(([id]) => {
        const current = authority.messages.get(id);
        return !!current && readable(current);
      }),
  );
  const graph = new Components();
  const admit = (proof: Edge['proof']) =>
    proof.filter((bundle) =>
      bundle.every(({ materialRef, observedVersion }) => {
        const id = messageIdOf(materialRef);
        const fact = id
          ? authority.messages.get(id)
          : authority.proofs.get(materialRef);
        return (
          !!fact &&
          fact.deletion === 'none' &&
          fact.version === observedVersion &&
          proofCurrent(materialRef) &&
          (!('viewer' in fact) || fact.viewer === viewer) &&
          readable(fact)
        );
      }),
    );
  const admittedCuts = new Set(
    [...state.cuts.keys()].filter((id) => {
      const active = authority.cuts.get(id);
      return !!active && admit(active.proof).length > 0;
    }),
  );
  const part = (id: string) =>
    retainCuts(visible.get(id)!.part, (key) => {
      const i = key.lastIndexOf(':');
      return i < 0 || admittedCuts.has(key.slice(0, i));
    });
  for (const [key, rows] of grouped(visible.values(), placeKey)) {
    const tuning = state.neighborhoods.get(key);
    if (!tuning) continue;
    for (const unit of partition(rows, tuning))
      for (const members of structuralParts(unit, (m) => part(m.id)))
        graph.connect(members.map((m) => m.id));
  }
  const applied: { anchor: string; proof: Edge['proof'] }[] = [];
  const idsInSlice = [...visible.keys()];
  for (const edge of state.edges.values()) {
    const proof = admit(edge.proof);
    if (!proof.length) continue;
    const anchor = connectEdge(graph, edge, idsInSlice, part);
    if (anchor) applied.push({ anchor, proof });
  }
  const before = new Map(
    previous.flatMap((row) => row.members.map((id) => [id, row] as const)),
  );
  const groups = [...grouped(visible.keys(), (id) => graph.root(id)).values()];
  const explanations = grouped(applied, ({ anchor }) => graph.root(anchor));
  return continueIdentities(before, groups, visible, (anchor) =>
    birth(viewer, operation, anchor),
  ).map(({ id, born, members }) => {
    const merged =
      operation.kind === 'merge' &&
      new Set(members.flatMap((member) => before.get(member)?.id ?? [])).size >
        1;
    return {
      id,
      born,
      members,
      mergeOrigins: Object.fromEntries(
        members.flatMap((message) => {
          const old = before.get(message);
          const origin =
            merged && old && old.id !== id
              ? operation.id
              : old?.mergeOrigins?.[message];
          return origin ? [[message, origin]] : [];
        }),
      ),
      explanations:
        explanations
          .get(graph.root(members[0]!))
          ?.flatMap((item) => item.proof) ?? [],
    };
  });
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
  const places = new Set((delta.facts ?? []).map(placeKey));
  for (const fact of delta.facts ?? []) {
    const old = state.messages.get(fact.id);
    if (old) places.add(placeKey(old));
  }
  if (delta.tuning) places.add(delta.tuning.key);
  for (const cut of delta.modelCuts ?? [])
    for (const id of cut.cohort) {
      const m = state.messages.get(id);
      if (m) places.add(placeKey(m));
    }
  for (const cut of delta.withdrawnCuts ?? [])
    for (const id of state.cuts.get(cut)?.cohort ?? []) {
      const m = state.messages.get(id);
      if (m) places.add(placeKey(m));
    }
  const changed = new Set([
    ...(delta.opened ?? []).map((edge) => edge.id),
    ...(delta.closed ?? []),
  ]);
  if (!places.size && !changed.size) return places;
  const edges = [...state.edges.values(), ...(delta.opened ?? [])].map(
    (edge) => ({
      id: edge.id,
      places: [
        ...new Set(
          [...edge.left, ...edge.right].flatMap((id) => {
            const fact = state.messages.get(id);
            return fact ? [placeKey(fact)] : [];
          }),
        ),
      ],
    }),
  );
  for (const edge of edges)
    if (changed.has(edge.id))
      for (const place of edge.places) places.add(place);
  let size: number;
  do {
    size = places.size;
    for (const edge of edges)
      if (edge.places.some((place) => places.has(place)))
        for (const place of edge.places) places.add(place);
  } while (places.size !== size);
  return places;
}

class RowIndex {
  readonly #rows = new Map<string, Row>();
  readonly #placeRows = new Map<string, Set<string>>();
  readonly #rowPlaces = new Map<string, Set<string>>();
  constructor(rows: Row[], state: Facts) {
    for (const row of rows) this.#add(row, state);
  }
  all(): Row[] {
    return [...this.values()];
  }
  values() {
    return this.#rows.values();
  }
  #add(row: Row, state: Facts) {
    this.#rows.set(row.id, row);
    const places = new Set(
      row.members.map((id) => placeKey(state.messages.get(id)!)),
    );
    this.#rowPlaces.set(row.id, places);
    for (const place of places) {
      const rows = this.#placeRows.get(place) ?? new Set<string>();
      rows.add(row.id);
      this.#placeRows.set(place, rows);
    }
  }
  addSimple(row: Row, state: Facts) {
    this.#add(row, state);
  }
  update(
    state: Facts,
    authority: Facts,
    operation: ReplayOperation,
    viewer: string,
    readable: (fact: VisibleFact) => boolean,
    affected: Set<string>,
    proofCurrent: (ref: string) => boolean = () => true,
  ): { before: Row[]; after: Row[] } {
    const ids = new Set(
      [...affected].flatMap((key) => [...(this.#placeRows.get(key) ?? [])]),
    );
    const before = [...ids].map((id) => this.#rows.get(id)!);
    const after = nextRows(
      before,
      state,
      authority,
      operation,
      viewer,
      readable,
      affected,
      proofCurrent,
    );
    for (const id of ids) {
      this.#rows.delete(id);
      for (const place of this.#rowPlaces.get(id) ?? [])
        this.#placeRows.get(place)?.delete(id);
      this.#rowPlaces.delete(id);
    }
    for (const row of after) this.#add(row, state);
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
  proofCurrent?: (ref: string) => boolean,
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
  rows.update(current, authority, op, viewer, readable, affected, proofCurrent);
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
    apply(authority, operation.delta, viewer);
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
  // Keep the full recurrence for late arrivals, tuning, threads and edges.
  const tails = new Map<string, { fact: MessageFact; row: Row }>();
  const complex = new Set<string>();
  for (const operation of history) {
    const { delta } = operation;
    const fact = delta.facts?.length === 1 ? delta.facts[0] : undefined;
    const key = fact && placeKey(fact);
    const tail = key === undefined ? undefined : tails.get(key);
    const tuning = key === undefined ? undefined : delta.tuning?.value ?? current.neighborhoods.get(key);
    const prior = fact && current.messages.get(fact.id);
    const structural =
      delta.tuning || delta.opened?.length || delta.closed?.length ||
      delta.modelCuts?.length || delta.withdrawnCuts?.length;
    if (prior && fact && !structural &&
      prior.sourceId === fact.sourceId && prior.placeId === fact.placeId &&
      prior.timestamp === fact.timestamp && prior.identifier === fact.identifier &&
      prior.parentId === fact.parentId && prior.part === fact.part) {
      apply(current, delta, viewer);
    } else if (
      fact && key !== undefined && tuning && !prior &&
      (!structural || (delta.tuning?.key === key && !current.byPlace.has(key) &&
        !delta.opened?.length && !delta.closed?.length &&
        !delta.modelCuts?.length && !delta.withdrawnCuts?.length)) &&
      !current.edges.size && !current.cuts.size && !complex.has(key) &&
      fact.parentId === null && fact.part === null &&
      (!tail || compareSource(tail.fact, fact) <= 0)
    ) {
      apply(current, delta, viewer);
      const final = authority.messages.get(fact.id);
      if (final && readable(final)) {
        const gap = tuning.kind === 'dm' || tuning.kind === 'group-dm'
          ? tuning.dmSegmentGapMs
          : tuning.runGapMs;
        let row: Row;
        if (tail && tuning.kind &&
          ticks(fact.timestamp) - ticks(tail.fact.timestamp) <= BigInt(gap) * 1_000_000_000n) {
          row = tail.row;
          row.members.push(fact.id);
        } else {
          row = { ...birth(viewer, operation, fact.id), members: [fact.id], explanations: [] };
          rows.addSimple(row, current);
        }
        tails.set(key, { fact, row });
      }
    } else {
      for (const place of affectedPlaces(current, delta)) {
        complex.add(place);
        tails.delete(place);
        yield;
      }
      replayOperation(current, rows, operation, authority, viewer, readable, proofCurrent);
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
    return (
      readMaterialEvidence(db, fact.ref, false, true).observedVersion ===
      fact.version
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
  const position =
    db
      .select({ position: conversationReplay.position })
      .from(conversationReplay)
      .where(checkpointKey)
      .get()?.position ?? 0;
  if (position === head && !sourceId) return { kind: 'cached', rows: [] };
  if (
    position === head &&
    generation?.position === head &&
    generation.permission === permission
  )
    return { kind: 'cached', rows: projectionCache(db, viewer) };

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
      if (actual.observedVersion === fact.version) permitted.add(ref);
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
