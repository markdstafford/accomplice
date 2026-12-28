import { captureOrder } from '../ai-order.js';
import { and, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  conversationHistoryMembers,
  conversationProjectionGeneration,
  conversationProjectedMembers,
  conversationProjectedRows,
} from '../schema/conversations.js';
import { browseCoverage, certifyBrowseRouting } from '../identity/routing.js';
import { grouped, partition, placeKey } from '../units/partition.js';
import type { Facts, Retirement, Row } from './replay.js';

export function projectionCache(db: ReadDatabase, viewer: string): Row[] {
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
  fullRetirement?: true;
}

export interface VisibleGrowth {
  address: string;
  messageId: string;
  parents: readonly string[];
}

export function growthSince(
  db: ReadDatabase,
  position: number,
  state: Pick<Facts, 'messages' | 'byPlace' | 'neighborhoods'>,
  before: Row[],
  after: Row[],
  through?: number,
): VisibleGrowth[] {
  if (!before.length) return [];
  const newIds = new Set(
    db
      .select({ id: conversationHistoryMembers.messageId })
      .from(conversationHistoryMembers)
      .where(
        and(
          gt(conversationHistoryMembers.sequence, position),
          through === undefined
            ? undefined
            : lte(conversationHistoryMembers.sequence, through),
          isNull(conversationHistoryMembers.beforeConversation),
        ),
      )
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

export function projectionDiff(
  before: Row[],
  rows: Row[],
  imported: readonly string[],
  growth: readonly VisibleGrowth[],
) {
  const existing = new Map(before.map((row) => [row.id, row]));
  const originChanges: [string, string | null][] = [];
  const changed = rows.filter((row) => {
    const before = existing.get(row.id);
    if (!before) return true;
    if (
      before.born !== row.born ||
      JSON.stringify([before.members, before.explanations]) !==
        JSON.stringify([row.members, row.explanations])
    )
      return true;
    // Origin-only hydration is not a cohort change for observers.
    for (const messageId of row.members) {
      const origin = row.mergeOrigins?.[messageId] ?? null;
      if (origin !== (before.mergeOrigins?.[messageId] ?? null))
        originChanges.push([messageId, origin]);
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
  const retired = [...existing.values()].filter((row) => !active.has(row.id));
  return {
    changed,
    retired,
    imported,
    reshaped,
    transfers,
    growth,
    existing,
    originChanges,
  };
}

type ProjectionDiff = ReturnType<typeof projectionDiff>;
export function observe(diff: ProjectionDiff, onChange?: ProjectionChanges) {
  const { changed, retired, imported, reshaped, transfers, growth } = diff;
  onChange?.(changed, retired, imported, reshaped, transfers, growth);
}

export function cacheProjection(
  tx: DatabaseTransaction,
  viewer: string,
  position: number,
  permission: string,
  rows: Row[],
  onChange?: ProjectionChanges,
  imported: readonly string[] = [],
  growthBasis?: {
    position: number;
    state: Pick<Facts, 'messages' | 'byPlace' | 'neighborhoods'>;
  },
): void {
  const db = tx.db;
  const before = projectionCache(db, viewer);
  const growth = growthBasis
    ? growthSince(db, growthBasis.position, growthBasis.state, before, rows)
    : [];
  const diff = projectionDiff(before, rows, imported, growth);
  const { changed, existing, originChanges } = diff;
  const updateOrder = captureOrder(
    tx,
    viewer,
    [...existing.keys()],
    diff.transfers,
  );
  for (const [messageId, mergeOrigin] of originChanges)
    db.update(conversationProjectedMembers)
      .set({ mergeOrigin })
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
  updateOrder(changed.map(({ id }) => id));
  observe(diff, onChange);
  writeGeneration(tx, viewer, position, permission);
}

export function writeGeneration(
  tx: DatabaseTransaction,
  viewer: string,
  position: number,
  permission: string,
) {
  const db = tx.db;
  const generation = { viewer, position, permission };
  db.insert(conversationProjectionGeneration)
    .values(generation)
    .onConflictDoUpdate({
      target: conversationProjectionGeneration.viewer,
      set: generation,
    })
    .run();
  if (browseCoverage(db)?.certification) certifyBrowseRouting(tx);
}

/** Compare keys and encode row/member/retirement writes before admission. */
export function prepareProjectionBatches(
  before: Row[],
  rows: Row[],
  diff: ProjectionDiff,
  retirements: Retirement[],
) {
  const oldRows = new Map(before.map((row) => [row.id, row]));
  const oldMembers = new Map(
    before.flatMap(({ id, members, mergeOrigins }) =>
      members.map(
        (messageId, ordinal) =>
          [
            messageId,
            [id, ordinal, mergeOrigins?.[messageId] ?? null],
          ] as const,
      ),
    ),
  );
  const removedRows = diff.retired.map(({ id }) => id);
  const changedRows = diff.changed.flatMap(({ id, born, explanations }) => {
    const old = oldRows.get(id);
    return old?.born === born &&
      JSON.stringify(old.explanations) === JSON.stringify(explanations)
      ? []
      : [[id, born, explanations]];
  });
  const changedMembers: [string, string, number, string | null][] = [];
  for (const row of rows) {
    for (const [ordinal, message] of row.members.entries()) {
      const origin = row.mergeOrigins?.[message] ?? null;
      const old = oldMembers.get(message);
      if (!old || old[0] !== row.id || old[1] !== ordinal || old[2] !== origin)
        changedMembers.push([message, row.id, ordinal, origin]);
      oldMembers.delete(message);
    }
  }
  const lastRetirement = new Map(
    retirements.map(({ sequence, row }) => [row.id, sequence]),
  );
  const retirementMembers = retirements.flatMap(({ sequence, row }) =>
    row.members.map((id) => [row.id, sequence, id]),
  );
  return {
    removedRows: removedRows.length && JSON.stringify(removedRows),
    removedMembers: oldMembers.size && JSON.stringify([...oldMembers.keys()]),
    changedRows: changedRows.length && JSON.stringify(changedRows),
    changedMembers: changedMembers.length && JSON.stringify(changedMembers),
    retirements: lastRetirement.size && JSON.stringify([...lastRetirement]),
    retirementMembers:
      retirementMembers.length && JSON.stringify(retirementMembers),
  };
}

export function applyProjectionBatches(
  tx: DatabaseTransaction,
  viewer: string,
  batch: ReturnType<typeof prepareProjectionBatches>,
) {
  const db = tx.db;
  // JSON binds contain only prepared identifiers, positions and proof versions.
  // Each statement changes only the keys selected outside the writer.
  if (batch.removedMembers)
    db.run(sql`
    DELETE FROM conversation_projected_members WHERE viewer = ${viewer}
    AND message_id IN (SELECT value FROM json_each(${batch.removedMembers}))
  `);
  if (batch.changedRows)
    db.run(sql`
    INSERT INTO conversation_projected_rows (viewer, address, born, explanations)
    SELECT ${viewer}, value->>0, value->>1, value->2 FROM json_each(${batch.changedRows}) WHERE true
    ON CONFLICT (viewer, address) DO UPDATE SET born = excluded.born, explanations = excluded.explanations
  `);
  if (batch.changedMembers)
    db.run(sql`
    INSERT INTO conversation_projected_members (viewer, message_id, address, ordinal, merge_origin)
    SELECT ${viewer}, value->>0, value->>1, value->>2, value->>3 FROM json_each(${batch.changedMembers}) WHERE true
    ON CONFLICT (viewer, message_id) DO UPDATE SET
      address = excluded.address, ordinal = excluded.ordinal, merge_origin = excluded.merge_origin
  `);
  if (batch.removedRows)
    db.run(sql`
    DELETE FROM conversation_projected_rows WHERE viewer = ${viewer}
    AND address IN (SELECT value FROM json_each(${batch.removedRows}))
  `);
  if (batch.retirements)
    db.run(sql`
    INSERT INTO conversation_addresses (viewer, address, retired)
    SELECT ${viewer}, value->>0, value->>1 FROM json_each(${batch.retirements}) WHERE true
    ON CONFLICT (viewer, address) DO UPDATE SET retired = excluded.retired
  `);
  if (batch.retirementMembers)
    db.run(sql`
    INSERT INTO conversation_address_members (viewer, address, position, message_id)
    SELECT ${viewer}, value->>0, value->>1, value->>2 FROM json_each(${batch.retirementMembers})
  `);
}
