import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import {
  knownPlaceType,
  sourceMessages,
  sourcePlaces,
} from '@accomplice/sources';
import type { DatabaseTransaction } from '@accomplice/store';
import type { Gaps } from '../tuning.js';
import {
  conversationNeighborhoods,
  conversationUnits,
  conversationMembership,
  conversations,
} from '../schema/conversations.js';
import {
  Components,
  continueIdentities,
  type Identity,
} from '../identity/components.js';
import {
  activeEdges,
  fact,
  nextCreationOrder,
  recordAssignments,
  recordMembership,
  recordOperation,
  type Membership,
  type StoredMessage,
} from '../identity/storage.js';
import {
  compareSource,
  grouped,
  partition,
  placeKey,
  ticks,
  type Neighborhood,
  type Unit,
} from './partition.js';
import { connectEdge } from '../identity/grouping.js';
import { closestMember, structuralParts } from './boundaries.js';
import { messageRef } from '../identity/proof.js';
import type { MessageFact } from '../visibility/facts.js';
import { closedUncutOwner } from './extension.js';

function selectPart(
  unit: Unit<StoredMessage>,
  message: StoredMessage,
  prior: ReadonlyMap<string, Membership>,
): string | null {
  const closest = closestMember(
    unit,
    message,
    unit.members.filter((m) => prior.has(m.id)),
  );
  return closest ? prior.get(closest.id)!.part : null;
}

const millis = (time: string) => Number(ticks(time) / 1_000_000_000n);
const unitPlace = (source: string, place: string) =>
  and(
    eq(conversationUnits.sourceId, source),
    eq(conversationUnits.placeId, place),
  );
type Units = typeof conversationUnits.$inferSelect;

function affectedUnits(
  db: DatabaseTransaction['db'],
  message: StoredMessage,
  tuning: Neighborhood,
): Units[] {
  const neighborhood = unitPlace(message.sourceId, message.placeId);
  const selected = new Map<string, Units>();
  const include = (rows: Units[]) => {
    for (const row of rows) selected.set(row.id, row);
  };
  const of = (id: string) =>
    db
      .select({ unit: conversationUnits })
      .from(conversationMembership)
      .innerJoin(
        conversationUnits,
        eq(conversationUnits.id, conversationMembership.unitId),
      )
      .where(eq(conversationMembership.messageId, id))
      .all()
      .map(({ unit }) => unit);
  include(of(message.id));
  if (!tuning.kind) return [...selected.values()];

  const dm = tuning.kind === 'dm' || tuning.kind === 'group-dm';
  const parent =
    !dm && message.parentId && message.parentId !== message.identifier
      ? message.parentId
      : null;
  const threads = !dm
    ? db
        .select()
        .from(conversationUnits)
        .where(
          and(
            neighborhood,
            eq(conversationUnits.kind, 'thread'),
            eq(conversationUnits.key, parent ?? message.identifier),
          ),
        )
        .all()
    : [];
  include(threads);
  if (parent) {
    const root = db
      .select({ id: sourceMessages.id })
      .from(sourceMessages)
      .where(
        and(
          eq(sourceMessages.sourceId, message.sourceId),
          eq(sourceMessages.placeId, message.placeId),
          eq(sourceMessages.identifier, parent),
        ),
      )
      .get();
    if (root) include(of(root.id));
  } else if (!threads.length) {
    const time = millis(message.timestamp);
    const gap = dm ? tuning.dmSegmentGapMs : tuning.runGapMs;
    include(
      db
        .select()
        .from(conversationUnits)
        .where(
          and(
            neighborhood,
            eq(conversationUnits.kind, dm ? 'segment' : 'run'),
            gte(conversationUnits.endMs, Math.max(0, time - gap)),
            lte(
              conversationUnits.startMs,
              Math.min(Number.MAX_SAFE_INTEGER, time + gap),
            ),
          ),
        )
        .all(),
    );
  }
  return [...selected.values()];
}

function unitOfKey(
  db: DatabaseTransaction['db'],
  message: StoredMessage,
  kind: Units['kind'],
  key: string,
) {
  return db
    .select({ id: conversationUnits.id })
    .from(conversationUnits)
    .where(
      and(
        unitPlace(message.sourceId, message.placeId),
        eq(conversationUnits.kind, kind),
        eq(conversationUnits.key, key),
      ),
    )
    .get();
}

function updateUnit(
  db: DatabaseTransaction['db'],
  unit: Units,
  key: string,
  start: string,
  end: string,
) {
  db.update(conversationUnits)
    .set({ key, start, end, startMs: millis(start), endMs: millis(end) })
    .where(eq(conversationUnits.id, unit.id))
    .run();
}

function proveExtension(
  db: DatabaseTransaction['db'],
  message: StoredMessage,
  tuning: Neighborhood,
  candidates: Units[],
) {
  if (!tuning.kind || message.deleted || message.parentId !== null) return;
  if (candidates.length !== 1) return;
  const unit = candidates[0]!;
  const dm = tuning.kind === 'dm' || tuning.kind === 'group-dm';
  if (unit.kind !== (dm ? 'segment' : 'run')) return;
  if (dm && unitOfKey(db, message, 'thread', message.identifier)) return;
  if (
    db
      .select({ id: conversationMembership.messageId })
      .from(conversationMembership)
      .where(eq(conversationMembership.messageId, message.id))
      .get()
  )
    return;

  const time = ticks(message.timestamp);
  const start = ticks(unit.start);
  const end = ticks(unit.end);
  const prepend = time < start;
  if (!prepend && time <= end) return;
  const distance = prepend ? start - time : time - end;
  if (
    distance >
    BigInt(dm ? tuning.dmSegmentGapMs : tuning.runGapMs) * 1_000_000_000n
  )
    return;
  if (prepend && unitOfKey(db, message, unit.kind, message.identifier)) return;

  const owner = closedUncutOwner(db, unit.id);
  if (!owner) return;
  // The key is the exact earliest source identifier, not the indexed start
  // millisecond. An append must wake its existing anchored grouping part.
  const anchor = prepend
    ? message.id
    : db
        .select({ id: sourceMessages.id })
        .from(sourceMessages)
        .innerJoin(
          conversationMembership,
          eq(conversationMembership.messageId, sourceMessages.id),
        )
        .where(
          and(
            eq(sourceMessages.sourceId, unit.sourceId),
            eq(sourceMessages.placeId, unit.placeId),
            eq(sourceMessages.identifier, unit.key),
            eq(sourceMessages.timestamp, unit.start),
            eq(conversationMembership.unitId, unit.id),
          ),
        )
        .get()?.id;
  if (!anchor) return;
  return { unit, owner, anchor, prepend };
}

export type PlacementResult =
  | false
  | {
      topology: boolean;
      simplePart?: { unit: string; anchor: string };
    };

export function place(
  tx: DatabaseTransaction,
  sourceId: string,
  placeId: string,
  gaps: Gaps,
  revision: number,
  now: number,
  invalidate: (tx: DatabaseTransaction, dependencies: string[]) => void,
  changed?: string,
  exclude?: string,
  unitsChanged?: (tx: DatabaseTransaction, ids: string[]) => void,
  imported = false,
  arrival?: { seeded: boolean },
): PlacementResult {
  const db = tx.db;
  const key = and(
    eq(conversationNeighborhoods.sourceId, sourceId),
    eq(conversationNeighborhoods.placeId, placeId),
  );
  const previousTuning = db
    .select()
    .from(conversationNeighborhoods)
    .where(key)
    .get();
  const kind =
    knownPlaceType(
      db
        .select({
          type: sourcePlaces.type,
          referenceOnly: sourcePlaces.referenceOnly,
        })
        .from(sourcePlaces)
        .where(
          and(
            eq(sourcePlaces.sourceId, sourceId),
            eq(sourcePlaces.identifier, placeId),
          ),
        )
        .get(),
    ) ?? null;
  const tuning = { kind, ...gaps };
  const tuningChanged = !isDeepStrictEqual(previousTuning?.tuning, tuning);
  const changedMessage = changed
    ? db
        .select()
        .from(sourceMessages)
        .where(eq(sourceMessages.id, changed))
        .get()
    : undefined;
  const oldUnits =
    !tuningChanged && changedMessage
      ? affectedUnits(db, changedMessage, tuning)
      : db
          .select()
          .from(conversationUnits)
          .where(unitPlace(sourceId, placeId))
          .all();
  if (
    arrival?.seeded &&
    changedMessage &&
    !tuningChanged &&
    previousTuning?.revision === revision
  ) {
    const extension = proveExtension(db, changedMessage, tuning, oldUnits);
    if (extension) {
      const { unit, owner, anchor, prepend } = extension;
      updateUnit(
        db,
        unit,
        prepend ? changedMessage.identifier : unit.key,
        prepend ? changedMessage.timestamp : unit.start,
        prepend ? unit.end : changedMessage.timestamp,
      );
      const operation = recordOperation(
        tx,
        'placement',
        'structural',
        now,
        [owner],
        {
          facts: [fact(changedMessage, null)],
          ...(imported ? { imported: true } : {}),
        },
      );
      // Every raw member-ID dependency recorded by rule publication comes
      // with its place key (including tombstones). Other/hidden proof inputs
      // use namespaced material refs, not raw member IDs. Thus the place
      // lookup dirties the same rows as place + all prior cohort members.
      invalidate(tx, [placeKey(changedMessage)]);
      recordMembership(tx, operation, {
        messageId: changedMessage.id,
        unitId: unit.id,
        conversationId: owner,
        part: null,
      });
      unitsChanged?.(tx, [unit.id]);
      return { topology: true, simplePart: { unit: unit.id, anchor } };
    }
  }
  const selection = {
    row: sourceMessages,
    membership: conversationMembership,
    created: conversations.creationOrder,
  };
  const neighborhood =
    !tuningChanged && changedMessage
      ? db
          .select(selection)
          .from(conversationMembership)
          .innerJoin(
            sourceMessages,
            eq(sourceMessages.id, conversationMembership.messageId),
          )
          .innerJoin(
            conversations,
            eq(conversationMembership.conversationId, conversations.id),
          )
          .where(
            inArray(
              conversationMembership.unitId,
              oldUnits.map(({ id }) => id),
            ),
          )
          .all()
      : db
          .select(selection)
          .from(sourceMessages)
          .leftJoin(
            conversationMembership,
            eq(sourceMessages.id, conversationMembership.messageId),
          )
          .leftJoin(
            conversations,
            eq(conversationMembership.conversationId, conversations.id),
          )
          .where(
            and(
              eq(sourceMessages.sourceId, sourceId),
              eq(sourceMessages.placeId, placeId),
              exclude === undefined
                ? undefined
                : ne(sourceMessages.id, exclude),
            ),
          )
          .all();
  if (
    changedMessage &&
    !neighborhood.some(({ row }) => row.id === changedMessage.id)
  )
    neighborhood.push({ row: changedMessage, membership: null, created: null });
  const local = neighborhood.map(({ row }) => row);
  if (!local.length) return false;
  const localIds = new Set(local.map(({ id }) => id));
  const memberships = neighborhood.flatMap(({ membership, created }) =>
    membership && created !== null ? [{ membership, created }] : [],
  );
  const prior = new Map(
    memberships.map(({ membership }) => [membership.messageId, membership]),
  );
  const identityIds = [
    ...new Set(memberships.map(({ membership }) => membership.conversationId)),
  ];
  const external = identityIds.length
    ? db
        .select({
          row: sourceMessages,
          membership: conversationMembership,
          created: conversations.creationOrder,
        })
        .from(conversationMembership)
        .innerJoin(
          sourceMessages,
          eq(sourceMessages.id, conversationMembership.messageId),
        )
        .innerJoin(
          conversations,
          eq(conversationMembership.conversationId, conversations.id),
        )
        .where(inArray(conversationMembership.conversationId, identityIds))
        .all()
        .filter(({ row }) => !localIds.has(row.id))
    : [];

  const identity = new Map<string, Identity>();
  for (const { membership, created } of [...memberships, ...external]) {
    prior.set(membership.messageId, membership);
    identity.set(membership.messageId, {
      id: membership.conversationId,
      born: created,
    });
  }
  const byKey = new Map(
    oldUnits.map((u) => [JSON.stringify([u.kind, u.key]), u]),
  );
  const graph = new Components();
  const placement = new Map<string, { unitId: string; part: string | null }>();
  const facts: MessageFact[] = [];
  const units = partition(local, tuning);
  // The general path may still retain the UUID (for example, a prepend
  // into a unit with a model cut). Prove the one-to-one partition first.
  const only = units.length === 1 ? units[0] : undefined;
  const previous = oldUnits.length === 1 ? oldUnits[0] : undefined;
  const retained =
    arrival &&
    changedMessage &&
    !changedMessage.deleted &&
    !tuningChanged &&
    only &&
    previous &&
    (only.kind === 'run' || only.kind === 'segment') &&
    only.kind === previous.kind &&
    prior.get(changedMessage.id) === undefined &&
    only.members.length > 1 &&
    only.members.every(
      (m) =>
        m.id === changedMessage.id || prior.get(m.id)?.unitId === previous.id,
    ) &&
    only.key !== previous.key &&
    !unitOfKey(db, changedMessage, only.kind, only.key)
      ? previous
      : undefined;
  for (const unit of units) {
    const first = unit.members[0]!;
    const last = unit.members.at(-1)!;
    const existing =
      byKey.get(JSON.stringify([unit.kind, unit.key])) ?? retained;
    const row = {
      id: existing?.id ?? randomUUID(),
      sourceId,
      placeId,
      kind: unit.kind,
      key: unit.key,
      start: first.timestamp,
      end: last.timestamp,
      startMs: millis(first.timestamp),
      endMs: millis(last.timestamp),
    };
    if (existing) {
      if (
        row.start !== existing.start ||
        row.end !== existing.end ||
        row.key !== existing.key
      )
        updateUnit(db, existing, row.key, row.start, row.end);
      byKey.delete(JSON.stringify([existing.kind, existing.key]));
    } else db.insert(conversationUnits).values(row).run();

    for (const m of unit.members) {
      const previous = prior.get(m.id);
      const part = previous ? previous.part : selectPart(unit, m, prior);
      placement.set(m.id, { unitId: row.id, part });
      if (!previous || m.id === changed) facts.push(fact(m, part));
    }
    for (const part of structuralParts(unit, (m) => placement.get(m.id)!.part))
      graph.connect(part.map((m) => m.id));
  }
  const unitTypes = new Map(
    db
      .select({
        id: conversationUnits.id,
        kind: conversationUnits.kind,
        key: conversationUnits.key,
      })
      .from(conversationUnits)
      .where(
        inArray(conversationUnits.id, [
          ...new Set(external.map(({ membership }) => membership.unitId)),
        ]),
      )
      .all()
      .map((unit) => [unit.id, unit]),
  );
  for (const entries of grouped(
    external,
    ({ membership }) => membership.unitId,
  ).values()) {
    const { kind, key } = unitTypes.get(entries[0]!.membership.unitId)!;
    const unit = {
      kind,
      key,
      members: entries.map(({ row }) => row).sort(compareSource),
    };
    for (const part of structuralParts(unit, (m) => prior.get(m.id)!.part))
      graph.connect(part.map(({ id }) => id));
  }

  const messages = new Map(
    [...local, ...external.map(({ row }) => row)].map((m) => [m.id, m]),
  );
  const edges = activeEdges(db, identityIds);
  for (const edge of edges) {
    // Shared cohesion retains evidence edges until an explicit operation
    // closes them. Viewer admission separately checks every proof bundle.
    connectEdge(
      graph,
      edge,
      [...messages.keys()],
      (id) => (placement.get(id) ?? prior.get(id))?.part ?? null,
    );
  }
  const groups = [...grouped(messages.keys(), (id) => graph.root(id)).values()];
  let order: number | undefined;
  const assignments = continueIdentities(identity, groups, messages, () => {
    order ??= nextCreationOrder(db);
    return { id: randomUUID(), born: order++ };
  });
  // A retained rekey still affects every identity the old unit replacement
  // would have touched, even when no existing membership needs a write.
  const changedGroups = assignments.filter((a) =>
    a.members.some(
      (id) =>
        prior.get(id)?.conversationId !== a.id ||
        (placement.has(id) &&
          (prior.get(id)?.unitId !== placement.get(id)!.unitId ||
            placement.get(id)!.unitId === retained?.id)),
    ),
  );
  const revised = changedGroups.length > 0 || tuningChanged || facts.length > 0;
  if (revised) {
    const affected = new Set(
      changedGroups.flatMap((a) => [
        a.id,
        ...a.mergedFrom.map((part) => part.id),
        ...a.members.flatMap((id) => prior.get(id)?.conversationId ?? []),
      ]),
    );
    const affectedMembers = new Set(
      [...prior]
        .filter(([, member]) => affected.has(member.conversationId))
        .map(([id]) => id),
    );
    const structural = changedGroups.length > 0 || tuningChanged;
    const operation = recordOperation(
      tx,
      structural ? 'placement' : 'visibility',
      structural ? 'structural' : 'message-version',
      now,
      [...affected],
      {
        ...(facts.length ? { facts } : {}),
        ...(imported ? { imported: true } : {}),
        ...(tuningChanged
          ? { tuning: { key: placeKey({ sourceId, placeId }), value: tuning } }
          : {}),
      },
    );
    if (changedGroups.length || tuningChanged)
      invalidate(tx, [placeKey({ sourceId, placeId }), ...affectedMembers]);
    recordAssignments(
      tx,
      operation,
      assignments.filter(
        (a) =>
          a.members.some((id) => affectedMembers.has(id)) ||
          changedGroups.includes(a),
      ),
      prior,
      placement,
    );
  }
  for (const unit of byKey.values())
    db.delete(conversationUnits).where(eq(conversationUnits.id, unit.id)).run();
  const row = { sourceId, placeId, tuning, revision };
  db.insert(conversationNeighborhoods)
    .values(row)
    .onConflictDoUpdate({
      target: [
        conversationNeighborhoods.sourceId,
        conversationNeighborhoods.placeId,
      ],
      set: row,
    })
    .run();
  if (revised)
    unitsChanged?.(tx, [
      ...oldUnits.map((u) => u.id),
      ...[...placement.values()].map((m) => m.unitId),
    ]);
  return (
    revised && {
      topology:
        changedGroups.length > 0 ||
        tuningChanged ||
        changedMessage?.deleted === true ||
        (changed !== undefined &&
          edges.some((edge) =>
            edge.proof.some((bundle) =>
              bundle.some((input) => input.materialRef === messageRef(changed)),
            ),
          )),
    }
  );
}
