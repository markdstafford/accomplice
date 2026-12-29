import { recipeText } from '@accomplice/embeddings';
import { projectModelBody } from '@accomplice/markdown';
import { createHash } from 'node:crypto';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import {
  canReadCommittedPlace,
  readSlackSource,
  slackModelOpen,
  sourceMessages,
  readModelBodies,
  sourcePlaces,
  knownPlaceTypeWhere,
  sourceReferences,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  readMaterialEvidence,
  type MaterialEvidence,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import { messageRef, metadataScope } from '../identity/proof.js';
import type { StoredMessage } from '../identity/storage.js';
import {
  conversationMembership,
  conversationUnits,
} from '../schema/conversations.js';
import { groupingParts } from '../schema/grouping.js';
import { structuralParts } from '../units/boundaries.js';
import { compareSource, placeKey, ticks } from '../units/partition.js';
import type { AuthorLookup } from '../visibility/properties.js';
import type { PromptSide } from '../judge/prompt.js';

export const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const partId = (unit: string, anchor: string) =>
  fingerprint([unit, anchor]);
export const partRef = (id: string) => 'grouping-part:' + id;
export const targetRef = (key: string) => 'grouping-target:' + fingerprint(key);
export const viewerOf = (db: ReadDatabase) => {
  const source = readSlackSource(db);
  return source?.status === 'connected' &&
    !source.health.accessIssue &&
    slackModelOpen(db, source.id)
    ? source.identity.slackUserId
    : undefined;
};
export const readable = (
  db: ReadDatabase,
  message: StoredMessage,
  viewer: string,
) =>
  !message.deleted &&
  canReadCommittedPlace(
    db,
    { sourceId: message.sourceId, identifier: message.placeId },
    viewer,
  );
export function capture(db: ReadDatabase, ref: string) {
  try {
    return readMaterialEvidence(db, ref, false, true);
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}
const editedTime = (value: string) => Number(ticks(value) / 1_000_000_000n);
export function span(rows: StoredMessage[]) {
  let end = 0;
  for (const row of rows)
    end = Math.max(
      end,
      row.sourceTime,
      row.edited ? editedTime(row.edited) : 0,
    );
  return { start: rows[0]!.sourceTime, end };
}
export function unitParts(db: ReadDatabase, id: string) {
  const unit = db
    .select()
    .from(conversationUnits)
    .where(eq(conversationUnits.id, id))
    .get();
  if (!unit) return [];
  const rows = db
    .select({ message: sourceMessages, part: conversationMembership.part })
    .from(conversationMembership)
    .innerJoin(
      sourceMessages,
      eq(sourceMessages.id, conversationMembership.messageId),
    )
    .where(eq(conversationMembership.unitId, id))
    .all();
  const marked = new Map(rows.map((r) => [r.message.id, r.part]));
  return structuralParts(
    { ...unit, members: rows.map((r) => r.message).sort(compareSource) },
    (m) => marked.get(m.id) ?? null,
  )
    .filter((members) => members.length)
    .map((members) => {
      members.sort(compareSource);
      const anchor = members[0]!.id;
      return {
        id: partId(unit.id, anchor),
        unit: unit.id,
        anchor,
        members,
        ...span(members),
      };
    });
}
export function part(db: ReadDatabase, id: string) {
  const indexed = db
    .select()
    .from(groupingParts)
    .where(eq(groupingParts.id, id))
    .get();
  return (
    indexed && unitParts(db, indexed.unit).find((entry) => entry.id === id)
  );
}
type Ref = typeof sourceReferences.$inferSelect;

export function references(db: ReadDatabase, ids: string[]): Ref[] {
  // Chunk the IN lists as well as the result pages.
  const rows: Ref[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    let cursor: Ref | undefined;
    for (;;) {
      const batch: Ref[] = db
        .select()
        .from(sourceReferences)
        .where(
          and(
            inArray(sourceReferences.messageId, ids.slice(i, i + 100)),
            cursor &&
              // Reference positions are strictly increasing within a message.
              afterReference(cursor),
          ),
        )
        .orderBy(
          asc(sourceReferences.messageId),
          asc(sourceReferences.position),
        )
        .limit(128)
        .all();
      rows.push(...batch);
      if (batch.length < 128) break;
      cursor = batch.at(-1);
    }
  }
  return rows;
}

import { or } from 'drizzle-orm';
const afterReference = (r: Ref) =>
  or(
    gt(sourceReferences.messageId, r.messageId),
    and(
      eq(sourceReferences.messageId, r.messageId),
      gt(sourceReferences.position, r.position),
    ),
  );

export function readSide(
  db: ReadDatabase,
  messages: StoredMessage[],
  viewer: string,
  author: AuthorLookup,
  range?: { start: number; end: number },
) {
  const metadata = new Map<
    string,
    { sourceId: string; placeId: string | null }
  >();
  const evidence = new Map<string, MaterialEvidence>();
  const people = new Map<string, string>();
  const places = new Map<string, string>();
  const perMessage = new Map<string, ReturnType<AuthorLookup>>();
  const readableMessages = messages.filter(
    (m) => readable(db, m, viewer) && capture(db, messageRef(m.id)),
  );
  if (!readableMessages.length) return;
  const metadataEvidence = (ref: string) => {
    const scope = metadataScope(db, ref, viewer, true);
    const proof = capture(db, ref);
    return scope && proof ? { scope, proof } : undefined;
  };
  const addMetadata = (
    ref: string,
    { scope, proof }: NonNullable<ReturnType<typeof metadataEvidence>>,
  ) => {
    evidence.set(ref, proof);
    metadata.set(ref, scope);
  };
  const bodies = readModelBodies(
    db,
    readableMessages.filter((m) => !m.originalMissing).map((m) => m.id),
  );
  const missing = readableMessages
    .filter((m) => !bodies.has(m.id))
    .map((m) => m.id);
  const promptMessages = readableMessages.map((m) => {
    evidence.set(messageRef(m.id), capture(db, messageRef(m.id))!);
    const key = placeKey(m);
    if (!places.has(key)) {
      const p = db
        .select()
        .from(sourcePlaces)
        .where(
          and(
            eq(sourcePlaces.sourceId, m.sourceId),
            eq(sourcePlaces.identifier, m.placeId),
            knownPlaceTypeWhere(),
          ),
        )
        .get();
      const ref = p && 'source-place:' + p.id;
      const support = ref && metadataEvidence(ref);
      if (ref && support && p.type !== 'dm' && p.type !== 'group-dm')
        addMetadata(ref, support);
      places.set(key, p && support ? placeLabel(p) : 'place');
    }
    const who = m.author && author(db, m.author, viewer);
    const authorEvidence = who?.material.map((ref) => ({
      ref,
      support: metadataEvidence(ref),
    }));
    const person =
      who &&
      authorEvidence?.length &&
      authorEvidence.every(({ support }) => support)
        ? who
        : undefined;
    if (person) {
      for (const { ref, support } of authorEvidence!)
        addMetadata(ref, support!);
      people.set(person.id, person.kind);
    }
    perMessage.set(m.id, person);
    const markdown = bodies.get(m.id);
    const body =
      markdown === undefined ? undefined : projectModelBody(markdown);
    return {
      id: m.id,
      text: body?.excerpt ?? '',
      meaningful: body?.meaningful ?? false,
      time: m.sourceTime,
      ...(person && { participant: person.id }),
    };
  });
  const prompt: PromptSide = {
    places: [...places.values()],
    participants: [...people].map(([id, kind]) => ({ id, kind })),
    ...(range ?? span(readableMessages)),
    messages: promptMessages,
  };
  return {
    prompt,
    bodies,
    missing,
    rows: readableMessages,
    metadata,
    evidence,
    people,
    perMessage,
    references: references(
      db,
      readableMessages.map((m) => m.id),
    ),
  };
}
export type Side = NonNullable<ReturnType<typeof readSide>>;

function placeLabel(place: { name: string | null; type: string }) {
  return place.type === 'dm' || place.type === 'group-dm'
    ? place.type
    : (place.name ?? place.type);
}

/** Vector coverage is independent of pair participants and reference witnesses. */
export function readVectorSide(
  db: ReadDatabase,
  messages: StoredMessage[],
  viewer: string,
) {
  const evidence = new Map<string, MaterialEvidence>();
  const places = new Map<string, string>();
  const rows = messages.filter((m) => {
    const ref = messageRef(m.id);
    const support = readable(db, m, viewer) && capture(db, ref);
    if (!support) return false;
    evidence.set(ref, support);
    return true;
  });
  if (!rows.length) return;
  const bodies = readModelBodies(
    db,
    rows.filter((m) => !m.originalMissing).map((m) => m.id),
  );
  const contents = rows.map((m) => {
    const key = placeKey(m);
    if (!places.has(key)) {
      const p = db
        .select()
        .from(sourcePlaces)
        .where(
          and(
            eq(sourcePlaces.sourceId, m.sourceId),
            eq(sourcePlaces.identifier, m.placeId),
            knownPlaceTypeWhere(),
          ),
        )
        .get();
      const ref = p && 'source-place:' + p.id;
      const proof =
        ref && metadataScope(db, ref, viewer, true) && capture(db, ref);
      if (ref && proof && p.type !== 'dm' && p.type !== 'group-dm')
        evidence.set(ref, proof);
      places.set(key, p && proof ? placeLabel(p) : 'place');
    }
    const body = bodies.get(m.id);
    return {
      id: m.id,
      text: body === undefined ? null : projectModelBody(body).plain,
    };
  });
  const side = {
    places: [...places.values()],
    messages: contents.flatMap(({ text }) => (text ? [{ text }] : [])),
  };
  return {
    side,
    text: recipeText({ kind: 'unit', fidelity: 'full', ...side }, 'unit:v2'),
    coverage: contents.map(({ id, text }) => [id, text !== null]),
    evidence,
  };
}
