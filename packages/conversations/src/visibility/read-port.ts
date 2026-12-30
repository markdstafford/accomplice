import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  placeholder,
  sql,
} from 'drizzle-orm';
import {
  placeMaterial,
  readSlackSource,
  slackModelOpen,
  slackHistoryRuns,
  sourceMessages,
  sourcePlaces,
  knownPlaceTypeWhere,
  sourcePlaceAccess,
} from '@accomplice/sources';
import { PropertyAccessError, type Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { sourceMaterial } from '../generated/recipe.js';
import { captureLastKnownProof, messageRef } from '../identity/proof.js';
import {
  conversationAddressMembers as retiredMembers,
  conversationAddresses as retired,
  conversationHistory,
  conversationHistoryMembers,
  conversationProjectionGeneration,
  conversationProjectedMembers as members,
  conversationProjectedRows as rows,
} from '../schema/conversations.js';
import { rowItemId, rowMaterial } from './properties.js';

export interface ConversationBinding {
  viewer: string;
  sourceId: string;
  workspaceId?: string;
  dispatchAllowed(db: ReadDatabase): boolean;
}
export const conversationProjectionHold = 'conversation-projection';

export function currentConversationBinding(
  db: ReadDatabase,
): ConversationBinding | undefined {
  const source = readSlackSource(db);
  if (source?.status !== 'connected' || source.health.accessIssue) return;
  const sourceId = source.id;
  return {
    viewer: source.identity.slackUserId,
    workspaceId: source.identity.workspaceId,
    sourceId,
    dispatchAllowed: (db) => slackModelOpen(db, sourceId),
  };
}
export function currentConversationHistoryImport(db: ReadDatabase): boolean {
  const source = readSlackSource(db);
  if (source?.status !== 'connected') return false;
  const phase = db
    .select({ phase: slackHistoryRuns.phase })
    .from(slackHistoryRuns)
    .where(eq(slackHistoryRuns.sourceId, source.id))
    .get()?.phase;
  return phase !== undefined && phase !== 'done';
}

/** Committed serving position, not the history ledger's current target. */
export function currentConversationPublication(db: ReadDatabase) {
  const binding = currentConversationBinding(db);
  return binding
    ? db
        .select({ position: conversationProjectionGeneration.position })
        .from(conversationProjectionGeneration)
        .where(eq(conversationProjectionGeneration.viewer, binding.viewer))
        .get()?.position
    : undefined;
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
  sourceVersion: sourceMessages.sourceVersion,
  deleted: sourceMessages.deleted,
  missing: sourceMessages.originalMissing,
  text: sourceMessages.text,
  placeId: sourceMessages.placeId,
  mentions: sourceMessages.mentions,
};
function placePermission(
  binding: Pick<ConversationBinding, 'viewer' | 'sourceId'>,
) {
  return and(
    eq(sourcePlaceAccess.sourceId, binding.sourceId),
    eq(sourcePlaceAccess.place, sourceMessages.placeId),
    eq(sourcePlaceAccess.viewer, binding.viewer),
    eq(sourcePlaceAccess.visible, true),
  );
}

/** Resolve an exact owner or the current destinations of a retired cohort
 * from a caller-fenced generation. This does not scan the projection or
 * follow a saved redirect. Recheck source permission before exposing IDs. */
export function projectedConversationScope(
  db: ReadDatabase,
  binding: Pick<ConversationBinding, 'viewer' | 'sourceId'>,
  address: string,
) {
  const visible = and(
    eq(members.viewer, binding.viewer),
    eq(sourceMessages.sourceId, binding.sourceId),
    sql`json_extract(${sourceMessages.sourceVersion}, '$.kind') <> 'inferred-deleted'`,
  );
  const exact = (address: string) => {
    const messageIds = db
      .select({ id: members.messageId })
      .from(members)
      .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
      .innerJoin(sourcePlaceAccess, placePermission(binding))
      .where(and(visible, eq(members.address, address)))
      .orderBy(members.ordinal)
      .all()
      .map(({ id }) => id);
    if (messageIds.length)
      return Object.freeze({ address, messageIds: Object.freeze(messageIds) });
  };
  const current = exact(address);
  if (current) return { kind: 'row', scope: current } as const;

  const destinations = db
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
        visible,
        eq(retired.viewer, binding.viewer),
        eq(retired.address, address),
      ),
    )
    .groupBy(members.address)
    .limit(2)
    .all();
  // An action needs an exact single destination. Do not enumerate split
  // choices or read their memberships just to return the conflict.
  if (destinations.length > 1) return { kind: 'ambiguous' } as const;
  const target = destinations[0] && exact(destinations[0].address);
  return target
    ? ({ kind: 'row', scope: target } as const)
    : ({ kind: 'not_found' } as const);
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

/** Only the columns used for rule publication, in committed structural order.
 * Keep denied members in this read so a partially valid old placement can't
 * be mistaken for a freshly published smaller cohort. */
export function currentConversationRuleMembers(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  return db
    .select({
      id: sourceMessages.id,
      sourceId: sourceMessages.sourceId,
      placeId: sourceMessages.placeId,
      timestamp: sourceMessages.timestamp,
      sourceTime: sourceMessages.sourceTime,
      edited: sourceMessages.edited,
      deleted: sourceMessages.deleted,
      author: sourceMessages.author,
      readable: sourcePlaceAccess.visible,
      revision: sql<string>`json_extract(${sourceMessages.sourceVersion}, '$.kind')`,
    })
    .from(members)
    .innerJoin(sourceMessages, eq(sourceMessages.id, members.messageId))
    .leftJoin(sourcePlaceAccess, placePermission(binding))
    .where(
      and(eq(members.viewer, binding.viewer), eq(members.address, address)),
    )
    .orderBy(members.ordinal)
    .all();
}

/** Reuse the indexed lookups, not their results, within one view read scope. */
export function currentConversationViewLookups(
  db: ReadDatabase,
  binding: ConversationBinding,
) {
  const address = placeholder('address');
  const permittedMessage = conversationViewWitness(binding, sql`${address}`);
  const visibleRow = db
    .select({ found: sql<number>`1` })
    .from(rows)
    .where(
      and(
        eq(rows.viewer, binding.viewer),
        eq(rows.address, address),
        sql`EXISTS (${permittedMessage})`,
      ),
    )
    .prepare();

  return {
    visible: (address: string) => visibleRow.get({ address }) !== undefined,
  };
}

/** Page placements before applying permission/deletion filters. LIMIT on the
 * filtered join would still scan every denied member of a large conversation. */
export function conversationViewCandidatePage(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
  after: number,
) {
  return db.all<{
    ordinal: number;
    id: string | null;
    hasText: number | null;
    place: string | null;
  }>(sql`
    WITH candidates AS MATERIALIZED (
      SELECT ordinal, message_id FROM conversation_projected_members
      WHERE viewer = ${binding.viewer} AND address = ${address} AND ordinal > ${after}
      ORDER BY ordinal LIMIT 32
    )
    SELECT candidates.ordinal, message.id, message.place_id AS place, message.original_missing = 0 AS hasText
    FROM candidates
    LEFT JOIN source_messages AS message
      ON message.id = candidates.message_id
      AND message.source_id = ${binding.sourceId} AND message.deleted = 0
      AND EXISTS (
        SELECT 1 FROM source_place_access AS access
        WHERE access.source_id = ${binding.sourceId} AND access.place = message.place_id
          AND access.viewer = ${binding.viewer} AND access.visible = 1
      )
    ORDER BY candidates.ordinal
  `);
}

export function conversationViewHasRow(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  return (
    db
      .select({ address: rows.address })
      .from(rows)
      .where(and(eq(rows.viewer, binding.viewer), eq(rows.address, address)))
      .get() !== undefined
  );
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
  return readConversationPermission(tx.db, properties, binding, row);
}

export function readConversationPermission(
  db: ReadDatabase,
  properties: Properties,
  binding: ConversationBinding,
  row: NonNullable<ReturnType<typeof currentConversationRow>>,
) {
  const itemId = rowItemId(row.address);
  const capture = (ref: string) => properties.captureLastKnownEvidence(db, ref);
  const edges = [
    capture(rowMaterial(itemId)),
    capture(sourceMaterial(binding.sourceId)),
  ];
  for (const input of row.explanations.flat()) {
    const proof = captureLastKnownProof(db, properties, binding.viewer, input);
    if (!proof) throw new PropertyAccessError();
    edges.push(proof);
    const parent = properties.materialVisibility(db, proof.materialRef);
    if (parent) edges.push(capture(parent));
  }
  return edges;
}

/** Current channel identity and permission, never a place alias. */
export function currentConversationPlace(
  db: ReadDatabase,
  binding: ConversationBinding,
  identifier: string,
  key: 'native' | 'opaque' = 'native',
) {
  return currentConversationPlaces(db, binding, [identifier], key)[0];
}

export function currentConversationPlaces(
  db: ReadDatabase,
  binding: ConversationBinding,
  identifiers: readonly string[],
  key: 'native' | 'opaque' = 'opaque',
) {
  if (!identifiers.length) return [];
  return db
    .select({
      id: sourcePlaces.id,
      kind: sourcePlaces.type,
      name: sourcePlaces.name,
      dmPeer: sourcePlaces.dmPeer,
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
        inArray(
          key === 'native' ? sourcePlaces.identifier : sourcePlaces.id,
          identifiers,
        ),
        eq(sourcePlaces.removed, false),
        knownPlaceTypeWhere(),
      ),
    )
    .all()
    .flatMap((row) =>
      row.kind === 'unknown' ? [] : [{ ...row, kind: row.kind }],
    );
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

/** Take bounded ordinal blocks before applying permission. Each caller has
 * already admitted these row identities in its current read or write. */
export function conversationLeadBlocks(
  db: ReadDatabase,
  binding: ConversationBinding,
  cursors: readonly { address: string; after: number }[],
) {
  return db.all<{
    address: string;
    after: number;
    count: number;
    eligible: string | null;
    firstPlace: string | null;
  }>(sql`
    WITH blocks AS MATERIALIZED (
      SELECT json_extract(input.value, '$.address') AS address, (
        SELECT json_group_array(json_object('id', message_id, 'ordinal', ordinal))
        FROM (
          SELECT message_id, ordinal FROM conversation_projected_members
          WHERE viewer = ${binding.viewer} AND address = json_extract(input.value, '$.address')
            AND ordinal > json_extract(input.value, '$.after')
          ORDER BY ordinal LIMIT 32
        )
      ) AS entries
      FROM json_each(${JSON.stringify(cursors)}) AS input
      CROSS JOIN conversation_projected_rows AS row
        ON row.viewer = ${binding.viewer} AND row.address = json_extract(input.value, '$.address')
    )
    SELECT address, json_array_length(entries) AS count,
      coalesce((SELECT max(json_extract(value, '$.ordinal')) FROM json_each(entries)), -1) AS after,
      (SELECT json_array(message.id, message.place_id)
       FROM json_each(entries) AS member
       CROSS JOIN source_messages AS message ON message.id = json_extract(member.value, '$.id')
       WHERE message.source_id = ${binding.sourceId} AND message.deleted = 0
         AND message.original_missing = 0 AND EXISTS (
           SELECT 1 FROM source_place_access AS access
           WHERE access.source_id = message.source_id AND access.place = message.place_id
             AND access.viewer = ${binding.viewer} AND access.visible = 1
         ) LIMIT 1) AS eligible,
      (SELECT message.place_id
       FROM json_each(entries) AS member
       CROSS JOIN source_messages AS message ON message.id = json_extract(member.value, '$.id')
       WHERE message.source_id = ${binding.sourceId} AND message.deleted = 0 AND EXISTS (
           SELECT 1 FROM source_place_access AS access
           WHERE access.source_id = message.source_id AND access.place = message.place_id
             AND access.viewer = ${binding.viewer} AND access.visible = 1
         ) LIMIT 1) AS firstPlace
    FROM blocks
  `);
}

// EXISTS ignores the selected columns. The batched proof can instead keep
// the concrete witness and invalidate just its indexed input lookups.
function conversationViewWitness(
  binding: ConversationBinding,
  address: ReturnType<typeof sql>,
) {
  return sql`
    SELECT json_array(message.id, message.place_id)
    FROM conversation_projected_members AS member
    JOIN source_messages AS message ON message.id = member.message_id
    JOIN source_place_access AS grant
      ON grant.source_id = ${binding.sourceId} AND grant.place = message.place_id
      AND grant.viewer = ${binding.viewer} AND grant.visible = 1
    WHERE member.viewer = ${binding.viewer} AND member.address = ${address}
      AND message.source_id = ${binding.sourceId} AND message.deleted = 0
    LIMIT 1
  `;
}

/** The same existential visibility predicate, with one concrete witness per
 * requested address. Negative results never contribute reusable counts. */
export function conversationVisibilityWitnesses(
  db: ReadDatabase,
  binding: ConversationBinding,
  addresses: readonly string[],
) {
  return db.all<{ address: string; witness: string | null }>(sql`
    SELECT row.address, (${conversationViewWitness(binding, sql`row.address`)}) AS witness
    FROM json_each(${JSON.stringify(addresses)}) AS input
    CROSS JOIN conversation_projected_rows AS row
      ON row.viewer = ${binding.viewer} AND row.address = input.value
  `);
}
