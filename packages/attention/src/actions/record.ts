import { sourceMaterialPermissions } from '@accomplice/sources';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { extendedItemAttention } from '@accomplice/contract';
import {
  currentConversationBinding,
  currentConversationMessage,
  type ConversationBinding,
} from '@accomplice/conversations';
import { materialSnapshotAccessible } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { PropertyAccessError } from '@accomplice/properties';
import { expandReply } from './reply-record.js';
import {
  attentionActions as actions,
  attentionActionMembers as memberships,
  type Snapshot,
} from './schema.js';

const snapshot = z.strictObject({
  itemId: z.string(),
  detail: extendedItemAttention,
  members: z.array(z.string()),
  support: z.array(
    z.strictObject({
      materialRef: z.string(),
      observedVersion: z.int().nonnegative(),
      accessEpoch: z.int().nonnegative(),
      visibilityEpoch: z.int().nonnegative().optional(),
      sourceGateGeneration: z.int().nonnegative().optional(),
    }),
  ),
});
type Action = typeof actions.$inferSelect;

const key = (binding: ConversationBinding, actionId: string) =>
  and(
    eq(actions.viewerId, binding.viewer),
    eq(actions.sourceId, binding.sourceId),
    eq(actions.actionId, actionId),
  );

export function beginAction(
  tx: DatabaseTransaction,
  action: Omit<Action, 'snapshots' | 'replyScopeSequence'>,
  scopes: { itemId: string; ids: string[] }[],
) {
  tx.db
    .insert(actions)
    .values({ ...action, snapshots: [] })
    .run();
  for (const { itemId, ids } of scopes)
    for (const messageId of ids)
      tx.db
        .insert(memberships)
        .values({
          viewerId: action.viewerId,
          sourceId: action.sourceId,
          actionId: action.actionId,
          itemId,
          messageId,
        })
        .run();
}

export function finishAction(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  actionId: string,
  snapshots: Snapshot[],
) {
  tx.db
    .update(actions)
    .set({ snapshots: z.array(snapshot).min(1).parse(snapshots) })
    .where(key(binding, actionId))
    .run();
}
export function alreadyReplied(
  db: ReadDatabase,
  binding: ConversationBinding,
  id: string,
) {
  return !!db
    .select({ id: actions.actionId })
    .from(actions)
    .where(
      and(
        eq(actions.viewerId, binding.viewer),
        eq(actions.sourceId, binding.sourceId),
        eq(actions.sourceMessage, id),
      ),
    )
    .get();
}

function visibleSnapshots(
  db: ReadDatabase,
  binding: ConversationBinding,
  action: Action,
  publication = false,
) {
  const compact = action.replyScopeSequence;
  const parts =
    compact === null
      ? action.snapshots
      : [
          expandReply(
            db,
            binding,
            action.itemId,
            compact,
            z
              .strictObject({
                detail: extendedItemAttention,
                rules: z.array(z.string()),
                importanceRules: z.array(z.string()),
              })
              .parse(action.snapshots),
          ),
        ];
  const parsed = z.array(snapshot).parse(parts);
  const permits =
    publication &&
    sourceMaterialPermissions(
      db,
      binding,
      parsed.flatMap(({ support }) =>
        support.map(({ materialRef }) => materialRef),
      ),
    );
  return parsed.map((part) => {
    const members = part.members.filter((id) => {
      const message = currentConversationMessage(db, binding, id);
      return message && !message.deleted;
    });
    return {
      itemId: part.itemId,
      members,
      detail:
        members.length === part.members.length &&
        (!permits ||
          part.support.every(({ materialRef }) => permits(materialRef))) &&
        materialSnapshotAccessible(db, part.support, { lastKnown: true })
          ? part.detail
          : null,
    };
  });
}

/** Internal history; never returns the raw historical support or hidden message IDs. */
export function readAttentionHistory(db: ReadDatabase, itemId: string) {
  const binding = currentConversationBinding(db);
  if (!binding) return [];
  return db
    .select()
    .from(actions)
    .where(
      and(
        eq(actions.viewerId, binding.viewer),
        eq(actions.sourceId, binding.sourceId),
        eq(actions.itemId, itemId),
      ),
    )
    .orderBy(actions.sequence, actions.kind)
    .all()
    .flatMap((action) => {
      const parts = visibleSnapshots(db, binding, action)
        .filter(({ members }) => members.length)
        .map(({ itemId, members, detail }) => ({
          // A historical address is not an addressability grant.
          itemId: detail ? itemId : null,
          members,
          detail,
        }));
      return parts.length
        ? [
            {
              actionId: action.actionId,
              kind: action.kind,
              method: action.method,
              occurredAt: action.occurredAt,
              recordedAt: action.recordedAt,
              sequence: action.sequence,
              dwellMs: action.dwellMs,
              parts,
            },
          ]
        : [];
    });
}

/** Check the saved action proof against current committed authorization. */
export function attentionActionReadable(db: ReadDatabase, actionId: string) {
  const binding = currentConversationBinding(db);
  if (!binding) return false;
  const action = db.select().from(actions).where(key(binding, actionId)).get();
  if (!action) return false;
  try {
    const parts = visibleSnapshots(db, binding, action, true);
    return !!parts.length && parts.every(({ detail }) => detail !== null);
  } catch (error) {
    if (error instanceof PropertyAccessError) return false;
    throw error;
  }
}
