import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  placeholder,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import {
  placeMaterial,
  readSlackSource,
  slackModelOpen,
  slackHistoryRuns,
  sourceMessages,
  sourcePlaces,
  sourcePlaceAccess,
} from '@accomplice/sources';
import { PropertyAccessError, type Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { sourceMaterial } from '../generated/recipe.js';
import { captureProof, messageRef } from '../identity/proof.js';
import {
  conversationHistory,
  conversationHistoryMembers,
  conversationLiveReplies as liveReplies,
  conversationMembership,
} from '../schema/conversations.js';
import {
  conversationHistoryPageDebt as historyDebt,
  conversationServingMembers as members,
  conversationServingRows as rows,
  conversationServingRetirements as retired,
  conversationServingRetiredMembers as retiredMembers,
  conversationVersionedMembers as versionedMembers,
  conversationVersionedRows as versionedRows,
} from '../schema/replay.js';
import { rowItemId, rowMaterial } from './properties.js';
import { actionDependencyThrough } from './scope-dependencies.js';
import { refreshCut } from './cuts.js';
import { viewerHead } from './replay-store.js';

export interface ConversationBinding {
  viewer: string;
  sourceId: string;
  dispatchAllowed(db: ReadDatabase): boolean;
}
export const conversationProjectionHold = 'conversation-projection';
export const conversationHistoryModelHold = 'conversations-history-import';
export const conversationLiveReplyHold = 'conversation-live-reply-placement';

const candidate = alias(conversationMembership, 'live_reply_candidate');

/** Conservatively fence a model result when a committed own reply can belong
 * to its row but is not yet present in the serving placement. */
export function hasPendingOwnReply(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  if (
    !db
      .select({ id: liveReplies.messageId })
      .from(liveReplies)
      .where(
        and(
          eq(liveReplies.viewer, binding.viewer),
          eq(liveReplies.sourceId, binding.sourceId),
        ),
      )
      .limit(1)
      .get()
  )
    return false;
  return !!db
    .select({ id: liveReplies.messageId })
    .from(members)
    .innerJoin(
      conversationMembership,
      eq(conversationMembership.messageId, members.messageId),
    )
    .innerJoin(
      candidate,
      eq(candidate.conversationId, conversationMembership.conversationId),
    )
    .innerJoin(
      liveReplies,
      and(
        eq(liveReplies.messageId, candidate.messageId),
        eq(liveReplies.viewer, binding.viewer),
        eq(liveReplies.sourceId, binding.sourceId),
      ),
    )
    .where(
      and(eq(members.viewer, binding.viewer), eq(members.address, address)),
    )
    .limit(1)
    .get();
}

export type ActionScopeTarget = {
  addresses: readonly string[];
  /** Undo includes removed members that no longer contribute an address. */
  messages?: readonly string[];
};

/** Certify selected placement paths without scanning intervening operations.
 * A retirement alias includes its own cohort as well as every resolved row. */
export function actionScopeThrough(
  db: ReadDatabase,
  binding: ConversationBinding,
  position: number,
  target: ActionScopeTarget,
) {
  if (!target.addresses.length) return;
  const addresses = new Set(target.addresses);
  const aliases: string[] = [];
  for (const address of target.addresses) {
    if (currentConversationRow(db, binding, address)) continue;
    const destinations = projectedRetirementDestinations(db, binding, address);
    if (!destinations.length) return;
    aliases.push(address);
    for (const row of destinations) addresses.add(row.address);
  }
  return actionDependencyThrough(db, binding.viewer, position, {
    addresses: [...addresses],
    aliases,
    messages: target.messages ?? [],
  });
}

export function actionScopeCovered(
  db: ReadDatabase,
  binding: ConversationBinding,
  position: number,
  target: ActionScopeTarget,
) {
  return (
    position > 0 &&
    actionScopeThrough(db, binding, position, target) === position
  );
}

export function currentConversationBinding(
  db: ReadDatabase,
): ConversationBinding | undefined {
  const source = readSlackSource(db);
  if (source?.status !== 'connected' || source.health.accessIssue) return;
  const sourceId = source.id;
  return {
    viewer: source.identity.slackUserId,
    sourceId,
    dispatchAllowed: (db) => slackModelOpen(db, sourceId),
  };
}
function currentHistory(db: ReadDatabase) {
  const source = readSlackSource(db);
  if (source?.status !== 'connected') return;
  return db
    .select({
      phase: slackHistoryRuns.phase,
      accessBlocked: slackHistoryRuns.accessBlocked,
      admission: slackHistoryRuns.admission,
    })
    .from(slackHistoryRuns)
    .where(eq(slackHistoryRuns.sourceId, source.id))
    .get();
}
export function currentConversationHistoryImport(db: ReadDatabase): boolean {
  const run = currentHistory(db);
  return !!run && run.phase !== 'done' && run.admission !== 'cancelled';
}
export function currentConversationHistoryOwesScope(db: ReadDatabase): boolean {
  const binding = currentConversationBinding(db);
  return !!(
    binding &&
    db
      .select({ through: historyDebt.through })
      .from(historyDebt)
      .where(
        and(
          eq(historyDebt.viewer, binding.viewer),
          eq(historyDebt.sourceId, binding.sourceId),
        ),
      )
      .get()
  );
}

/** Distinguish a safe empty view from a generation that has never been
 * authorized for the current binding. This check reads no reducer data. */
export function currentConversationBootstrapping(db: ReadDatabase): boolean {
  const binding = currentConversationBinding(db);
  if (!binding) return false;
  const head = viewerHead(db, binding.viewer);
  if (head?.sourceId === binding.sourceId)
    return !head.retainsLegacy && head.serving === 0;
  return !!db
    .select({ sequence: conversationHistory.sequence })
    .from(conversationHistory)
    .limit(1)
    .get();
}

/** Startup registered this bridge only after checking the installed
 * checkpoint's binding and authority. It can reuse saved view placements. */
export function currentConversationRetainsLegacy(db: ReadDatabase): boolean {
  const binding = currentConversationBinding(db);
  if (!binding) return false;
  const head = viewerHead(db, binding.viewer);
  return (
    head?.sourceId === binding.sourceId &&
    head.retainsLegacy &&
    head.serving === 0
  );
}
export function currentConversationHistoryAccepting(db: ReadDatabase): boolean {
  const run = currentHistory(db);
  return (
    !!run &&
    run.phase !== 'done' &&
    run.admission === 'active' &&
    !run.accessBlocked
  );
}
export function holdConversationHistoryModels(db: ReadDatabase): boolean {
  if (currentConversationHistoryAccepting(db)) return true;
  const binding = currentConversationBinding(db);
  return !!binding && refreshCut(db, binding)?.releaseModels === true;
}

/** True while the model drain still owes this consumer a change notice for
 * the row. Work started before the notice would be repeated after it. */
export function conversationModelNoticePending(
  db: ReadDatabase,
  binding: { viewer: string; sourceId: string },
  address: string,
  consumer: string,
): boolean {
  return !!db.get(sql`
    SELECT 1 FROM conversation_model_backlog
    WHERE viewer = ${binding.viewer} AND source_id = ${binding.sourceId}
      AND address = ${address} AND retired = 0 AND consumer_after < ${consumer}
  `);
}

export function currentConversationRow(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  return db
    .select()
    .from(rows)
    .where(and(eq(rows.viewer, binding.viewer), eq(rows.address, address)))
    .get();
}

export function currentConversationPage(
  db: ReadDatabase,
  binding: ConversationBinding,
  after: string,
  limit: number,
) {
  return db
    .select({ address: rows.address })
    .from(rows)
    .where(and(eq(rows.viewer, binding.viewer), gt(rows.address, after)))
    .orderBy(rows.address)
    .limit(limit)
    .all();
}

const messageFields = {
  address: members.address,
  origin: members.mergeOrigin,
  id: sourceMessages.id,
  author: sourceMessages.author,
  at: sourceMessages.sourceTime,
  timestamp: sourceMessages.timestamp,
  version: sourceMessages.materialVersion,
  deleted: sourceMessages.deleted,
  missing: sourceMessages.originalMissing,
  text: sourceMessages.text,
  placeId: sourceMessages.placeId,
  mentions: sourceMessages.mentions,
};
type ScopeOwner = Pick<ConversationBinding, 'sourceId' | 'viewer'>;

function placePermission(binding: ScopeOwner) {
  return and(
    eq(sourcePlaceAccess.sourceId, binding.sourceId),
    eq(sourcePlaceAccess.place, sourceMessages.placeId),
    eq(sourcePlaceAccess.viewer, binding.viewer),
    eq(sourcePlaceAccess.visible, true),
  );
}

/** A retained row is not itself authority after a membership withdrawal. */
export function currentConversationHasReadableMember(
  db: ReadDatabase,
  binding: ScopeOwner,
  address: string,
) {
  return !!db
    .select({ id: members.messageId })
    .from(members)
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .innerJoin(sourcePlaceAccess, placePermission(binding))
    .where(
      and(
        eq(members.viewer, binding.viewer),
        eq(members.address, address),
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(sourceMessages.deleted, false),
      ),
    )
    .limit(1)
    .get();
}

/** Resolve an exact owner or the current destinations of a retired cohort
 * from a caller-fenced generation. This does not scan the projection or
 * follow a saved redirect. Recheck source permission before exposing IDs. */
export function projectedConversationScope(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  const resolve = projectedScopeLookup(db, binding);
  const current = resolve(address);
  if (current) return { kind: 'row', scope: current } as const;
  const destinations = projectedRetirementDestinations(db, binding, address, 2);
  if (destinations.length > 1) return { kind: 'ambiguous' } as const;
  const target = destinations[0] && resolve(destinations[0].address);
  return target
    ? ({ kind: 'row', scope: target } as const)
    : ({ kind: 'not_found' } as const);
}

export function projectedScopeLookup(
  db: ReadDatabase,
  binding: ConversationBinding,
) {
  return (address: string) => {
    const messageIds = db
      .select({ id: members.messageId })
      .from(members)
      .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
      .innerJoin(sourcePlaceAccess, placePermission(binding))
      .where(and(projectedMembership(binding), eq(members.address, address)))
      .orderBy(members.ordinal)
      .all()
      .map(({ id }) => id);
    if (messageIds.length)
      return Object.freeze({ address, messageIds: Object.freeze(messageIds) });
  };
}

const projectedMembership = (binding: ConversationBinding) =>
  and(
    eq(members.viewer, binding.viewer),
    eq(sourceMessages.sourceId, binding.sourceId),
    sql`json_extract(${sourceMessages.sourceVersion}, '$.kind') <> 'inferred-deleted'`,
  );

export function projectedRetirementDestinations(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
  limit?: number,
) {
  const query = db
    .select({ address: members.address })
    .from(retired)
    .innerJoin(
      retiredMembers,
      and(
        eq(retiredMembers.viewer, retired.viewer),
        eq(retiredMembers.address, retired.address),
        eq(retiredMembers.position, retired.retired),
      ),
    )
    .innerJoin(
      members,
      and(
        eq(members.viewer, retiredMembers.viewer),
        eq(members.messageId, retiredMembers.messageId),
      ),
    )
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .innerJoin(sourcePlaceAccess, placePermission(binding))
    .where(
      and(
        projectedMembership(binding),
        eq(retired.viewer, binding.viewer),
        eq(retired.address, address),
      ),
    )
    .groupBy(members.address);
  return limit === undefined ? query.all() : query.limit(limit).all();
}

function readableMessages(db: ReadDatabase, binding: ConversationBinding) {
  return db
    .select(messageFields)
    .from(members)
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .innerJoin(sourcePlaceAccess, placePermission(binding));
}

function describe<T extends { id: string; placeId: string; deleted: boolean }>(
  binding: ConversationBinding,
  message: T,
) {
  const placeRef = placeMaterial({
    sourceId: binding.sourceId,
    identifier: message.placeId,
  });
  return {
    ...message,
    materialRef: messageRef(message.id),
    placeRef,
    support: message.deleted ? [placeRef] : [messageRef(message.id), placeRef],
  };
}

/** Keyed current placement lookup; never follows a saved address. */
export function currentConversationAddress(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  return db
    .select({ address: members.address })
    .from(members)
    .where(and(eq(members.viewer, binding.viewer), eq(members.messageId, id)))
    .get()?.address;
}

export function currentConversationMessage(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  const message = readableMessages(db, binding)
    .where(
      and(
        eq(members.viewer, binding.viewer),
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(members.messageId, id),
      ),
    )
    .get();
  return message && describe(binding, message);
}

export function currentConversationMessages(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  return readableMessages(db, binding)
    .where(
      and(
        eq(members.viewer, binding.viewer),
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(members.address, address),
      ),
    )
    .orderBy(members.ordinal)
    .all()
    .map((message) => describe(binding, message));
}

/** Reuse the indexed lookups, not their results, within one view read scope. */
export function currentConversationViewLookups(
  db: ReadDatabase,
  binding: ConversationBinding,
) {
  const address = placeholder('address');
  const current = (at: typeof address | typeof rows.address) =>
    and(
      eq(members.viewer, binding.viewer),
      eq(sourceMessages.sourceId, binding.sourceId),
      eq(members.address, at),
      eq(sourceMessages.deleted, false),
    );
  const placeAccess = placePermission(binding);
  const permittedMessage = (at: typeof address | typeof rows.address) =>
    db
      .select({ found: sql<number>`1` })
      .from(members)
      .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
      .innerJoin(sourcePlaceAccess, placeAccess)
      .where(current(at));
  const visibleRow = db
    .select({ found: sql<number>`1` })
    .from(rows)
    .where(
      and(
        eq(rows.viewer, binding.viewer),
        eq(rows.address, address),
        exists(permittedMessage(address)),
      ),
    )
    .prepare();
  const firstReadableText = db
    .select({ text: sourceMessages.text })
    .from(members)
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .innerJoin(sourcePlaceAccess, placeAccess)
    .where(and(current(address), eq(sourceMessages.originalMissing, false)))
    .orderBy(members.ordinal)
    .limit(1)
    .prepare();
  const head = viewerHead(db, binding.viewer);
  const staged =
    head?.sourceId === binding.sourceId && head.serving && !head.retainsLegacy
      ? head
      : undefined;
  return {
    visible: (address: string) => visibleRow.get({ address }) !== undefined,
    allVisible(addresses: readonly string[]) {
      // The per-page survivor check has the same witness as a single read.
      // Batch indexed address probes instead of crossing JS/SQLite for each row.
      for (let i = 0; i < addresses.length; i += 64) {
        const page = addresses.slice(i, i + 64);
        if (staged) {
          // SQLite can pick the generation-range index inside the UNION
          // serving view for a correlated address, rescanning the serving
          // population for each requested row. Probe the same interval and
          // live authority predicates directly from the address index. Only
          // non-legacy roots can omit the legacy overlay/fallback arm.
          const missing =
            db.get(sql`SELECT 1 FROM json_each(${JSON.stringify(page)}) requested
            WHERE NOT EXISTS (
              SELECT 1 FROM ${versionedRows} r
              WHERE r.viewer = ${binding.viewer} AND r.address = requested.value
                AND r.from_generation BETWEEN ${staged.origin} AND ${staged.serving}
                AND (r.until_generation IS NULL OR r.until_generation > ${staged.serving})
                AND r.removed = 0
            ) OR NOT EXISTS (
              SELECT 1 FROM ${versionedMembers} m INDEXED BY conversation_versioned_member_address
              JOIN ${sourceMessages} ON ${sourceMessages.id} = m.message_id
              JOIN ${sourcePlaceAccess} ON ${placeAccess}
              WHERE m.viewer = ${binding.viewer} AND m.address = requested.value
                AND m.from_generation BETWEEN ${staged.origin} AND ${staged.serving}
                AND (m.until_generation IS NULL OR m.until_generation > ${staged.serving})
                AND m.removed = 0 AND ${sourceMessages.sourceId} = ${binding.sourceId}
                AND ${sourceMessages.deleted} = 0
            ) LIMIT 1`);
          if (missing) return false;
          continue;
        }
        const found = db
          .select({ address: rows.address })
          .from(rows)
          .where(
            and(
              eq(rows.viewer, binding.viewer),
              inArray(rows.address, page),
              exists(permittedMessage(rows.address)),
            ),
          )
          .all();
        if (found.length !== new Set(page).size) return false;
      }
      return true;
    },
    firstText: (address: string) => firstReadableText.get({ address })?.text,
  };
}

/** An authorized tombstone may outlive its placement. Unlike an inaccessible
 * or unplaced live message, it cannot contribute a current row to an undo. */
export function currentConversationScopeMember(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  const entry = db
    .select({ address: members.address, deleted: sourceMessages.deleted })
    .from(sourceMessages)
    .innerJoin(sourcePlaceAccess, placePermission(binding))
    .leftJoin(
      members,
      and(
        eq(members.viewer, binding.viewer),
        eq(members.messageId, sourceMessages.id),
      ),
    )
    .where(
      and(
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(sourceMessages.id, id),
      ),
    )
    .get();
  if (entry?.deleted) return { kind: 'removed' } as const;
  if (entry?.address)
    return { kind: 'current', address: entry.address } as const;
}

/** Readable membership for a personal action needs no source body. */
export function currentConversationScopeMessages(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  return db
    .select({
      id: sourceMessages.id,
      placeId: sourceMessages.placeId,
      deleted: sourceMessages.deleted,
    })
    .from(members)
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .innerJoin(sourcePlaceAccess, placePermission(binding))
    .where(
      and(
        eq(members.viewer, binding.viewer),
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(members.address, address),
        eq(sourceMessages.deleted, false),
      ),
    )
    .orderBy(members.ordinal)
    .all()
    .map((message) => describe(binding, message));
}

/** Full row proof, including inherited place access, is not a prompt manifest. */
export function captureConversationPermission(
  tx: DatabaseTransaction,
  properties: Properties,
  binding: ConversationBinding,
  row: NonNullable<ReturnType<typeof currentConversationRow>>,
) {
  const itemId = rowItemId(row.address);
  const capture = (ref: string) => properties.captureLastKnownMaterial(tx, ref);
  const edges = [
    capture(rowMaterial(itemId)),
    capture(sourceMaterial(binding.sourceId)),
  ];
  for (const input of row.explanations.flat()) {
    const proof = captureProof(tx, properties, binding.viewer, input, true);
    if (!proof) throw new PropertyAccessError();
    edges.push(proof);
    const parent = properties.materialVisibility(tx.db, proof.materialRef);
    if (parent) edges.push(capture(parent));
  }
  return edges;
}

/** Current channel identity and permission, never an opaque place alias. */
export function currentConversationPlace(
  db: ReadDatabase,
  binding: ConversationBinding,
  identifier: string,
  key: 'native' | 'opaque' = 'native',
) {
  return db
    .select({
      id: sourcePlaces.id,
      kind: sourcePlaces.type,
      name: sourcePlaces.name,
      identifier: sourcePlaces.identifier,
    })
    .from(sourcePlaces)
    .innerJoin(
      sourcePlaceAccess,
      and(
        eq(sourcePlaceAccess.sourceId, sourcePlaces.sourceId),
        eq(sourcePlaceAccess.place, sourcePlaces.identifier),
        eq(sourcePlaceAccess.viewer, binding.viewer),
        eq(sourcePlaceAccess.visible, true),
      ),
    )
    .where(
      and(
        eq(sourcePlaces.sourceId, binding.sourceId),
        eq(
          key === 'native' ? sourcePlaces.identifier : sourcePlaces.id,
          identifier,
        ),
        eq(sourcePlaces.removed, false),
      ),
    )
    .get();
}

/** Stable accepted order, independent of wall-clock time and of model admission. */
export function conversationHistoryPosition(db: ReadDatabase): number {
  return (
    db
      .select({ position: conversationHistory.sequence })
      .from(conversationHistory)
      .orderBy(desc(conversationHistory.sequence))
      .limit(1)
      .get()?.position ?? 0
  );
}

export function conversationIntroductionPosition(
  db: ReadDatabase,
  messageId: string,
) {
  return db
    .select({ position: conversationHistoryMembers.sequence })
    .from(conversationHistoryMembers)
    .where(
      and(
        eq(conversationHistoryMembers.messageId, messageId),
        isNull(conversationHistoryMembers.beforeConversation),
      ),
    )
    .orderBy(conversationHistoryMembers.sequence)
    .limit(1)
    .get()?.position;
}

/** Source authorship can be resolved before placement, without reading content. */
export function conversationMessageAuthor(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  return db
    .select({ author: sourceMessages.author })
    .from(sourceMessages)
    .where(
      and(
        eq(sourceMessages.sourceId, binding.sourceId),
        eq(sourceMessages.id, id),
        eq(sourceMessages.deleted, false),
      ),
    )
    .get()?.author;
}
