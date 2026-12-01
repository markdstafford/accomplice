import type { MissingReason } from './disposition.js';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { conversationProjectedMembers as members } from '@accomplice/conversations';
import type { Properties } from '@accomplice/properties';
import {
  evidenceMaterial,
  placeAccessEvidence,
  placeMaterial,
  sourceMessages,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { missingOriginals } from '../schema/lifecycle.js';
import {
  expectedRelations,
  permitted,
  placeSupport,
  recordSupport,
  type Binding,
} from '../inputs.js';

export type OriginalTarget = {
  sourceId: string;
  placeId: string;
  nativeId: string;
};

export const originalJobId = (viewer: string, target: OriginalTarget) =>
  createHash('sha256')
    .update(JSON.stringify([viewer, target.sourceId, target.nativeId]))
    .digest('base64url');
export const recordOf = (
  db: ReadDatabase,
  { sourceId, nativeId }: OriginalTarget,
) =>
  db
    .select()
    .from(sourceMessages)
    .where(
      and(
        eq(sourceMessages.sourceId, sourceId),
        eq(sourceMessages.identifier, nativeId),
      ),
    )
    .get();
export function missingInventory(
  tx: DatabaseTransaction,
  properties: Properties,
  binding: Binding,
  address: string,
  messages: (typeof sourceMessages.$inferSelect)[],
) {
  const eligible = new Map<
    string,
    {
      target: OriginalTarget;
      basis: NonNullable<ReturnType<typeof permitted>>;
      threadOnly?: boolean;
    }
  >();
  for (const message of messages) {
    const { sourceId, placeId } = message;
    const place = { sourceId, identifier: placeId };
    if (message.deleted || message.originalMissing) {
      const basis = message.deleted
        ? placeSupport(tx, properties, place)
        : permitted(
            tx,
            properties,
            'source-message:' + message.id,
            placeMaterial(place),
          );
      if (basis)
        eligible.set(JSON.stringify([sourceId, message.identifier]), {
          target: { sourceId, placeId, nativeId: message.identifier },
          basis,
        });
    }
    if (!message.deleted) {
      const basis = permitted(
        tx,
        properties,
        'source-message:' + message.id,
        placeMaterial(place),
      );
      if (!basis) continue;
      const nativeId = message.parentId;
      if (
        nativeId?.startsWith(placeId + '/') &&
        !eligible.has(JSON.stringify([sourceId, nativeId]))
      )
        eligible.set(JSON.stringify([sourceId, nativeId]), {
          target: { sourceId, placeId, nativeId },
          basis,
          threadOnly: true,
        });
      for (const relation of expectedRelations(
        tx.db,
        binding.viewer,
        message,
      )) {
        const assertion = relation.assertion;
        if (
          assertion.state !== 'asserted' ||
          assertion.value.kind !== 'expected-original'
        )
          continue;
        const related = recordSupport(
          tx,
          properties,
          binding,
          evidenceMaterial(relation.id),
          relation.visibility,
        );
        if (!related) continue;
        const { place, nativeId } = assertion.value;
        const target = {
          sourceId: place.sourceId,
          placeId: place.identifier,
          nativeId,
        };
        const k = JSON.stringify([place.sourceId, nativeId]);
        if (!eligible.has(k) || eligible.get(k)?.threadOnly)
          eligible.set(k, { target, basis: [...basis, ...related] });
      }
    }
  }

  return [...eligible.values()].flatMap(({ target, basis, threadOnly }) => {
    const record = recordOf(tx.db, target);
    if (record && record.placeId !== target.placeId) return [];
    // A visible split is stronger than the source thread identity. Only use
    // the projected target owner here; shared hidden grouping is not evidence.
    if (record && threadOnly) {
      const owner = tx.db
        .select({ address: members.address })
        .from(members)
        .where(
          and(
            eq(members.viewer, binding.viewer),
            eq(members.messageId, record.id),
          ),
        )
        .get();
      if (owner && owner.address !== address) return [];
    }
    const key = originalJobId(binding.viewer, target);
    const ledger = tx.db
      .select()
      .from(missingOriginals)
      .where(eq(missingOriginals.key, key))
      .get();
    const access = placeAccessEvidence(
      tx.db,
      { sourceId: target.sourceId, identifier: target.placeId },
      binding.viewer,
    );
    const allowed = access?.visible === true;
    const epoch = access?.epoch ?? null;
    const readable =
      record &&
      !record.deleted &&
      !record.originalMissing &&
      allowed &&
      permitted(tx, properties, 'source-message:' + record.id);
    const reason: MissingReason | undefined =
      record?.sourceVersion.kind === 'deleted' || ledger?.reason === 'deleted'
        ? 'deleted'
        : access?.visible === false
          ? 'not_visible'
          : readable
            ? undefined
            : allowed && ledger?.epoch === epoch
              ? ledger.reason
              : 'unknown';
    return reason === undefined
      ? []
      : [
          {
            target,
            key,
            basis,
            reason,
            ledger,
            epoch,
            // The hash represents only the identity that this row admits. Never use it to fetch.
            id: key,
          },
        ];
  });
}
