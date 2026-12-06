import { createHash } from 'node:crypto';
import { and, desc, eq, gt, isNull, lte } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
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
import type { Operation as LedgerOperation } from '../identity/storage.js';
import {
  normalizedOperations,
  operationPartsReady,
} from './operation-parts.js';
import {
  advanceRetainedGeneration,
  readLegacyMarker,
  replayAuthority,
  viewerHead,
} from './replay-store.js';
import {
  readReplayPermission,
  readReplayState,
  unpackReplayState,
} from './replay-state.js';
import {
  conversationServingMembers,
  conversationServingRows,
} from '../schema/replay.js';
import {
  conversationAddressMembers,
  conversationAddresses,
  conversationHistory,
  conversationHistoryMembers,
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
  MessageFact,
  ModelCut,
  ReplayBasis,
  SupportFact,
  VisibleFact,
} from './facts.js';

export type Operation = Pick<
  LedgerOperation,
  'sequence' | 'id' | 'kind' | 'delta'
>;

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
export function apply(state: Facts, delta: Delta, viewer: string): void {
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
}

export function restore(basis: ReplayBasis | null | undefined): Facts {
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

export function storeBasis(state: Facts): ReplayBasis {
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

export function changesPastEligibility(state: Facts, delta: Delta): boolean {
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
  })).map(({ id, born, members }) => {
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

export function readAt(state: Facts, fact: VisibleFact): boolean {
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
export function affectedPlaces(state: Facts, delta: Delta) {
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

export class RowIndex {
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
  history: Iterable<Operation>,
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
  suffix: Iterable<Operation>,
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

export function projectionCache(db: ReadDatabase, viewer: string): Row[] {
  const members = grouped(
    db
      .select()
      .from(conversationServingMembers)
      .where(eq(conversationServingMembers.viewer, viewer))
      .orderBy(conversationServingMembers.ordinal)
      .all(),
    (m) => m.address,
  );
  return db
    .select()
    .from(conversationServingRows)
    .where(eq(conversationServingRows.viewer, viewer))
    .orderBy(conversationServingRows.address)
    .all()
    .map(({ address: id, born, explanations }) => ({
      mergeOrigins: Object.fromEntries(
        members
          .get(id)!
          .flatMap((m) =>
            m.mergeOrigin ? [[m.messageId, m.mergeOrigin]] : [],
          ),
      ),
      id,
      born,
      explanations,
      members: members.get(id)!.map((m) => m.messageId),
    }));
}

export interface VisibleRowTransfer {
  messageId: string;
  from: string;
  to: string;
  mergeOrigin?: string;
  fullRetirement?: boolean;
}

export interface VisibleGrowth {
  address: string;
  messageId: string;
  parents: readonly string[];
}

export function growthSince(
  db: ReadDatabase,
  position: number,
  through: number,
  state: Facts,
  before: Row[],
  after: Row[],
): VisibleGrowth[] {
  if (!before.length) return [];
  const newIds = new Set(
    db
      .select({ id: conversationHistoryMembers.messageId })
      .from(conversationHistoryMembers)
      .where(
        and(
          gt(conversationHistoryMembers.sequence, position),
          lte(conversationHistoryMembers.sequence, through),
          isNull(conversationHistoryMembers.beforeConversation),
        ),
      )
      .orderBy(conversationHistoryMembers.messageId)
      .all()
      .map(({ id }) => id),
  );
  if (!newIds.size) return [];
  const prior = new Map(
    before.flatMap((row) => row.members.map((id) => [id, row.id] as const)),
  );
  const owner = new Map(
    after.flatMap((row) => row.members.map((id) => [id, row.id] as const)),
  );
  const places = new Set(
    [...newIds].flatMap((id) => {
      const fact = state.messages.get(id);
      return fact && owner.has(id) ? [placeKey(fact)] : [];
    }),
  );
  const results: VisibleGrowth[] = [];
  for (const place of places) {
    const tuning = state.neighborhoods.get(place);
    if (!tuning) continue;
    const visible = [...(state.byPlace.get(place) ?? [])].flatMap((id) => {
      const fact = state.messages.get(id);
      return owner.has(id) && fact?.deletion === 'none' ? [fact] : [];
    });
    for (const unit of partition(visible, tuning)) {
      const cohorts = grouped(unit.members, ({ id }) => owner.get(id)!);
      for (const [address, messages] of cohorts) {
        const parents = messages
          .filter(({ id }) => prior.has(id) && !newIds.has(id))
          .map(({ id }) => id);
        if (
          !parents.length ||
          new Set(parents.map((id) => prior.get(id))).size !== 1
        )
          continue;
        for (const { id } of messages)
          if (newIds.has(id) && !prior.has(id))
            results.push({ address, messageId: id, parents });
      }
    }
  }
  return results;
}

export type ProjectionChanges = (
  changed: readonly Row[],
  retired: readonly Row[],
  imported: readonly string[],
  reshaped: ReadonlySet<string>,
  transfers: readonly VisibleRowTransfer[],
  growth: readonly VisibleGrowth[],
) => void;

export function planCache(
  before: Row[],
  rows: Row[],
  imported: readonly string[],
  growth: VisibleGrowth[],
) {
  const existing = new Map(before.map((row) => [row.id, row]));
  const origins: { messageId: string; origin: string | null }[] = [];
  const changed = rows.filter((row) => {
    const before = existing.get(row.id);
    if (!before) return true;
    if (
      before.born !== row.born ||
      (before.members !== row.members &&
        (before.members.length !== row.members.length ||
          row.members.some((id, index) => id !== before.members[index]))) ||
      (before.explanations !== row.explanations &&
        (before.explanations.length !== row.explanations.length ||
          (row.explanations.length > 0 &&
            JSON.stringify(before.explanations) !==
              JSON.stringify(row.explanations))))
    )
      return true;
    // Origin metadata can be hydrated on upgrade without a cohort change.
    for (const messageId of row.members) {
      const origin = row.mergeOrigins?.[messageId] ?? null;
      if (origin !== (before.mergeOrigins?.[messageId] ?? null))
        origins.push({ messageId, origin });
    }
    existing.delete(row.id);
    return false;
  });
  const active = new Set(changed.map((row) => row.id));
  // A visible move between projected cohorts is a topology change, not
  // an append or a permission-only removal. Include any surviving row.
  const oldOwner = new Map<string, string>();
  for (const row of existing.values())
    for (const id of row.members) oldOwner.set(id, row.id);
  const reshaped = new Set<string>();
  const transfers: VisibleRowTransfer[] = [];
  for (const row of changed)
    for (const id of row.members) {
      const old = oldOwner.get(id);
      if (old !== undefined && old !== row.id) {
        reshaped.add(row.id);
        const mergeOrigin = row.mergeOrigins?.[id];
        const was = existing.get(old)?.mergeOrigins?.[id];
        transfers.push({
          messageId: id,
          from: old,
          to: row.id,
          ...(mergeOrigin && mergeOrigin !== was ? { mergeOrigin } : {}),
        });
        if (active.has(old)) reshaped.add(old);
      }
    }
  const byOrigin = new Map<string, VisibleRowTransfer[]>();
  for (const transfer of transfers) {
    const list = byOrigin.get(transfer.from) ?? [];
    list.push(transfer);
    byOrigin.set(transfer.from, list);
  }
  for (const [from, group] of byOrigin) {
    if (
      !active.has(from) &&
      group.length === existing.get(from)?.members.length &&
      group.every((transfer) => transfer.to === group[0]!.to)
    ) {
      for (const transfer of group) transfer.fullRetirement = true;
    }
  }
  return {
    existing,
    changed,
    origins,
    imported,
    reshaped,
    transfers,
    growth,
    retired: [...existing.values()].filter((row) => !active.has(row.id)),
  };
}

function cacheProjection(
  tx: DatabaseTransaction,
  viewer: string,
  position: number,
  permission: string,
  cache: ReturnType<typeof planCache>,
  onChange?: ProjectionChanges,
): void {
  const db = tx.db;
  const {
    existing,
    changed,
    origins,
    imported,
    reshaped,
    transfers,
    growth,
    retired,
  } = cache;
  for (const { messageId, origin } of origins)
    db.update(conversationProjectedMembers)
      .set({ mergeOrigin: origin })
      .where(
        and(
          eq(conversationProjectedMembers.viewer, viewer),
          eq(conversationProjectedMembers.messageId, messageId),
        ),
      )
      .run();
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
        .values({
          viewer,
          messageId,
          address: row.id,
          ordinal,
          mergeOrigin: row.mergeOrigins?.[messageId] ?? null,
        })
        .run();
  }
  onChange?.(changed, retired, imported, reshaped, transfers, growth);
  const generation = { viewer, position, actionPosition: position, permission };
  db.insert(conversationProjectionGeneration)
    .values(generation)
    .onConflictDoUpdate({
      target: conversationProjectionGeneration.viewer,
      set: generation,
    })
    .run();
  const source = readSlackSource(db);
  if (
    source?.status === 'connected' &&
    !source.health.accessIssue &&
    source.identity.slackUserId === viewer
  )
    advanceRetainedGeneration(tx, { viewer, sourceId: source.id }, permission);
}

export function currentSupport(db: ReadDatabase, fact: SupportFact) {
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
  const head = viewerHead(db, viewer);
  if (head) return head.position;
  return (
    db
      .select({ position: conversationProjectionGeneration.position })
      .from(conversationProjectionGeneration)
      .where(eq(conversationProjectionGeneration.viewer, viewer))
      .get()?.position ?? 0
  );
}
export function actionPosition(db: ReadDatabase, viewer: string): number {
  const head = viewerHead(db, viewer);
  if (head) return head.actionPosition;
  return (
    db
      .select({ position: conversationProjectionGeneration.actionPosition })
      .from(conversationProjectionGeneration)
      .where(eq(conversationProjectionGeneration.viewer, viewer))
      .get()?.position ?? 0
  );
}
export function replayNeedsHydration(db: ReadDatabase, viewer: string) {
  const generation = db
    .select({ permission: conversationProjectionGeneration.permission })
    .from(conversationProjectionGeneration)
    .where(eq(conversationProjectionGeneration.viewer, viewer))
    .get();
  // A pre-hash permission marker is a request to repair the legacy cache,
  // even when its committed position already equals the ledger head.
  return !!generation && !/^[a-f0-9]{64}$/.test(generation.permission);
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

export type PlannedReplay = {
  viewer: string;
  rows: Row[];
  liveIntroductions?: ReadonlySet<string>;
  freezes?: { position: number; row: Row }[];
  checkpoint?: typeof conversationReplay.$inferInsert;
  projection?: {
    position: number;
    permission: string;
    edits: ReturnType<typeof planCache>;
  };
};

class RequiresHistoricalReplay extends Error {}

export function projectionAuthority(db: ReadDatabase, viewer: string) {
  const source = readSlackSource(db);
  const connected =
    source?.status === 'connected' && !source.health.accessIssue;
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
    .update(
      JSON.stringify([
        'stored-permissions-merge-origins-v1',
        connected,
        ...access,
      ]),
    )
    .digest('hex');
  return { source, connected, access, permission };
}

/** Warm #86 registration checks authority without reading its checkpoint. */
export function captureRetainedGeneration(
  db: ReadDatabase,
  viewer: string,
  sourceId: string,
) {
  if (viewerHead(db, viewer)) return;
  const marker = readLegacyMarker(db, viewer);
  if (!marker) return;
  const { permission } = projectionAuthority(db, viewer);
  if (marker.permission !== permission) return;
  return {
    authority: replayAuthority(db, sourceId),
    position: marker.position,
    permission,
  };
}

export function currentReplayReader(
  db: ReadDatabase,
  {
    source,
    connected,
    access,
  }: Pick<
    ReturnType<typeof projectionAuthority>,
    'source' | 'connected' | 'access'
  >,
) {
  return (fact: VisibleFact) =>
    (!('ref' in fact) || !fact.ref.startsWith('source-message:')) &&
    connected &&
    (!('ref' in fact) || currentSupport(db, fact)) &&
    fact.sourceId === source?.id &&
    fact.deletion !== 'inferred' &&
    (fact.placeId === null ||
      access.get(
        placeKey({ sourceId: fact.sourceId, placeId: fact.placeId }),
      ) === true);
}

export type ReplayPreparation = {
  viewer: string;
  sourceId: string;
  base: number;
  authority: number;
  through: number;
  pageSize?: number;
  notify: boolean;
};
export type ReplayPlanner = (
  request: ReplayPreparation,
  lane: 'refresh' | 'reply',
  signal: AbortSignal,
) => Promise<PlannedReplay | undefined>;

export function preparedBaseCurrent(
  db: ReadDatabase,
  request: ReplayPreparation,
) {
  const bound = readSlackSource(db);
  return (
    bound?.status === 'connected' &&
    !bound.health.accessIssue &&
    bound.id === request.sourceId &&
    bound.identity.slackUserId === request.viewer &&
    projectionPosition(db, request.viewer) === request.base &&
    replayAuthority(db, request.sourceId) === request.authority
  );
}

/** Run on a committed read connection, never inside the publishing writer. */
export function prepareReplaySnapshot(
  db: ReadDatabase,
  request: ReplayPreparation,
) {
  if (!preparedBaseCurrent(db, request)) return;
  return prepareReplay(
    db,
    request.viewer,
    request.pageSize,
    request.through,
    request.notify,
    'converted',
  );
}

export function replayBase(db: ReadDatabase, viewer: string) {
  const retained = db
    .select()
    .from(conversationProjectionGeneration)
    .where(eq(conversationProjectionGeneration.viewer, viewer))
    .get();
  const staged = viewerHead(db, viewer);
  const coldBootstrap = staged && !staged.serving && !staged.retainsLegacy;
  const generation = staged?.serving
    ? {
        position: staged.position,
        permission: readReplayPermission(
          db,
          viewer,
          staged.serving,
          staged.origin,
        ),
      }
    : coldBootstrap
      ? undefined
      : retained;
  const checkpointKey = eq(conversationReplay.viewer, viewer);
  const position = staged?.serving
    ? staged.position
    : coldBootstrap
      ? 0
      : (db
          .select({ position: conversationReplay.position })
          .from(conversationReplay)
          .where(checkpointKey)
          .get()?.position ?? 0);
  return {
    staged,
    generation,
    position,
    checkpoint() {
      const checkpoint = staged?.serving
        ? unpackReplayState(
            viewer,
            position,
            readReplayState(db, viewer, staged.serving, staged.origin),
          )
        : coldBootstrap
          ? undefined
          : db.select().from(conversationReplay).where(checkpointKey).get();

      return checkpoint;
    },
  };
}

export function prepareReplay(
  db: ReadDatabase,
  viewer: string,
  pageSize?: number,
  cutoff?: number,
  notify = false,
  policy: 'legacy' | 'converted' | 'suffix-only' = 'legacy',
): PlannedReplay {
  // Cache hits are fenced by the ledger and current stored permissions.
  // A connector hold or expired heartbeat does not change the row cohort.
  let head = projectionLedgerHead(db);
  const { source, connected, access, permission } = projectionAuthority(
    db,
    viewer,
  );
  const {
    generation,
    position,
    checkpoint: loadCheckpoint,
  } = replayBase(db, viewer);
  if (cutoff !== undefined) head = Math.max(position, Math.min(head, cutoff));
  if (position === head && !connected) return { viewer, rows: [] };
  if (
    position === head &&
    generation?.position === head &&
    generation.permission === permission
  )
    return {
      viewer,
      rows: policy === 'converted' ? [] : projectionCache(db, viewer),
    };

  const checkpoint = loadCheckpoint();
  // Older checkpoints could have retired rows during a temporary hold. The
  // permission cache key above changes with this replay policy.
  const legacyBasis = !!checkpoint?.basis && 'gates' in checkpoint.basis;
  const legacyOrigins = !!checkpoint?.rows.some((row) => !row.mergeOrigins);
  const normalized = policy === 'converted' && operationPartsReady(db, head);
  function* operations(after: number, through: number): Generator<Operation> {
    if (normalized) {
      yield* normalizedOperations(db, after, through);
      return;
    }
    while (after < through) {
      const page = db
        .select({
          id: conversationHistory.id,
          sequence: conversationHistory.sequence,
          kind: conversationHistory.kind,
          delta: conversationHistory.delta,
        })
        .from(conversationHistory)
        .where(
          and(
            gt(conversationHistory.sequence, after),
            lte(conversationHistory.sequence, through),
          ),
        )
        .orderBy(conversationHistory.sequence)
        .limit(100)
        .all();
      if (!page.length) return;
      for (const operation of page) yield operation;
      after = page.at(-1)!.sequence;
    }
  }
  const prefix = (through: number) => {
    if (policy === 'suffix-only' && position)
      throw new RequiresHistoricalReplay();
    return operations(0, through);
  };
  const state = restore(checkpoint?.basis);
  if (!checkpoint?.basis) {
    // One-time hydration of a checkpoint written before the basis was stored.
    for (const operation of prefix(position))
      apply(state, operation.delta, viewer);
  }
  const admitted = (fact: VisibleFact) => readAt(state, fact);
  const projectedAtCheckpoint =
    checkpoint?.rows.map((row) => ({ ...row, explanations: [] })) ?? [];
  let projected =
    legacyBasis || legacyOrigins
      ? replay(prefix(position), state, viewer, admitted)
      : new RowIndex(projectedAtCheckpoint, state);
  const freezes: NonNullable<PlannedReplay['freezes']> = [];
  const chunkStarted = process.threadCpuUsage();
  const imported: string[] = [];
  let completed = position;
  let count = 0;
  for (const operation of operations(position, head)) {
    if (count === pageSize) break;
    if (pageSize !== undefined && count) {
      const elapsed = process.threadCpuUsage(chunkStarted);
      if (elapsed.user + elapsed.system > 20_000) break;
    }
    completed = operation.sequence;
    count++;
    const { delta } = operation;
    if (notify && operation.kind !== 'placement' && delta.imported)
      for (const { id } of delta.facts ?? []) imported.push(id);
    const accessTransition = delta.access?.some((row) => row.viewer === viewer);
    const eligibilityTransition = changesPastEligibility(state, delta);
    const affected = affectedPlaces(state, delta);
    apply(state, delta, viewer);
    if (!accessTransition && !eligibilityTransition && !affected.size) continue;
    let transition: { before: Row[]; after: Row[] };
    if (accessTransition || eligibilityTransition) {
      const before = projected.all();
      projected = replay(prefix(operation.sequence), state, viewer, admitted);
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
        freezes.push({ position: operation.sequence, row });
  }
  if (pageSize !== undefined) head = completed;
  const prepared: PlannedReplay = { viewer, rows: [], freezes };
  if (!checkpoint?.basis || legacyBasis || legacyOrigins || position !== head) {
    const rows = projected.all().map(({ id, born, members, mergeOrigins }) => ({
      id,
      born,
      members,
      mergeOrigins: mergeOrigins ?? {},
    }));
    const basis = storeBasis(state);
    prepared.checkpoint = { viewer, position: head, rows, basis };
  }
  // Preserve the last cohort across a binding loss; it is never readable
  // until permissions are restored and the projection is reconciled.
  if (!connected) return prepared;

  // Current permissions are read independently of the historical replay.
  const readable = currentReplayReader(db, { source, connected, access });
  const before = projectionCache(db, viewer);
  const rows =
    (generation?.permission === permission &&
    generation.position === position &&
    checkpoint?.basis
      ? advanceProjection(
          operations(position, head),
          restore(checkpoint.basis),
          before,
          state,
          viewer,
          readable,
        )
      : undefined) ?? replay(prefix(head), state, viewer, readable).all();
  const growth = notify
    ? growthSince(db, generation?.position ?? 0, head, state, before, rows)
    : [];
  return {
    ...prepared,
    rows,
    projection: {
      position: head,
      permission,
      edits: planCache(before, rows, imported, growth),
    },
  };
}

export function commitReplay(
  tx: DatabaseTransaction,
  plan: PlannedReplay,
  onChange?: ProjectionChanges,
): Row[] {
  for (const { position, row } of plan.freezes ?? [])
    freeze(tx, plan.viewer, position, row);
  if (plan.checkpoint)
    tx.db
      .insert(conversationReplay)
      .values(plan.checkpoint)
      .onConflictDoUpdate({
        target: conversationReplay.viewer,
        set: plan.checkpoint,
      })
      .run();
  if (plan.projection)
    cacheProjection(
      tx,
      plan.viewer,
      plan.projection.position,
      plan.projection.permission,
      plan.projection.edits,
      onChange,
    );
  return plan.rows;
}

export function project(
  tx: DatabaseTransaction,
  viewer: string,
  onChange?: ProjectionChanges,
  pageSize?: number,
  cutoff?: number,
): Row[] {
  return commitReplay(
    tx,
    prepareReplay(tx.db, viewer, pageSize, cutoff, !!onChange),
    onChange,
  );
}

/** Preserve eager handling of small local changes, never replay old
 * operations in intake if a change requires historical eligibility repair. */
export function projectSuffix(
  tx: DatabaseTransaction,
  viewer: string,
  onChange: ProjectionChanges,
): void {
  try {
    const plan = prepareReplay(
      tx.db,
      viewer,
      100,
      undefined,
      true,
      'suffix-only',
    );
    commitReplay(tx, plan, onChange);
  } catch (error) {
    if (!(error instanceof RequiresHistoricalReplay)) throw error;
  }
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
