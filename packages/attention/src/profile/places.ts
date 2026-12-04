import { and, eq } from 'drizzle-orm';
import {
  currentConversationPlace,
  type ConversationBinding,
} from '@accomplice/conversations';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { attentionImportantPlaces as places } from '../storage/schema.js';

const key = (viewer: string, placeId: string) =>
  and(eq(places.viewerId, viewer), eq(places.placeId, placeId));
export const importantPlace = (
  db: ReadDatabase,
  viewer: string,
  placeId: string,
) => !!db.select().from(places).where(key(viewer, placeId)).get();

export function listImportantPlaceIds(db: ReadDatabase, viewer: string) {
  return db
    .select({ id: places.placeId })
    .from(places)
    .where(eq(places.viewerId, viewer))
    .orderBy(places.placeId)
    .all()
    .map(({ id }) => id);
}
export function writeImportantPlace(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  placeId: string,
  important: boolean,
) {
  if (!important)
    return (
      tx.db.delete(places).where(key(binding.viewer, placeId)).run().changes > 0
    );
  const place = currentConversationPlace(tx.db, binding, placeId, 'opaque');
  if (!place || (place.kind !== 'channel' && place.kind !== 'private-channel'))
    return false;
  return (
    tx.db
      .insert(places)
      .values({ viewerId: binding.viewer, placeId })
      .onConflictDoNothing()
      .run().changes > 0
  );
}
