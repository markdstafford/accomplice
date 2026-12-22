import type { ConversationAsks } from '@accomplice/contract';
import {
  captureConversationPermission,
  currentConversationPlace,
  type currentConversationMessage,
  currentConversationMessages,
  type ConversationBinding,
  type currentConversationRow,
} from '@accomplice/conversations';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import type { DatabaseTransaction } from '@accomplice/store';
import type { Attention } from '../asks/coordinator.js';
import {
  admitMessages,
  attentionPermits,
  captureModelMessages,
  describePrior,
  readableMemberIds,
  capture,
  unique,
  type InputsPort,
} from '../asks/inputs.js';
import { importantPlace } from '../profile/places.js';
import { resolveProfile, type Relationships } from '../profile/resolve.js';
import { digest } from '../policy/unstructured/recipe.js';
import type {
  ContributorKind,
  ItemSignals,
  SignalActivity,
  SignalPlace,
  SignalTopic,
} from './types.js';

export interface SignalsPort extends InputsPort {
  profile(
    db: Parameters<InputsPort['profile']>[0],
    binding: ConversationBinding,
  ): Relationships;
  upstreamSlots?: readonly string[];
  requester?(
    db: Parameters<InputsPort['profile']>[0],
    id: string,
  ): { kind: string; material: readonly string[] } | undefined;
  topics(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    address: string,
  ): {
    values: SignalTopic[] | null;
    material: readonly string[];
    revision: number;
    complete?: boolean;
  };
  activities(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    address: string,
  ): {
    values: SignalActivity[];
    support: readonly MaterialEvidence[];
  };
}
export function contributorKind(value: string | null): ContributorKind | null {
  return value === 'person' || value === 'bot' || value === 'agent'
    ? value
    : null;
}

export function directlyMentionsViewer(
  mentions: NonNullable<
    ReturnType<typeof currentConversationMessage>
  >['mentions'],
  accounts: Relationships['accounts'],
  sourceId: string,
) {
  return mentions.some(
    (mention) =>
      mention.kind === 'user' &&
      accounts.some(
        (account) =>
          account.sourceId === sourceId &&
          account.identifier === mention.identifier,
      ),
  );
}

export const witnessSensitivity = ['author', 'mentions', 'content'] as const;
export type WitnessSensitivity = (typeof witnessSensitivity)[number];
export function messageWitness(
  message: NonNullable<ReturnType<typeof currentConversationMessage>>,
  sensitivity: WitnessSensitivity,
) {
  const mentions = message.mentions
    .map(({ kind, identifier }) => [kind, identifier])
    .sort();
  return digest([
    message.author,
    ...(sensitivity !== 'author' ? [mentions] : []),
    ...(sensitivity === 'content' ? [message.text, message.placeId] : []),
  ]);
}

export function assemble(
  tx: DatabaseTransaction,
  properties: Properties,
  asks: Attention,
  port: SignalsPort,
  binding: ConversationBinding,
  row: NonNullable<ReturnType<typeof currentConversationRow>>,
) {
  const profile = port.profile(tx.db, binding);
  const profileSupport = capture(tx.db, profile.material);
  if (!profileSupport) return;
  const rowSupport = captureConversationPermission(
    tx,
    properties,
    binding,
    row,
  );
  const membership = currentConversationMessages(tx.db, binding, row.address);
  const admitted = admitMessages(
    tx.db,
    port,
    binding,
    row.address,
    profile,
    membership,
  );
  const messages = admitted.filter((m) => !m.deleted);
  const model = captureModelMessages(
    tx.db,
    admitted,
    attentionPermits(tx, properties, port, binding),
    { tombstones: false, members: readableMemberIds(membership) },
  );
  const placeSupport: MaterialEvidence[] = [];
  const placed = new Map<string, SignalPlace>();
  for (const { placeId } of admitted) {
    if (placed.has(placeId)) continue;
    const place = currentConversationPlace(tx.db, binding, placeId);
    if (!place) continue;
    const proof = capture(tx.db, ['source-place:' + place.id]);
    if (proof) placeSupport.push(...proof);
    placed.set(placeId, {
      id: place.id,
      kind: place.kind,
      addressedToViewer: place.kind === 'dm' || place.kind === 'group-dm',
      important: importantPlace(tx.db, binding.viewer, place.id),
    });
  }
  const activity = port.activities(tx, binding, row.address);
  const topics = port.topics(tx, binding, row.address);
  const ask = asks.judgmentInput(tx, binding, row.address);
  const current = outstanding(ask.admitted);
  const askSupport = capture(tx.db, ask.material);
  const topicSupport = capture(tx.db, topics.material);
  const descriptions = new Map<string, string | null>();
  const descriptionSupport: MaterialEvidence[] = [];
  if (askSupport)
    for (const entry of ask.descriptions) {
      const description = describePrior(tx.db, properties, entry, model);
      descriptions.set(entry.askId, description.text);
      const current = capture(
        tx.db,
        description.support.map(({ materialRef }) => materialRef),
      );
      if (current) descriptionSupport.push(...current);
    }
  const participants = new Map(
    messages.flatMap(({ input }) =>
      input.author
        ? [[input.author, contributorKind(input.participantKind)] as const]
        : [],
    ),
  );
  for (const { actor } of activity.values)
    if (actor) participants.set(actor.id, actor.kind);
  const requesterSupport: MaterialEvidence[] = [];
  for (const ask of current) {
    if (participants.has(ask.asker.itemId)) continue;
    const requester = port.requester?.(tx.db, ask.asker.itemId);
    const proof = requester && capture(tx.db, requester.material);
    if (!requester || !proof) continue;
    requesterSupport.push(...proof);
    participants.set(ask.asker.itemId, contributorKind(requester.kind));
  }
  const item = { itemKind: 'conversation', itemId: 'r-' + row.address };
  const upstream = Object.fromEntries(
    (port.upstreamSlots ?? []).map((name) => {
      const value = properties.readValue(tx, item, name);
      return [name, value];
    }),
  );
  const byId = new Map(messages.map((message) => [message.id, message]));
  const signalMessages = messages.map((m) => ({
    id: m.id,
    text: m.input.text,
    own: m.input.own,
    knownAuthor: m.author !== null,
    place: placed.get(m.placeId) ?? null,
    actor: m.input.author
      ? {
          id: m.input.author,
          kind: contributorKind(m.input.participantKind),
          own: m.input.own,
        }
      : null,
    mentionedViewer: directlyMentionsViewer(
      m.mentions,
      profile.accounts,
      binding.sourceId,
    ),
  }));
  const signalsById = new Map(
    signalMessages.map((signal) => [signal.id, signal]),
  );
  const signals: ItemSignals = {
    self: profile.self,
    profile: resolveProfile(profile, topicSupport ? topics.values : null, [
      ...placed.values(),
    ]),
    upstream,
    manager: profile.manager,
    messages: signalMessages,
    activities: activity.values,
    places: [...placed.values()],
    asks:
      ask.admitted.state === 'pending' || !askSupport
        ? null
        : current.map((item) => ({
            id: item.id,
            kind: item.kind,
            since: item.since,
            need: item.text,
            requester: {
              id: item.asker.itemId,
              kind: participants.get(item.asker.itemId) ?? null,
              own: item.asker.itemId === profile.self,
            },
            introduction: (() => {
              const intro = ask.introductions.get(item.id);
              return intro ? { kind: intro.kind, id: intro.id } : null;
            })(),
          })),
    topics: topicSupport ? topics.values : null,
    topicsComplete: topicSupport ? topics.complete : false,
    checking: ask.admitted.checking,
    modelInput: {
      excerpts: new Map(model.messages.map(({ id, text }) => [id, text])),
      descriptions,
      targets: model.allocation.addresses(),
      missingNormalized: model.coverage.missingNormalized,
      witnesses: model.witnesses,
      witnessContinuity: new Map(
        signalMessages.map(({ id, actor, mentionedViewer, place }) => [
          id,
          digest([
            model.continuity.get(id),
            actor,
            mentionedViewer,
            place?.addressedToViewer ?? false,
          ]),
        ]),
      ),
      legacyWitness(id) {
        const signal = signalsById.get(id);
        if (signal)
          return digest([
            signal.actor,
            byId.get(id)!.text,
            signal.mentionedViewer,
            signal.own,
            signal.place?.addressedToViewer ?? false,
          ]);
      },
      unavailableWitnesses: model.unavailableWitnesses,
    },
    revisions: {
      asks: ask.revision,
      topics: topics.revision,
      actors: Number.parseInt(
        digest([
          messages.map(({ id, input }) => [
            id,
            input.author,
            input.participantKind,
            input.own,
          ]),
          activity.values.map(({ id, actor }) => [
            id,
            actor?.id,
            actor?.kind,
            actor?.own,
          ]),
        ]).slice(0, 12),
        16,
      ),
    },
  };
  const recipeSupport = unique([
    ...rowSupport,
    ...(capture(tx.db, profile.selfMaterial ?? profile.material) ?? []),
    ...messages.flatMap(({ edges }) => edges),
    ...(askSupport ?? []),
    ...(topicSupport ?? []),
    ...requesterSupport,
    ...placeSupport,
    ...descriptionSupport,
    ...model.usedProof.values(),
  ]);
  const versions = Object.fromEntries(
    Object.entries(upstream).map(([name, value]) => [
      name,
      value.provenance?.valueVersion ?? null,
    ]),
  );
  const upstreamSupport = Object.values(upstream).flatMap((value) => {
    const proof =
      value.provenance?.support
        .filter(({ materialRef }) => !materialRef.startsWith('property:'))
        .map(({ materialRef }) => materialRef) ?? [];
    return capture(tx.db, proof) ?? [];
  });
  return {
    model,
    askBasis: ask.basis,
    signals,
    admittedAsks: ask.admitted,
    versions,
    recipeSupport,
    support: unique([
      ...recipeSupport,
      ...profileSupport,
      ...activity.support,
      ...upstreamSupport,
    ]),
    messages: byId,
  };
}

export function outstanding(asks: ConversationAsks) {
  return asks.state === 'set' ? asks.value : [];
}
