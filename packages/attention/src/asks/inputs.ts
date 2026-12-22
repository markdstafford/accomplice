import { createHash } from 'node:crypto';
import { asksRecipe } from '@accomplice/ai';
import {
  currentConversationMessages,
  captureNormalizedBodies,
  coveredBodiesCurrent,
  generatedReferencePermits,
  normalizedBodyRevision,
  occurrenceTargets,
  type ReferenceLookup,
  type BodyBasis,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  PropertyAccessError,
  readMaterialEvidence,
  type MaterialEvidence,
  type AttentionCoverage,
  type Properties,
} from '@accomplice/properties';
import {
  encodeGeneratedExcerpt,
  extractPlainText,
  generatedAliases,
  referenceAddress,
  type ReferenceTarget,
} from '@accomplice/markdown';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { MessageInput, PriorAsk, RecipeInput } from './recipe.js';
import {
  handlingEvidence,
  evidenceOf,
  rowAsks,
  supportFor,
  type StoredAsk,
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
  referencePermission?: ReferenceLookup;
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

export function generationFingerprint(
  input: RecipeInput,
  targets: readonly string[] = [],
  mode: 'generate' | 'check' = 'generate',
) {
  return digest({
    promptVersion: asksRecipe.promptVersion[mode],
    triggeringReply: mode === 'check' ? input.triggeringReply : null,
    targets,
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

export const readableMemberIds = (
  messages: ReturnType<typeof currentConversationMessages>,
) =>
  messages
    .filter(({ deleted, missing }) => !deleted && !missing)
    .map(({ id }) => id);

export function admitMessages(
  db: ReadDatabase,
  port: InputsPort,
  binding: ConversationBinding,
  address: string,
  profile = port.profile(db, binding),
  messages = currentConversationMessages(db, binding, address),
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
  return messages.flatMap((message) => {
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
      text: null,
    };
    return [{ ...message, input, edges: [...edges, ...(actor?.edges ?? [])] }];
  });
}

type Permit = (
  target: ReferenceTarget,
) => readonly MaterialEvidence[] | undefined;

export function attentionPermits(
  tx: DatabaseTransaction,
  properties: Properties,
  port: InputsPort,
  binding: ConversationBinding,
) {
  return generatedReferencePermits(
    tx,
    properties,
    binding.sourceId,
    binding.viewer,
    port.referencePermission,
  );
}

// Every judgment captures the whole conversation inside a writer transaction.
// Text that offers no reference encodes the same way for every reader and
// permission state, so repeated captures reuse it. Text with one is re-encoded.
const encodedLimit = 4_000_000;
const encodedText = new Map<string, string | null>();
let encodedSize = 0;
function rememberEncoded(markdown: string, text: string | null) {
  const size = markdown.length + (text?.length ?? 0);
  if (size > encodedLimit / 10) return;
  encodedText.set(markdown, text);
  encodedSize += size;
  for (const [key, value] of encodedText) {
    if (encodedSize <= encodedLimit) break;
    encodedText.delete(key);
    encodedSize -= key.length + (value?.length ?? 0);
  }
}

/** Presence is independent of selection and of whether encoding produces text. */
export function captureModelMessages(
  db: ReadDatabase,
  admitted: ReturnType<typeof admitMessages>,
  permit: Permit = () => undefined,
  options: {
    tombstones: boolean;
    members?: readonly string[];
    select?: (id: string) => boolean;
  },
) {
  const members = options.members ?? readableMemberIds(admitted);
  const covered: Map<string, BodyBasis> = captureNormalizedBodies(db, members);
  const allocation = generatedAliases();
  const referenceProof = new Map<string, readonly MaterialEvidence[]>();
  const selected = new Set(admitted.map(({ id }) => id));
  const coverage: AttentionCoverage = {
    excerpts: [],
    missingNormalized: members.length - covered.size,
    unusable: 0,
    omitted: [...covered.keys()].filter((id) => !selected.has(id)).length,
    priorDescriptions: [],
  };
  const messagesRead: { id: string; version: number; tombstone?: true }[] = [];
  const witnesses = new Map<string, string>();
  const continuity = new Map<string, string>();
  const byId = new Map(admitted.map((message) => [message.id, message]));
  const unavailableWitnesses = new Map<string, number>();
  const usedProof = new Map<string, MaterialEvidence>();
  const encode = (
    markdown: string,
    allowed: (address: string, edges: readonly MaterialEvidence[]) => boolean,
  ) => {
    const known = encodedText.get(markdown);
    if (known !== undefined) return known;
    let offered = false;
    const start = allocation.aliases.size;
    const permitsUsed = new Map<string, readonly MaterialEvidence[]>();
    const text = encodeGeneratedExcerpt(markdown, (target) => {
      offered = true;
      const address = referenceAddress(target);
      if (!address) return;
      const edges = permit(target);
      if (!edges?.length || !allowed(address, edges)) return;
      const alias = allocation.offer(target);
      if (alias) permitsUsed.set(address, edges);
      return alias;
    });
    const usable = extractPlainText(text) ? text : null;
    if (!offered) rememberEncoded(markdown, usable);
    if (usable === null) {
      allocation.truncate(start);
      return null;
    }
    for (const [address, edges] of permitsUsed) {
      referenceProof.set(address, edges);
      for (const edge of edges) usedProof.set(edge.materialRef, edge);
    }
    return text;
  };
  const messages = admitted.flatMap((message): MessageInput[] => {
    const { input } = message;
    const { id, version, deleted } = input;
    if (deleted) {
      if (!options.tombstones) return [];
      messagesRead.push({ id, version, tombstone: true });
      return [input];
    }
    continuity.set(id, digest([semanticMessage(input), message.sourceVersion]));
    const body = covered.get(id);
    if (!body) {
      unavailableWitnesses.set(id, version);
      return [input];
    }
    if (options.select && !options.select(id)) {
      coverage.omitted++;
      return [input];
    }
    const bodyRevision = normalizedBodyRevision(body.revision);
    const occurrences = occurrenceTargets(body.occurrences);
    const text =
      bodyRevision && body.markdown !== null
        ? encode(body.markdown, (address) => occurrences.has(address))
        : null;
    if (!text || !bodyRevision) {
      coverage.unusable++;
      return [input];
    }
    messagesRead.push({ id, version });
    coverage.excerpts.push({
      id,
      bodyRevision,
      sourceExtent: body.markdown!.length,
      partial: false,
    });
    // A witness does not depend on the alias number allotted by another message.
    witnesses.set(
      id,
      digest([
        semanticMessage({ ...input, text: body.markdown }),
        body.occurrences,
      ]),
    );
    return [{ ...input, text }];
  });
  return {
    messages,
    messagesRead,
    coverage,
    covered,
    members,
    witnesses,
    legacyWitness: (id: string) => {
      // Verify a stored v1 witness without reconstructing the old request.
      const message = byId.get(id);
      if (message && !message.deleted)
        return digest(
          semanticMessage({ ...message.input, text: message.text }),
        );
    },
    continuity,
    unavailableWitnesses,
    allocation,
    referenceProof,
    usedProof,
    encode,
  };
}

export function modelBodiesCurrent(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
  model: ReturnType<typeof captureModelMessages>,
) {
  if (model.coverage.missingNormalized) return false;
  const members = readableMemberIds(
    currentConversationMessages(db, binding, address),
  );
  return (
    members.length === model.members.length &&
    members.every((id, i) => id === model.members[i]) &&
    coveredBodiesCurrent(db, model.covered)
  );
}

function descriptionProof(
  db: ReadDatabase,
  properties: Properties,
  ask: StoredAsk,
) {
  const support = supportFor(db, ask).map(evidenceOf);
  const admitted =
    !!ask.text &&
    !!support.length &&
    properties.materialSnapshotAccessible(db, support, { lastKnown: true });
  return { admitted, support };
}

/** Accept a stored description independently of its introduction and status. */
export function describePrior(
  db: ReadDatabase,
  properties: Properties,
  ask: StoredAsk,
  model: ReturnType<typeof captureModelMessages>,
  proof = descriptionProof(db, properties, ask),
) {
  const { admitted, support } = proof;
  if (!admitted || ask.descriptionFormat !== 'normalized-v1')
    return { admitted, text: null, support: [] };
  const saved = new Map(support.map((edge) => [edge.materialRef, edge]));
  const text = model.encode(ask.text, (_address, edges) =>
    edges.every((edge) => {
      const prior = saved.get(edge.materialRef);
      return (
        prior?.accessEpoch === edge.accessEpoch &&
        prior.visibilityEpoch === edge.visibilityEpoch
      );
    }),
  );
  if (!text) return { admitted, text: null, support: [] };
  model.coverage.priorDescriptions.push({
    id: ask.askId,
    revision: ask.descriptionRevision,
    support,
  });
  return { admitted, text, support };
}

export function gather(
  db: ReadDatabase,
  properties: Properties,
  port: InputsPort,
  binding: ConversationBinding,
  address: string,
  rowBasis: readonly MaterialEvidence[],
  check: { trigger: string; outstanding: ReadonlySet<string> } | undefined,
  permit?: Permit,
) {
  const profile = port.profile(db, binding);
  const membership = currentConversationMessages(db, binding, address);
  const admitted = admitMessages(
    db,
    port,
    binding,
    address,
    profile,
    membership,
  );
  const model = captureModelMessages(db, admitted, permit, {
    tombstones: true,
    members: readableMemberIds(membership),
  });
  const { messages, witnesses } = model;
  const byId = new Map(
    admitted.map((message, i) => [
      message.id,
      { ...message, input: messages[i]! },
    ]),
  );
  const admittedDescriptions = new Set<string>();
  const canonicalPrior = new Map<string, string>();
  const priorBasis: MaterialEvidence[] = [];
  const literalBasis: MaterialEvidence[] = [];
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
    const proof = descriptionProof(db, properties, ask);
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
      (lineage || (proof.admitted && !intro.deleted) ? ask.asker : null);
    if (!askerId) return [];
    const description = describePrior(db, properties, ask, model, proof);
    if (proof.admitted) admittedDescriptions.add(ask.askId);
    if (description.text) canonicalPrior.set(ask.askId, ask.text);
    if (lineage)
      priorBasis.push(
        ...capture(
          db,
          introduced.map(({ materialRef }) => materialRef),
        )!,
      );
    const handlingProof =
      ask.status === 'handled'
        ? handlingEvidence(db, properties, ask, model)
        : undefined;
    const handling = handlingProof?.witnessIds.every((id) => witnesses.has(id))
      ? handlingProof
      : undefined;
    if (proof.admitted) {
      // Status-only publication still carries the original proof for literal
      // wording. Only descriptions actually sent support newly authored text.
      const current = capture(
        db,
        proof.support.map(({ materialRef }) => materialRef),
      );
      if (!current) throw new PropertyAccessError();
      if (description.text) priorBasis.push(...current);
      literalBasis.push(...current);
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
        text: description.text,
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
    ...model.usedProof.values(),
  ]);
  return {
    input,
    model,
    admittedDescriptions,
    canonicalPrior,
    fingerprint: generationFingerprint(input, model.allocation.addresses()),
    profileManager: profile.manager,
    stored,
    byId,
    witnesses,
    rowBasis,
    promptBasis,
    support: unique([...rowBasis, ...promptBasis, ...literalBasis]),
  };
}

export type CapturedInputs = ReturnType<typeof gather>;
