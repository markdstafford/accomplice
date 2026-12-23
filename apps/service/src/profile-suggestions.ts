import type { ProfileSuggestions } from '@accomplice/contract';
import { currentConversationBinding } from '@accomplice/conversations';
import type { Participants } from '@accomplice/participants';
import {
  readSlackSource,
  slackHistoryRuns,
  sourceMessages,
  sourcePlaceAccess,
  sourcePlaces,
  knownPlaceType,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import { alias } from 'drizzle-orm/sqlite-core';
import { and, between, eq, placeholder, sql } from 'drizzle-orm';

const parent = alias(sourceMessages, 'suggestion_parent');

export function suggestProfile(
  db: ReadDatabase,
  participants: Participants,
): ProfileSuggestions {
  const result: ProfileSuggestions = {
    people: [],
    channels: [],
    topicStarters: [],
    history: {
      from: null,
      to: null,
      messagesConsidered: 0,
      status: 'not-started',
    },
  };
  const binding = currentConversationBinding(db);
  if (!binding) return result;
  const { sourceId, viewer } = binding;
  const source = readSlackSource(db)!;
  const run = db
    .select()
    .from(slackHistoryRuns)
    .where(eq(slackHistoryRuns.sourceId, sourceId))
    .get();
  result.history.status = source.health.history.status;
  if (!run) return result;

  const people = participants
    .profilePeople(db, false)
    .filter((p) => p.kind === 'person' && !p.self);
  const candidate = new Map(
    people.flatMap((p) => p.aliases.map((native) => [native, p] as const)),
  );
  const peopleScores = new Map<string, number>();
  const channels = new Map<
    string,
    {
      placeId: string;
      sourceId: string;
      name: string;
      score: number;
      own: number;
    }
  >();
  const messages = db
    .select({
      id: sourceMessages.id,
      author: sourceMessages.author,
      mentions: sourceMessages.mentions,
      at: sourceMessages.sourceTime,
      placeId: sourcePlaces.id,
      name: sourcePlaces.name,
      type: sourcePlaces.type,
      referenceOnly: sourcePlaces.referenceOnly,
      dmPeer: sourcePlaces.dmPeer,
      replyTo: parent.author,
    })
    .from(sourceMessages)
    .innerJoin(
      sourcePlaces,
      and(
        eq(sourcePlaces.sourceId, sourceId),
        eq(sourcePlaces.identifier, sourceMessages.placeId),
        eq(sourcePlaces.removed, false),
      ),
    )
    .innerJoin(
      sourcePlaceAccess,
      and(
        eq(sourcePlaceAccess.sourceId, sourceId),
        eq(sourcePlaceAccess.place, sourcePlaces.identifier),
        eq(sourcePlaceAccess.viewer, viewer),
        eq(sourcePlaceAccess.visible, true),
      ),
    )
    .leftJoin(
      parent,
      and(
        eq(parent.sourceId, sourceId),
        eq(parent.identifier, sourceMessages.parentId),
        eq(parent.placeId, sourceMessages.placeId),
        eq(parent.deleted, false),
      ),
    )
    .where(
      and(
        eq(sourceMessages.sourceId, sourceId),
        eq(sourceMessages.deleted, false),
        between(sourceMessages.sourceTime, placeholder('at'), run.to),
        sql`(${sourceMessages.sourceTime}, ${sourceMessages.id}) >
          (${placeholder('at')}, ${placeholder('id')})`,
      ),
    )
    .orderBy(sourceMessages.sourceTime, sourceMessages.id)
    .limit(512)
    .prepare();

  // A DM without explicit metadata can receive inferred scores only after
  // the full history window names exactly one visible native peer. Keep counts,
  // not all the messages that preceded discovery of that peer.
  const inferred = new Map<
    string,
    {
      peers: Set<string>;
      own: number;
      already: Map<string, number>;
    }
  >();
  let anchor = { at: run.from, id: '' };
  for (;;) {
    const batch = messages.all(anchor);
    for (const message of batch) {
      anchor = { at: message.at, id: message.id };
      result.history.from ??= message.at;
      result.history.to = message.at;
      result.history.messagesConsidered++;
      const kind = knownPlaceType(message);
      const own =
        message.author?.sourceId === sourceId &&
        message.author.identifier === viewer;
      const mentions = message.mentions
        .filter(({ kind }) => kind === 'user')
        .map(({ identifier }) => identifier);
      const dm =
        kind === 'dm' && message.dmPeer === null
          ? (inferred.get(message.placeId) ?? {
              peers: new Set<string>(),
              own: 0,
              already: new Map<string, number>(),
            })
          : undefined;
      if (dm) {
        inferred.set(message.placeId, dm);
        if (
          message.author?.sourceId === sourceId &&
          candidate.has(message.author.identifier)
        )
          dm.peers.add(message.author.identifier);
      }
      if (own) {
        const peopleMentioned = new Set(mentions);
        if (message.replyTo?.sourceId === sourceId)
          peopleMentioned.add(message.replyTo.identifier);
        if (kind === 'dm' && message.dmPeer)
          peopleMentioned.add(message.dmPeer);
        const ids = new Set(
          [...peopleMentioned].map((key) => candidate.get(key)?.id),
        );
        if (dm) dm.own++;
        for (const id of ids) {
          if (!id) continue;
          peopleScores.set(id, (peopleScores.get(id) ?? 0) + 1);
          if (dm) dm.already.set(id, (dm.already.get(id) ?? 0) + 1);
        }
      }
      if (
        (own || mentions.includes(viewer)) &&
        (kind === 'channel' || kind === 'private-channel')
      ) {
        const { placeId, name } = message;
        const row = channels.get(placeId) ?? {
          placeId,
          sourceId,
          name: name ?? 'Slack channel',
          score: 0,
          own: 0,
        };
        row.score++;
        if (own) row.own++;
        channels.set(placeId, row);
      }
    }
    if (batch.length < 512) break;
  }
  for (const { peers, own, already } of inferred.values()) {
    const peer = peers.size === 1 ? peers.values().next().value : undefined;
    const id = peer && candidate.get(peer)?.id;
    if (!id) continue;
    const extra = own - (already.get(id) ?? 0);
    if (extra) peopleScores.set(id, (peopleScores.get(id) ?? 0) + extra);
  }
  const ascending = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  result.people = people
    .flatMap(({ id, name, importedVip }) => {
      const score = peopleScores.get(id);
      return score ? [{ participantId: id, name, importedVip, score }] : [];
    })
    .sort(
      (a, b) =>
        b.score - a.score || ascending(a.participantId, b.participantId),
    )
    .slice(0, 20);
  const ranked = [...channels.values()];
  result.channels = ranked
    .sort((a, b) => b.score - a.score || ascending(a.placeId, b.placeId))
    .slice(0, 20)
    .map(({ placeId, sourceId, name, score }) => ({
      placeId,
      sourceId,
      name,
      score,
    }));
  result.topicStarters = ranked
    .filter(({ own }) => own > 0)
    .sort((a, b) => b.own - a.own || ascending(a.placeId, b.placeId))
    .slice(0, 5)
    .map(({ placeId, sourceId, name }) => ({ placeId, sourceId, name }));
  return result;
}
