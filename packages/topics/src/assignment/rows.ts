import { and, eq, gt, inArray, notExists } from 'drizzle-orm';
import {
  captureLastKnownProof,
  conversationProjectedMembers as members,
  conversationProjectedRows as rows,
  type AuthorLookup,
} from '@accomplice/conversations';
import { recipeText } from '@accomplice/embeddings';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import {
  placeMaterial,
  sourceMessages,
  sourcePlaceAccess,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import type { PersonLookup } from '../catalog.js';
import { personalTopicEvaluations as evaluations } from '../schema/topics.js';
import {
  permit,
  placeOf,
  visiblePlace,
  type Message,
  type SourceBinding,
} from '../mappings.js';

export function rowPage(
  db: ReadDatabase,
  live: SourceBinding,
  after: string,
  limit: number,
  unevaluatedFor?: string,
) {
  return db
    .select({ address: rows.address })
    .from(rows)
    .where(
      and(
        eq(rows.viewer, live.viewer),
        gt(rows.address, after),
        unevaluatedFor === undefined
          ? undefined
          : notExists(
              db
                .select({ born: evaluations.born })
                .from(evaluations)
                .where(
                  and(
                    eq(evaluations.viewer, unevaluatedFor),
                    eq(evaluations.address, rows.address),
                    eq(evaluations.born, rows.born),
                  ),
                ),
            ),
      ),
    )
    .orderBy(rows.address)
    .limit(limit)
    .all();
}

type ProjectedRow = typeof rows.$inferSelect;
export function rowAt(
  db: ReadDatabase,
  live: SourceBinding,
  address: string,
): ProjectedRow | undefined {
  return db
    .select()
    .from(rows)
    .where(and(eq(rows.viewer, live.viewer), eq(rows.address, address)))
    .get();
}

export function rowMessages(
  db: ReadDatabase,
  live: SourceBinding,
  address: string,
) {
  return db
    .select({ message: sourceMessages })
    .from(members)
    .innerJoin(sourceMessages, eq(members.messageId, sourceMessages.id))
    .where(
      and(
        eq(members.viewer, live.viewer),
        eq(members.address, address),
        eq(sourceMessages.sourceId, live.sourceId),
      ),
    )
    .orderBy(members.ordinal)
    .all()
    .map(({ message }) => message)
    .filter((message) => visiblePlace(db, placeOf(message), live));
}

export function rowProof(
  db: ReadDatabase,
  p: Properties,
  live: SourceBinding,
  address: string,
):
  | { row: ProjectedRow; messages: Message[]; topology: MaterialEvidence[] }
  | undefined {
  const row = rowAt(db, live, address);
  if (!row) return;
  const topology: MaterialEvidence[] = [];
  for (const raw of row.explanations.flat()) {
    const proof = captureLastKnownProof(db, p, live.viewer, raw);
    if (!proof) return;
    topology.push(proof);
  }
  const messages = rowMessages(db, live, address);
  if (!messages.length) return;
  return { row, messages, topology };
}

export function captureConversation(
  db: ReadDatabase,
  p: Properties,
  live: SourceBinding,
  topology: MaterialEvidence[],
  messages: readonly Message[],
  author: AuthorLookup,
  person: PersonLookup,
) {
  const refs = new Map(topology.map((ref) => [ref.materialRef, ref]));
  const rendered: { id: string; text: string; user?: string }[] = [];
  const users = new Map<string, string>();
  const fields = {
    kind: 'unit' as const,
    fidelity: messages.some((m) => m.originalMissing)
      ? ('partial' as const)
      : ('full' as const),
    places: [] as string[],
    messages: rendered,
    names: {
      users,
      channels: new Map<string, string>(),
      groups: new Map<string, string>(),
    },
  };
  for (const message of messages) {
    if (rendered.length === 40) break;
    if (message.deleted || message.originalMissing || !message.text?.trim())
      continue;
    const place = placeOf(message);
    const base = permit(db, p, [
      'source-message:' + message.id,
      placeMaterial(place),
    ]);
    if (!base) continue;
    const actor = message.author && author(db, message.author, live.viewer);
    const who = actor && person(db, actor.id);
    const nameSupport =
      who && permit(db, p, [...(actor ? actor.material : []), ...who.material]);
    // Budget complete lines, not row membership. The shared recipe caps the
    // whole output at 6,000; reserve room so IDs never name omitted messages.
    if (
      rendered.reduce((n, m) => n + Math.min(600, m.text.length) + 180, 0) +
        Math.min(600, message.text.length) +
        180 >
      5_500
    )
      break;
    if (who && nameSupport && message.author)
      users.set(message.author.identifier, who.name.slice(0, 128));
    rendered.push({
      id: message.id,
      text: message.text,
      ...(nameSupport && message.author && { user: message.author.identifier }),
    });
    for (const edge of [...base, ...(nameSupport || [])])
      refs.set(edge.materialRef, edge);
  }
  // Only authorized rendered lines can serve as citations.
  return {
    fields,
    text: recipeText(fields, 'unit:v1'),
    coverage: rendered.map((m) => m.id),
    support: [...refs.values()],
  };
}

/** Member order is part of the detail contract, including the first usable label. */
export function rowPageMembers(
  db: ReadDatabase,
  live: SourceBinding,
  addresses: readonly string[],
) {
  const result = new Map<string, Message[]>();
  for (const { address, message } of db
    .select({ address: members.address, message: sourceMessages })
    .from(members)
    .innerJoin(sourceMessages, eq(members.messageId, sourceMessages.id))
    .innerJoin(
      sourcePlaceAccess,
      and(
        eq(sourcePlaceAccess.sourceId, sourceMessages.sourceId),
        eq(sourcePlaceAccess.place, sourceMessages.placeId),
        eq(sourcePlaceAccess.viewer, live.viewer),
        eq(sourcePlaceAccess.visible, true),
      ),
    )
    .where(
      and(
        eq(members.viewer, live.viewer),
        inArray(members.address, addresses),
        eq(sourceMessages.sourceId, live.sourceId),
      ),
    )
    .orderBy(members.address, members.ordinal)
    .all()) {
    const group = result.get(address) ?? [];
    group.push(message);
    result.set(address, group);
  }
  return result;
}
