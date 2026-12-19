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
import { and, between, eq } from 'drizzle-orm';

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
    .profilePeople(db)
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
        between(sourceMessages.sourceTime, run.from, run.to),
      ),
    )
    .orderBy(sourceMessages.sourceTime, sourceMessages.id)
    .all()
    .map(({ type, referenceOnly, ...message }) => ({
      ...message,
      kind: knownPlaceType({ type, referenceOnly }),
    }));

  // DM metadata is preferred. Older local records may only have a visible
  // author's message to identify the peer; don't guess from names or text.
  const dmPeers = new Map<string, Set<string>>();
  for (const m of messages) {
    if (
      m.kind !== 'dm' ||
      m.author?.sourceId !== sourceId ||
      !candidate.has(m.author.identifier)
    )
      continue;
    const peers = dmPeers.get(m.placeId) ?? new Set<string>();
    peers.add(m.author.identifier);
    dmPeers.set(m.placeId, peers);
  }

  for (const message of messages) {
    const own =
      message.author?.sourceId === sourceId &&
      message.author.identifier === viewer;
    const mentions = message.mentions
      .filter(({ kind }) => kind === 'user')
      .map(({ identifier }) => identifier);
    if (own) {
      const peopleMentioned = new Set(mentions);
      if (message.replyTo?.sourceId === sourceId)
        peopleMentioned.add(message.replyTo.identifier);
      if (message.kind === 'dm') {
        const peers = dmPeers.get(message.placeId);
        const peer =
          message.dmPeer ??
          (peers?.size === 1 ? peers.values().next().value : undefined);
        if (peer) peopleMentioned.add(peer);
      }
      const ids = new Set(
        [...peopleMentioned].map((key) => candidate.get(key)?.id),
      );
      for (const id of ids)
        if (id) peopleScores.set(id, (peopleScores.get(id) ?? 0) + 1);
    }
    if (
      (own || mentions.includes(viewer)) &&
      (message.kind === 'channel' || message.kind === 'private-channel')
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
  result.history.from = messages[0]?.at ?? null;
  result.history.to = messages.at(-1)?.at ?? null;
  result.history.messagesConsidered = messages.length;
  return result;
}
