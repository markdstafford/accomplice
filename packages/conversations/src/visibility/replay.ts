import { createHash } from 'node:crypto';
import { and, desc, eq, gt, lte } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  readSlackSource,
  slackAccessOpen,
  sourcePlaceAccess,
} from '@accomplice/sources';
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
  conversationProjectedRows,
  conversationProjectedMembers,
} from '../schema/conversations.js';
import {
  grouped,
  partition,
  placeKey,
  type Neighborhood,
} from '../units/partition.js';
import { structuralParts, retainCuts } from '../units/boundaries.js';
import type {
  Delta,
  Edge,
  Gate,
  GateReading,
  MessageFact,
  ModelCut,
  ReplayBasis,
  SupportFact,
  VisibleFact,
} from './facts.js';

interface Facts {
  messages: Map<string, MessageFact>;
  proofs: Map<string, SupportFact>;
  byPlace: Map<string, Set<string>>;
  neighborhoods: Map<string, Neighborhood>;
  edges: Map<string, Edge>;
  cuts: Map<string, ModelCut>;
  proofRefs: Set<string>;
  access: Map<string, boolean>;
  gates: Map<string, Gate>;
}
export type Row = Identity & { members: string[]; explanations: Edge['proof'] };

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
  gates: new Map(),
});
function apply(state: Facts, delta: Delta, viewer: string): void {
  for (const m of delta.facts ?? []) {
    state.messages.set(m.id, m);
    const key = placeKey(m);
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
  for (const gate of delta.gates ?? []) state.gates.set(gate.sourceId, gate);
}

function restore(basis: ReplayBasis | null | undefined): Facts {
  const state = empty();
  if (!basis) return state;
  apply(
    state,
    {
      facts: basis.messages,
      proofs: basis.proofs,
      gates: basis.gates,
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

function storeBasis(
  state: Facts,
  priorTime: number,
  unreadSinceLastTransition: boolean,
): ReplayBasis {
  return {
    messages: [...state.messages.values()],
    proofs: [...state.proofs.values()],
    neighborhoods: [...state.neighborhoods],
    edges: [...state.edges.values()],
    modelCuts: [...state.cuts.values()],
    proofRefs: [...state.proofRefs],
    access: [...state.access],
    gates: [...state.gates.values()],
    priorTime,
    unreadSinceLastTransition,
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

function nextRows(
  previous: Row[],
  state: Facts,
  authority: Facts,
  operation: Operation,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
  affected: Set<string>,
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
  return continueIdentities(before, groups, visible, (anchor) => ({
    id: createHash('sha256')
      .update(JSON.stringify([viewer, operation.id, anchor]))
      .digest('base64url'),
    born: operation.sequence,
  })).map(({ id, born, members }) => ({
    id,
    born,
    members,
    explanations:
      explanations
        .get(graph.root(members[0]!))
        ?.flatMap((item) => item.proof) ?? [],
  }));
}

function readAt(
  state: Facts,
  time: number,
  m: VisibleFact,
  readings?: GateReading[],
): boolean {
  const gate = state.gates.get(m.sourceId);
  if (m.deletion === 'inferred' || gate?.held) return false;
  if (
    m.placeId !== null &&
    !state.access.get(placeKey({ sourceId: m.sourceId, placeId: m.placeId }))
  )
    return false;
  if (readings) {
    // Recent operations have their own observed freshness. The latest ledger
    // gate event need not be the latest Slack confirmation.
    return (
      readings.find(({ sourceId }) => sourceId === m.sourceId)?.open ?? true
    );
  }
  // Old ledgers included each renewal instead of sampling at each operation.
  return (
    !gate ||
    ((gate.validFrom === null || time >= gate.validFrom) &&
      (gate.validUntil === null || time <= gate.validUntil))
  );
}

/** A dirty structural slice expands across both pre- and post-operation
 * edge endpoints, never from a shared redirect or a saved address. */
function affectedPlaces(state: Facts, delta: Delta) {
  const places = new Set((delta.facts ?? []).map(placeKey));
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
    return [...this.#rows.values()];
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
  update(
    state: Facts,
    authority: Facts,
    operation: Operation,
    viewer: string,
    readable: (fact: VisibleFact) => boolean,
    affected: Set<string>,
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

function replay(
  history: Operation[],
  authority: Facts,
  viewer: string,
  readable: (fact: VisibleFact) => boolean,
): RowIndex {
  const current = empty();
  const rows = new RowIndex([], current);
  for (const op of history) {
    if (
      !op.delta.facts &&
      !op.delta.tuning &&
      !op.delta.opened &&
      !op.delta.modelCuts &&
      !op.delta.withdrawnCuts &&
      !op.delta.closed
    )
      continue;
    const affected = affectedPlaces(current, op.delta);
    apply(current, op.delta, viewer);
    rows.update(current, authority, op, viewer, readable, affected);
  }
  return rows;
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

function projectionCache(db: ReadDatabase, viewer: string): Row[] {
  const members = grouped(
    db
      .select()
      .from(conversationProjectedMembers)
      .where(eq(conversationProjectedMembers.viewer, viewer))
      .orderBy(conversationProjectedMembers.ordinal)
      .all(),
    (m) => m.address,
  );
  return db
    .select()
    .from(conversationProjectedRows)
    .where(eq(conversationProjectedRows.viewer, viewer))
    .all()
    .map(({ address: id, born, explanations }) => ({
      id,
      born,
      explanations,
      members: members.get(id)!.map((m) => m.messageId),
    }));
}

function cacheProjection(
  tx: DatabaseTransaction,
  viewer: string,
  position: number,
  permission: string,
  rows: Row[],
): void {
  const db = tx.db;
  // Keep independent lineages in place, even when another lineage is dirty.
  const existing = new Map(
    projectionCache(db, viewer).map((row) => [row.id, row]),
  );
  const changed = rows.filter((row) => {
    const before = existing.get(row.id);
    if (!before) return true;
    if (
      before.born !== row.born ||
      JSON.stringify([before.members, before.explanations]) !==
        JSON.stringify([row.members, row.explanations])
    )
      return true;
    existing.delete(row.id);
    return false;
  });
  for (const { id } of existing.values()) {
    db.delete(conversationProjectedMembers)
      .where(
        and(
          eq(conversationProjectedMembers.viewer, viewer),
          eq(conversationProjectedMembers.address, id),
        ),
      )
      .run();
    db.delete(conversationProjectedRows)
      .where(
        and(
          eq(conversationProjectedRows.viewer, viewer),
          eq(conversationProjectedRows.address, id),
        ),
      )
      .run();
  }
  for (const row of changed) {
    db.insert(conversationProjectedRows)
      .values({
        viewer,
        address: row.id,
        born: row.born,
        explanations: row.explanations,
      })
      .run();
    for (const [ordinal, messageId] of row.members.entries())
      db.insert(conversationProjectedMembers)
        .values({ viewer, messageId, address: row.id, ordinal })
        .run();
  }
  const generation = { viewer, position, permission };
  db.insert(conversationProjectionGeneration)
    .values(generation)
    .onConflictDoUpdate({
      target: conversationProjectionGeneration.viewer,
      set: generation,
    })
    .run();
}

function currentSupport(db: ReadDatabase, fact: SupportFact) {
  if (fact.ref.startsWith('source-evidence:') && !fact.metadata) return true;
  try {
    return readMaterialEvidence(db, fact.ref).observedVersion === fact.version;
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
    return false;
  }
}

export function project(tx: DatabaseTransaction, viewer: string): Row[] {
  const db = tx.db;
  // Cache hits are fenced by both the ordered ledger and current freshness,
  // not historical access or a time-based cached answer.
  const head =
    db
      .select({ position: conversationHistory.sequence })
      .from(conversationHistory)
      .orderBy(desc(conversationHistory.sequence))
      .limit(1)
      .get()?.position ?? 0;
  const source = readSlackSource(db);
  const connected =
    source?.status === 'connected' &&
    !source.health.accessIssue &&
    slackAccessOpen(db, source.id);
  const access = new Map(
    connected
      ? db
          .select({
            sourceId: sourcePlaceAccess.sourceId,
            placeId: sourcePlaceAccess.place,
            visible: sourcePlaceAccess.visible,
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
          .map((place) => [placeKey(place), place.visible])
      : [],
  );
  const permission = createHash('sha256')
    .update(JSON.stringify([connected, ...access]))
    .digest('hex');
  const generation = db
    .select()
    .from(conversationProjectionGeneration)
    .where(eq(conversationProjectionGeneration.viewer, viewer))
    .get();
  const checkpointKey = eq(conversationReplay.viewer, viewer);
  const position =
    db
      .select({ position: conversationReplay.position })
      .from(conversationReplay)
      .where(checkpointKey)
      .get()?.position ?? 0;
  if (position === head && !connected) return [];
  if (
    position === head &&
    generation?.position === head &&
    generation.permission === permission
  )
    return projectionCache(db, viewer);

  const checkpoint = db
    .select()
    .from(conversationReplay)
    .where(checkpointKey)
    .get();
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
  const suffix = db
    .select()
    .from(conversationHistory)
    .where(gt(conversationHistory.sequence, position))
    .orderBy(conversationHistory.sequence)
    .all();
  const state = restore(checkpoint?.basis);
  let priorTime = checkpoint?.basis?.priorTime ?? 0;
  let unreadSinceLastTransition =
    checkpoint?.basis?.unreadSinceLastTransition ?? false;
  if (!checkpoint?.basis) {
    // One-time hydration of a checkpoint written before the basis was stored.
    for (const operation of readPrefix()) {
      apply(state, operation.delta, viewer);
      priorTime = operation.time;
    }
  }
  const projectedAtCheckpoint =
    checkpoint?.rows.map((row) => ({ ...row, explanations: [] })) ?? [];
  let projected = new RowIndex(projectedAtCheckpoint, state);
  const through = (count: number) => [
    ...readPrefix(),
    ...suffix.slice(0, count),
  ];
  for (const [index, operation] of suffix.entries()) {
    const { delta, time } = operation;
    const readings = delta.gateReadings;
    const gateTransition = delta.gates?.some((gate) => {
      if (readings) return true; // New gate events already represent transitions.
      const before = state.gates.get(gate.sourceId);
      return (
        (before?.held ?? false) !== gate.held ||
        (before?.validUntil != null && time > before.validUntil)
      );
    });
    const accessTransition = delta.access?.some((row) => row.viewer === viewer);
    const eligibilityTransition = changesPastEligibility(state, delta);
    const affected = affectedPlaces(state, delta);
    const structural = eligibilityTransition || affected.size > 0;
    const relevant = gateTransition || accessTransition || structural;
    if (!relevant) {
      apply(state, delta, viewer);
      priorTime = time;
      continue;
    }
    // A freshness timeout is not itself a retirement. Keep the last
    // authorized rows for a later explicit hold, even if a write arrives
    // while the connection is stale. There is one Slack source per service.
    const timedOut = readings?.some((gate) => !gate.held && !gate.open);
    if (!gateTransition && !accessTransition && timedOut) {
      apply(state, delta, viewer);
      priorTime = time;
      unreadSinceLastTransition = true;
      continue;
    }
    const legacyExpired =
      !readings &&
      !gateTransition &&
      !accessTransition &&
      [...state.gates.values()].some(
        (gate) =>
          gate.validUntil !== null &&
          priorTime <= gate.validUntil &&
          time > gate.validUntil,
      );
    const admitted = (fact: VisibleFact) => readAt(state, time, fact, readings);
    if (
      legacyExpired ||
      (unreadSinceLastTransition && !gateTransition && !accessTransition)
    )
      projected = replay(through(index), state, viewer, admitted);
    apply(state, delta, viewer);
    let transition: { before: Row[]; after: Row[] };
    if (gateTransition || accessTransition || eligibilityTransition) {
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
      if (!active.has(row.id)) freeze(tx, viewer, operation.sequence, row);
    unreadSinceLastTransition = false;
    priorTime = time;
  }
  if (!checkpoint?.basis || position !== head) {
    const rows = projected
      .all()
      .map(({ id, born, members }) => ({ id, born, members }));
    const basis = storeBasis(state, priorTime, unreadSinceLastTransition);
    const next = { viewer, position: head, rows, basis };
    db.insert(conversationReplay)
      .values(next)
      .onConflictDoUpdate({
        target: conversationReplay.viewer,
        set: next,
      })
      .run();
  }
  // Don't replace a usable current cache with an ephemeral freshness hold.
  // The permission check still suppresses publication on every read.
  if (!connected) return [];

  // Current access is read independently of the historical replay. In
  // particular an expired source gate is not itself a registry transition.
  const readable = (fact: VisibleFact) =>
    (!('ref' in fact) || !fact.ref.startsWith('source-message:')) &&
    connected &&
    (!('ref' in fact) || currentSupport(db, fact)) &&
    fact.sourceId === source.id &&
    fact.deletion !== 'inferred' &&
    (fact.placeId === null ||
      access.get(
        placeKey({ sourceId: fact.sourceId, placeId: fact.placeId }),
      ) === true);
  const rows =
    (generation?.permission === permission &&
    generation.position === position &&
    checkpoint?.basis
      ? advanceProjection(
          suffix,
          restore(checkpoint.basis),
          projectionCache(db, viewer),
          state,
          viewer,
          readable,
        )
      : undefined) ??
    replay(through(suffix.length), state, viewer, readable).all();
  cacheProjection(tx, viewer, head, permission, rows);
  return rows;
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
