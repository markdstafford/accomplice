import { and, eq, gte, lte } from 'drizzle-orm';
import {
  canReadPlace,
  placeMaterial,
  replyCollectionMaterial,
  sourceMessages,
  sourcePlaces,
  knownPlaceTypeWhere,
  type CommonRecords,
  type RecordIdentity,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  replyTurns,
  summarizeReplies,
  type ImportanceTuning,
} from './importance.js';
import { participantReplyPlaces, participantReplySamples } from './schema.js';
import { type Account, type Binding } from './topology.js';

export function readReplyBasis(db: ReadDatabase, viewId: string) {
  const { refs, eligible, delays } = db
    .select()
    .from(participantReplySamples)
    .where(eq(participantReplySamples.viewId, viewId))
    .all()
    .reduce(
      (acc, sample) => {
        const place = { sourceId: sample.sourceId, identifier: sample.place };
        acc.refs.push(placeMaterial(place), replyCollectionMaterial(place));
        acc.eligible += sample.eligible;
        for (const delay of sample.delays) acc.delays.push(delay);
        return acc;
      },
      { refs: [] as string[], eligible: 0, delays: [] as number[] },
    );
  return { refs, counts: summarizeReplies({ eligible, delays }) };
}

/** Recompute only the changed place. Publish exact samples rather than combining per-place medians. */
export function projectReplyPlace(
  tx: DatabaseTransaction,
  records: CommonRecords,
  place: RecordIdentity,
  binding: Binding,
  self: { account: Account; viewId: string } | undefined,
  resolveAuthor: (
    ref: RecordIdentity,
  ) => { account: Account; viewId: string } | undefined,
  now: number,
  tuning: ImportanceTuning,
) {
  const { db } = tx;
  const key = and(
    eq(participantReplyPlaces.sourceId, place.sourceId),
    eq(participantReplyPlaces.place, place.identifier),
  );
  const sampleKey = and(
    eq(participantReplySamples.sourceId, place.sourceId),
    eq(participantReplySamples.place, place.identifier),
  );
  const previous = db
    .select()
    .from(participantReplySamples)
    .where(sampleKey)
    .all();
  const affected = new Set(previous.map((row) => row.viewId));
  db.delete(participantReplySamples).where(sampleKey).run();
  const selfId = self?.viewId;
  const type =
    binding?.id === place.sourceId &&
    selfId &&
    canReadPlace(db, place, binding.identity.slackUserId)
      ? db
          .select({ type: sourcePlaces.type })
          .from(sourcePlaces)
          .where(
            and(
              eq(sourcePlaces.sourceId, place.sourceId),
              eq(sourcePlaces.identifier, place.identifier),
              knownPlaceTypeWhere(),
            ),
          )
          .get()?.type
      : undefined;
  if (!type || !selfId || !self) {
    db.update(participantReplyPlaces)
      .set({ dueAt: null, evidence: [] })
      .where(key)
      .run();
    return affected;
  }
  const messages = db
    .select({
      id: sourceMessages.id,
      identifier: sourceMessages.identifier,
      parent: sourceMessages.parentId,
      timestamp: sourceMessages.timestamp,
      deleted: sourceMessages.deleted,
      author: sourceMessages.author,
      mentions: sourceMessages.mentions,
    })
    .from(sourceMessages)
    .where(
      and(
        eq(sourceMessages.sourceId, place.sourceId),
        eq(sourceMessages.placeId, place.identifier),
        gte(sourceMessages.sourceTime, now - tuning.windowMs),
        lte(sourceMessages.sourceTime, now + 1000),
      ),
    )
    .all();
  const roots = new Set(
    messages.flatMap((row) => (row.parent ? [row.parent] : [])),
  );
  const channel = type === 'channel' || type === 'private-channel';
  const input = messages.flatMap((row) => {
    if (row.deleted) return [];
    const root =
      row.parent ?? (roots.has(row.identifier) ? row.identifier : null);
    if (channel && !root) return [];
    const author = row.author && resolveAuthor(row.author);
    return [
      {
        id: row.id,
        timestamp: row.timestamp,
        stream: root ? 'thread:' + root : 'timeline',
        channel,
        author:
          author && author.account.kind !== 'unknown' ? author.viewId : null,
        mentionsSelf: row.mentions.some(
          (mention) =>
            mention.kind === 'user' &&
            mention.identifier === self.account.identifier,
        ),
      },
    ];
  });
  const result = replyTurns(input, selfId, now, tuning);
  if (result.samples.size) records.watchReplyCollection(tx, place);
  for (const [viewId, sample] of result.samples) {
    affected.add(viewId);
    db.insert(participantReplySamples)
      .values({
        sourceId: place.sourceId,
        place: place.identifier,
        viewId,
        ...sample,
      })
      .run();
  }
  db.update(participantReplyPlaces)
    .set({ dueAt: result.nextAt, evidence: [...result.used] })
    .where(key)
    .run();
  return affected;
}
