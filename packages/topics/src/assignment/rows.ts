import { and, eq, gt, isNotNull } from 'drizzle-orm';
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
  sourcePlaces,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import type { PersonLookup } from '../catalog.js';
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
) {
  return db
    .select({ address: rows.address })
    .from(rows)
    .where(and(eq(rows.viewer, live.viewer), gt(rows.address, after)))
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
  const places = new Map<string, string>();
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
    const at = db
      .select({ name: sourcePlaces.name, id: sourcePlaces.id })
      .from(sourcePlaces)
      .where(
        and(
          eq(sourcePlaces.sourceId, place.sourceId),
          eq(sourcePlaces.identifier, place.identifier),
          isNotNull(sourcePlaces.name),
        ),
      )
      .get();
    const actor = message.author && author(db, message.author, live.viewer);
    const who = actor && person(db, actor.id);
    const nameSupport =
      who && permit(db, p, [...(actor ? actor.material : []), ...who.material]);
    const placeNameSupport =
      at?.name && permit(db, p, ['source-place:' + at.id]);
    const placeName = placeNameSupport && at?.name ? at.name.slice(0, 128) : '';

    // Budget complete lines, not row membership. The shared recipe caps the
    // whole output at 6,000; reserve room so IDs never name omitted messages.
    if (
      rendered.reduce((n, m) => n + Math.min(600, m.text.length) + 180, 0) +
        Math.min(600, message.text.length) +
        180 +
        [...places.values(), placeName].join(', ').length >
      5_500
    )
      break;
    if (placeName) {
      places.set(place.identifier, placeName);
      fields.names.channels.set(place.identifier, placeName);
    }
    if (who && nameSupport && message.author)
      users.set(message.author.identifier, who.name.slice(0, 128));
    rendered.push({
      id: message.id,
      text: message.text,
      ...(nameSupport && message.author && { user: message.author.identifier }),
    });
    for (const edge of [
      ...base,
      ...(nameSupport || []),
      ...(placeNameSupport || []),
    ])
      refs.set(edge.materialRef, edge);
  }
  fields.places = [...places.values()];
  // Only authorized rendered lines can serve as citations.
  return {
    fields,
    text: recipeText(fields, 'unit:v1'),
    coverage: rendered.map((m) => m.id),
    support: [...refs.values()],
  };
}
