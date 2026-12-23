import { createHash } from 'node:crypto';
import { and, eq, type Column } from 'drizzle-orm';
import {
  readConversationPermission,
  currentConversationBinding,
  currentConversationScopeMessages,
  currentConversationRow,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  materialSnapshotAccessible,
  PropertyAccessError,
  type Properties,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { attentionEffective, attentionScopeState } from './schema.js';

export const rowKey = (binding: ConversationBinding, itemId: string) => ({
  viewerId: binding.viewer,
  sourceId: binding.sourceId,
  itemId,
});
export const rowScope = (
  table: { viewerId: Column; sourceId: Column; itemId: Column },
  binding: ConversationBinding,
  itemId: string,
) =>
  and(
    eq(table.viewerId, binding.viewer),
    eq(table.sourceId, binding.sourceId),
    eq(table.itemId, itemId),
  );

export function captureScope(
  tx: DatabaseTransaction,
  properties: Properties,
  binding: ConversationBinding,
  itemId: string,
) {
  return readScope(tx.db, properties, binding, itemId);
}

export function readScope(
  db: ReadDatabase,
  properties: Properties,
  binding: ConversationBinding,
  itemId: string,
) {
  const address = itemId.slice(2);
  const row = currentConversationRow(db, binding, address);
  if (!row) return;
  const readable = currentConversationScopeMessages(db, binding, address);
  if (!readable.length) return;
  try {
    const refs = new Set(readable.flatMap(({ support }) => support));
    const support = [
      ...readConversationPermission(db, properties, binding, row),
      ...[...refs].map((ref) => properties.captureLastKnownEvidence(db, ref)),
    ];
    return {
      itemId,
      ids: readable.map(({ id }) => id).sort(),
      support: [
        ...new Map(support.map((edge) => [edge.materialRef, edge])).values(),
      ],
    };
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}
export type Scope = NonNullable<ReturnType<typeof captureScope>>;

export function updateScope(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  itemId: string,
  ids: string[],
  growth: ReadonlySet<string>,
  reshaped = false,
  initializeOnly = false,
) {
  const prior = tx.db
    .select()
    .from(attentionScopeState)
    .where(rowScope(attentionScopeState, binding, itemId))
    .get();
  if (prior ? initializeOnly : !ids.length) return;
  if (
    prior &&
    !reshaped &&
    JSON.stringify(prior.members) === JSON.stringify(ids)
  )
    return;
  const now = new Set(ids);
  const before = new Set(prior?.members);
  const changed =
    prior &&
    (reshaped ||
      prior.members.some((id) => !now.has(id)) ||
      ids.some((id) => !before.has(id) && !growth.has(id)));
  const next = {
    ...rowKey(binding, itemId),
    generation: (prior?.generation ?? 0) + Number(!!changed),
    members: ids,
  };
  tx.db
    .insert(attentionScopeState)
    .values(next)
    .onConflictDoUpdate({
      target: [
        attentionScopeState.viewerId,
        attentionScopeState.sourceId,
        attentionScopeState.itemId,
      ],
      set: next,
    })
    .run();
}

export function scopeVersion(
  db: ReadDatabase,
  binding: ConversationBinding,
  scope: Scope,
) {
  const generation =
    db
      .select({ n: attentionScopeState.generation })
      .from(attentionScopeState)
      .where(rowScope(attentionScopeState, binding, scope.itemId))
      .get()?.n ?? 0;
  // The source permission epoch fences disconnect/reconnect without turning
  // transient connector holds or ordinary content edits into scope changes.
  const sourceEpoch = scope.support.find(
    ({ materialRef }) =>
      materialRef === 'conversation-source-access:' + binding.sourceId,
  )?.accessEpoch;
  return createHash('sha256')
    .update(
      JSON.stringify([
        'attention-scope/v1',
        binding.viewer,
        binding.sourceId,
        scope.itemId,
        generation,
        sourceEpoch ?? null,
      ]),
    )
    .digest('base64url');
}

/** Final read admission shares the same proof as the effective writer projection. */
export function attentionProjectionReadable(
  db: ReadDatabase,
  items: readonly string[],
) {
  const binding = currentConversationBinding(db);
  if (!binding) return items.length === 0;
  return items.every((id) => {
    const row = db
      .select({ support: attentionEffective.support })
      .from(attentionEffective)
      .where(rowScope(attentionEffective, binding, id))
      .get();
    return (
      !!row && materialSnapshotAccessible(db, row.support, { lastKnown: true })
    );
  });
}
