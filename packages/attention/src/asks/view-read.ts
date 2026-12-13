import { and, eq } from 'drizzle-orm';
import type { ConversationAsks } from '@accomplice/contract';
import {
  currentConversationMessage,
  rowMaterial,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  normalizePropertyDefinition,
  PropertyAccessError,
  readMaterialEvidence,
  readStoredViewProperty,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { attentionAsks } from './schema.js';
import {
  asWire,
  askKey,
  handlingFor,
  ref,
  rowState,
  supportFor,
} from './storage.js';

const pending: ConversationAsks = {
  state: 'pending',
  stale: false,
  checking: false,
};
export const askSnapshot = z.strictObject({
  ids: z.array(z.uuid()).min(1),
  headlineAskId: z.uuid(),
});
const common = {
  itemKind: 'conversation',
  scope: 'personal',
  viewOperations: false,
} as const;
export const askSlot = {
  ...common,
  name: 'asks',
  kind: 'structured',
  origin: 'model',
  schema: askSnapshot,
} as const;
export const askCheckingSlot = {
  ...common,
  name: 'asksChecking',
  kind: 'flag',
  origin: 'rule',
} as const;
const model = normalizePropertyDefinition(askSlot);
const checking = normalizePropertyDefinition(askCheckingSlot);
const material = ({ itemId }: { itemId: string }) => rowMaterial(itemId);

/** Only for a caller-proved, unchanged published cohort. Check the owner
 * slot's support before looking up each admitted ledger entry. */
export function* readPreviewAsks(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  address: string,
): Generator<void, ConversationAsks> {
  const target = ref(address);
  const value = yield* readStoredViewProperty(db, target, model, material);
  if (value.state === 'pending') return pending;
  const owner = rowState(db(), binding.viewer, address);
  yield;
  if (!owner?.acceptedRevision) return pending;
  const ask = (id: string) =>
    db()
      .select()
      .from(attentionAsks)
      .where(
        and(
          askKey(binding.viewer, id),
          eq(attentionAsks.rowItemId, target.itemId),
          eq(attentionAsks.rowRevision, owner.acceptedRevision!),
        ),
      )
      .get();

  const handled: Extract<ReturnType<typeof asWire>, { status: 'handled' }>[] =
    [];
  for (const id of owner.handledIds) {
    const entry = ask(id);
    yield;
    if (entry?.status !== 'handled') continue;
    const handling = handlingFor(db(), entry);
    yield;
    if (!handling?.handledReason) continue;
    let witness = false;
    let valid = true;
    for (const edge of supportFor(db(), entry, handling.ordinal)) {
      if (edge.role === 'witness') {
        const message =
          edge.materialRef.startsWith('source-message:') &&
          currentConversationMessage(db(), binding, edge.materialRef.slice(15));
        if (
          !message ||
          message.deleted ||
          message.missing ||
          message.address !== address
        ) {
          valid = false;
          break;
        }
        witness = true;
      }
      try {
        const current = readMaterialEvidence(
          db(),
          edge.materialRef,
          false,
          true,
        );
        if (
          current.observedVersion !== edge.observedVersion ||
          current.accessEpoch !== edge.accessEpoch ||
          (edge.visibilityEpoch !== null &&
            edge.visibilityEpoch !== current.visibilityEpoch)
        )
          valid = false;
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        valid = false;
      }
      yield;
      if (!valid) break;
    }
    if (valid && witness) {
      const item = asWire(entry, handling.handledReason);
      if (item.status === 'handled') handled.push(item);
    }
  }
  if (value.state === 'empty')
    return { state: 'empty', stale: value.stale, checking: false, handled };
  const snapshot = askSnapshot.safeParse(value.value);
  if (!snapshot.success) return pending;
  const outstanding: Extract<
    ReturnType<typeof asWire>,
    { status: 'outstanding' }
  >[] = [];
  for (const id of snapshot.data.ids) {
    const entry = ask(id);
    yield;
    if (entry?.status !== 'outstanding') return pending;
    const item = asWire(entry);
    if (item.status !== 'outstanding') return pending;
    outstanding.push(item);
  }
  const marker = yield* readStoredViewProperty(db, target, checking, material);
  return {
    state: 'set',
    stale: value.stale,
    value: outstanding,
    headlineAskId: snapshot.data.headlineAskId,
    handled,
    checking:
      owner.pendingGeneration !== null &&
      marker.state === 'set' &&
      marker.value === true,
  };
}
