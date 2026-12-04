import { createHash } from 'node:crypto';
import { asksRecipe } from '@accomplice/ai';
import {
  currentConversationMessages,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  PropertyAccessError,
  readMaterialEvidence,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import type { MessageInput, PriorAsk, RecipeInput } from './recipe.js';
import {
  handlingEvidence,
  evidenceOf,
  rowAsks,
  supportFor,
} from './storage.js';

export interface AskAccount {
  sourceId: string;
  identifier: string;
}
export interface AskAuthor {
  id: string;
  kind: string;
  material: readonly string[];
}
export interface AskProfile {
  accounts: readonly AskAccount[];
  self: string | null;
  manager: string | null;
  material: readonly string[];
  selfMaterial?: readonly string[];
  managerMaterial?: readonly string[];
}
export interface InputsPort {
  author(
    db: ReadDatabase,
    ref: AskAccount,
    viewer: string,
  ): AskAuthor | undefined;
  profile(db: ReadDatabase, binding: ConversationBinding): AskProfile;
}

export function capture(db: ReadDatabase, refs: readonly string[]) {
  try {
    return refs.map((ref) => readMaterialEvidence(db, ref, false, true));
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}
export function unique(edges: readonly MaterialEvidence[]) {
  return [...new Map(edges.map((edge) => [edge.materialRef, edge])).values()];
}
export const isOwn = (author: AskAccount | null, profile: AskProfile) =>
  !!author &&
  profile.accounts.some(
    (account) =>
      account.sourceId === author.sourceId &&
      account.identifier === author.identifier,
  );

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function semanticMessage(message: MessageInput) {
  const { id, at, author, participantKind, own, deleted, text } = message;
  return {
    id,
    at,
    author,
    participantKind,
    own,
    deleted,
    textHash: text === null ? null : digest(text),
  };
}

export function semanticWitnesses(messages: readonly MessageInput[]) {
  return new Map(
    messages
      .filter(({ deleted }) => !deleted)
      .map((message) => [message.id, digest(semanticMessage(message))]),
  );
}

export function generationFingerprint(input: RecipeInput) {
  return digest({
    promptVersion: asksRecipe.promptVersion.generate,
    messages: input.messages.map(semanticMessage),
    accounts: [...input.accounts].sort(),
    self: input.self,
    manager: input.manager,
    prior: input.prior
      .map((ask) => ({
        ...ask,
        witnessMessageIds: ask.witnessMessageIds?.slice().sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
}

export function admitMessages(
  db: ReadDatabase,
  port: InputsPort,
  binding: ConversationBinding,
  address: string,
  profile = port.profile(db, binding),
) {
  const authors = new Map<
    string,
    { author: AskAuthor | undefined; edges: MaterialEvidence[] }
  >();
  const getAuthor = (ref: AskAccount | null) => {
    if (!ref) return;
    const key = JSON.stringify(ref);
    if (!authors.has(key)) {
      const author = port.author(db, ref, binding.viewer);
      const edges = author && capture(db, author.material);
      authors.set(key, {
        author: edges ? author : undefined,
        edges: edges ?? [],
      });
    }
    return authors.get(key);
  };
  return currentConversationMessages(db, binding, address).flatMap(
    (message) => {
      if (message.missing) return [];
      const edges = capture(db, message.support);
      if (
        !edges ||
        (!message.deleted && edges[0]?.observedVersion !== message.version)
      )
        return [];
      const actor = getAuthor(message.author);
      const input: MessageInput = {
        id: message.id,
        version: message.version,
        at: message.at,
        author: actor?.author?.id ?? null,
        participantKind: actor?.author?.kind ?? null,
        own: isOwn(message.author, profile),
        deleted: message.deleted,
        text: message.deleted ? null : message.text,
      };
      return [
        { ...message, input, edges: [...edges, ...(actor?.edges ?? [])] },
      ];
    },
  );
}

export function gather(
  db: ReadDatabase,
  properties: Properties,
  port: InputsPort,
  binding: ConversationBinding,
  address: string,
  rowBasis: readonly MaterialEvidence[],
  check: { trigger: string; outstanding: ReadonlySet<string> } | undefined,
) {
  const profile = port.profile(db, binding);
  const admitted = admitMessages(db, port, binding, address, profile);
  const byId = new Map(admitted.map((message) => [message.id, message]));
  const messages = admitted.map(({ input }) => input);
  const witnesses = semanticWitnesses(messages);
  const priorBasis: MaterialEvidence[] = [];
  const stored = rowAsks(db, binding.viewer, address);
  const prior = stored.flatMap((ask): PriorAsk[] => {
    const intro = byId.get(ask.introductionId);
    if (
      !intro ||
      (check &&
        ask.status === 'outstanding' &&
        !check.outstanding.has(ask.askId))
    )
      return [];
    const edges = supportFor(db, ask).map(evidenceOf);
    const textAdmitted =
      ask.text &&
      edges.length &&
      properties.materialSnapshotAccessible(db, edges, { lastKnown: true });
    // An introducing tombstone has no author or body. Separately admitted
    // introduction edges may still authorize the original asker and lineage.
    const introduced = intro.deleted
      ? supportFor(db, ask, 1).map(evidenceOf)
      : [];
    const lineage =
      introduced.length &&
      properties.materialSnapshotAccessible(db, introduced, {
        lastKnown: true,
      });
    const askerId =
      intro.input.author ??
      (lineage || (textAdmitted && !intro.deleted) ? ask.asker : null);
    if (!askerId) return [];
    if (lineage)
      priorBasis.push(
        ...capture(
          db,
          introduced.map(({ materialRef }) => materialRef),
        )!,
      );
    const handling =
      ask.status === 'handled'
        ? handlingEvidence(db, properties, ask, witnesses)
        : undefined;
    if (textAdmitted) {
      // The old text remains an admitted model input. Recapture its current
      // versions for the new freshness fence without laundering an old epoch.
      const current = capture(
        db,
        edges.map(({ materialRef }) => materialRef),
      );
      if (!current) throw new PropertyAccessError();
      priorBasis.push(...current);
    }
    if (handling)
      priorBasis.push(
        ...capture(
          db,
          handling.evidence.map(({ materialRef }) => materialRef),
        )!,
      );
    return [
      {
        id: ask.askId,
        kind: ask.kind,
        askerId,
        since: ask.since,
        introducingMessageId: intro.id,
        status: ask.status,
        text: textAdmitted ? ask.text : null,
        handlingNeedsReview: ask.status === 'handled' && !handling,
        ...(handling
          ? {
              handledReason: handling.reason,
              witnessMessageIds: handling.witnessIds,
            }
          : {}),
      },
    ];
  });
  const manager =
    messages.some(
      ({ author }) => author === profile.manager && author !== null,
    ) || prior.some(({ askerId }) => askerId === profile.manager)
      ? profile.manager
      : null;
  const profileBasis = capture(
    db,
    profile.selfMaterial
      ? [
          ...profile.selfMaterial,
          ...(manager ? (profile.managerMaterial ?? []) : []),
        ]
      : profile.material,
  );
  if (!profileBasis) throw new PropertyAccessError();
  const input: RecipeInput = {
    messages,
    accounts: profile.accounts.map(({ identifier }) => identifier),
    self: profile.self,
    manager,
    prior,
    triggeringReply: check?.trigger ?? null,
  };
  const promptBasis = unique([
    ...rowBasis.slice(1),
    ...profileBasis,
    ...admitted.flatMap(({ edges }) => edges),
    ...priorBasis,
  ]);
  return {
    input,
    profileManager: profile.manager,
    stored,
    byId,
    witnesses,
    rowBasis,
    promptBasis,
    support: unique([...rowBasis, ...promptBasis]),
  };
}

export type CapturedInputs = ReturnType<typeof gather>;
