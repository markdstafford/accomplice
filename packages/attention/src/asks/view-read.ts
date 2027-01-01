import { and, eq } from 'drizzle-orm';
import {
  outstandingAsk,
  handledAsk,
  type ConversationAsks,
} from '@accomplice/contract';
import {
  currentConversationMessage,
  rowMaterial,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  normalizePropertyDefinition,
  PropertyAccessError,
  readMaterialEvidence,
  readLastKnownMaterials,
  readStoredViewProperty,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { attentionAsks } from './schema.js';
import {
  asWire,
  askKey,
  evidenceOf,
  handlingFor,
  ref,
  rowState,
  supportFor,
  type StoredAsk,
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
  project: (
    descriptions: readonly Pick<
      StoredAsk,
      'askId' | 'text' | 'descriptionFormat'
    >[],
  ) => Generator<void, ReadonlyMap<string, string>>,
): Generator<void, ConversationAsks | null> {
  const target = ref(address);
  const value = yield* readStoredViewProperty(db, target, model, material);
  if (value.state === 'pending' && value.pendingReason === 'withdrawn')
    return null;
  const owner = rowState(db(), binding.viewer, address);
  yield;
  if (!owner || owner.address !== address) return null;
  if (value.state === 'pending') return owner.acceptedRevision ? null : pending;
  if (!owner.acceptedRevision) return null;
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
  // A newer snapshot can retain a previous description. Its own proof is
  // independent of the snapshot and (for a handled ask) the handling witness.
  const proved = new Map<string, boolean>();
  function* descriptionAdmitted(entry: StoredAsk) {
    const edges = supportFor(db(), entry);
    yield;
    if (!edges.length || !entry.text.trim() || entry.conversationId !== address)
      return false;
    for (let i = 0; i < edges.length; i += 32) {
      const wanted = new Map<string, ReturnType<typeof evidenceOf>>();
      for (const edge of edges.slice(i, i + 32)) {
        const evidence = evidenceOf(edge);
        const key = JSON.stringify(evidence);
        const allowed = proved.get(key);
        if (allowed === false) return false;
        if (allowed === undefined) wanted.set(key, evidence);
      }
      if (!wanted.size) continue;
      const material = readLastKnownMaterials(
        db(),
        [...wanted.values()].map(({ materialRef }) => materialRef),
      );
      for (const [key, evidence] of wanted) {
        const allowed = material.accessible(evidence);
        proved.set(key, allowed);
        if (!allowed) return false;
      }
      yield;
    }
    return true;
  }

  const handled: Extract<ReturnType<typeof asWire>, { status: 'handled' }>[] =
    [];
  const descriptions: StoredAsk[] = [];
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
    if (valid && witness && (yield* descriptionAdmitted(entry))) {
      const checked = handledAsk.safeParse(
        asWire(entry, handling.handledReason),
      );
      if (checked.success) {
        handled.push(checked.data);
        descriptions.push(entry);
      }
    }
  }
  const snapshot =
    value.state === 'set' ? askSnapshot.safeParse(value.value) : undefined;
  if (
    snapshot &&
    (!snapshot.success ||
      new Set(snapshot.data.ids).size !== snapshot.data.ids.length ||
      snapshot.data.ids[0] !== snapshot.data.headlineAskId)
  )
    return null;
  const outstanding: Extract<
    ReturnType<typeof asWire>,
    { status: 'outstanding' }
  >[] = [];
  for (const id of snapshot?.data.ids ?? []) {
    const entry = ask(id);
    yield;
    if (entry?.status !== 'outstanding' || !(yield* descriptionAdmitted(entry)))
      return null;
    const checked = outstandingAsk.safeParse(asWire(entry));
    if (!checked.success) return null;
    outstanding.push(checked.data);
    descriptions.push(entry);
  }
  const wording = yield* project(descriptions);
  const handledWording = handled.flatMap((item) => {
    const text = wording.get(item.id);
    return text ? [{ ...item, text }] : [];
  });
  if (!snapshot)
    return {
      state: 'empty',
      stale: value.stale,
      checking: false,
      handled: handledWording,
    };
  const projected = [];
  for (const item of outstanding) {
    const text = wording.get(item.id);
    if (!text) return null;
    projected.push({ ...item, text });
    yield;
  }
  const marker = yield* readStoredViewProperty(db, target, checking, material);
  return {
    state: 'set',
    stale: value.stale,
    value: projected,
    headlineAskId: snapshot.data.headlineAskId,
    handled: handledWording,
    checking:
      owner.pendingGeneration !== null &&
      marker.state === 'set' &&
      marker.value === true,
  };
}
