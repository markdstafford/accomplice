import {
  currentConversationMessages,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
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
}
export interface InputsPort {
  author(
    db: ReadDatabase,
    ref: AskAccount,
    viewer: string,
  ): AskAuthor | undefined;
  profile(db: ReadDatabase, binding: ConversationBinding): AskProfile;
}

export function capture(
  tx: DatabaseTransaction,
  properties: Properties,
  refs: readonly string[],
) {
  try {
    return refs.map((ref) => properties.captureLastKnownMaterial(tx, ref));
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

export function gather(
  tx: DatabaseTransaction,
  properties: Properties,
  port: InputsPort,
  binding: ConversationBinding,
  address: string,
  rowBasis: readonly MaterialEvidence[],
  check: { trigger: string; outstanding: ReadonlySet<string> } | undefined,
) {
  const profile = port.profile(tx.db, binding);
  const profileBasis = capture(tx, properties, profile.material);
  if (!profileBasis) throw new PropertyAccessError();
  const authors = new Map<
    string,
    { author: AskAuthor | undefined; edges: MaterialEvidence[] }
  >();
  const getAuthor = (ref: AskAccount | null) => {
    if (!ref) return;
    const key = JSON.stringify(ref);
    if (!authors.has(key)) {
      const author = port.author(tx.db, ref, binding.viewer);
      const edges = author && capture(tx, properties, author.material);
      authors.set(key, {
        author: edges ? author : undefined,
        edges: edges ?? [],
      });
    }
    return authors.get(key);
  };
  const admitted = currentConversationMessages(tx.db, binding, address).flatMap(
    (message) => {
      if (message.missing) return [];
      const edges = capture(tx, properties, message.support);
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
  const byId = new Map(admitted.map((message) => [message.id, message]));
  const readable = new Set(
    admitted.filter((message) => !message.deleted).map(({ id }) => id),
  );
  const priorBasis: MaterialEvidence[] = [];
  const stored = rowAsks(tx.db, binding.viewer, address);
  const prior = stored.flatMap((ask): PriorAsk[] => {
    const intro = byId.get(ask.introductionId);
    if (
      !intro ||
      (check &&
        ask.status === 'outstanding' &&
        !check.outstanding.has(ask.askId))
    )
      return [];
    const edges = supportFor(tx.db, ask).map(evidenceOf);
    const textAdmitted =
      ask.text &&
      edges.length &&
      properties.materialSnapshotAccessible(tx.db, edges, { lastKnown: true });
    // An introducing tombstone has no author or body. Separately admitted
    // introduction edges may still authorize the original asker and lineage.
    const introduced = intro.deleted
      ? supportFor(tx.db, ask, 1).map(evidenceOf)
      : [];
    const lineage =
      introduced.length &&
      properties.materialSnapshotAccessible(tx.db, introduced, {
        lastKnown: true,
      }) &&
      properties.materialSnapshotCurrent(tx.db, introduced);
    const askerId =
      intro.input.author ??
      (lineage || (textAdmitted && !intro.deleted) ? ask.asker : null);
    if (!askerId) return [];
    if (lineage) priorBasis.push(...introduced);
    const handling =
      ask.status === 'handled'
        ? handlingEvidence(tx.db, properties, ask, readable)
        : undefined;
    if (textAdmitted) {
      // The old text remains an admitted model input. Recapture its current
      // versions for the new freshness fence without laundering an old epoch.
      const current = capture(
        tx,
        properties,
        edges.map(({ materialRef }) => materialRef),
      );
      if (!current) throw new PropertyAccessError();
      priorBasis.push(...current);
    }
    if (handling) priorBasis.push(...handling.evidence);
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
  const input: RecipeInput = {
    messages: admitted.map(({ input }) => input),
    accounts: profile.accounts.map(({ identifier }) => identifier),
    self: profile.self,
    manager: profile.manager,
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
    stored,
    byId,
    readable,
    rowBasis,
    promptBasis,
    support: unique([...rowBasis, ...promptBasis]),
  };
}

export type CapturedInputs = ReturnType<typeof gather>;
