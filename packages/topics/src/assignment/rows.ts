import { and, eq, gt, inArray, notExists } from 'drizzle-orm';
import {
  captureLastKnownProof,
  conversationProjectedMembers as members,
  conversationProjectedRows as rows,
} from '@accomplice/conversations';
import { modelExcerpt, projectModelBody } from '@accomplice/markdown';
import { recipeText } from '@accomplice/embeddings';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import {
  placeMaterial,
  readModelBodies,
  sourceMessages,
  sourcePlaceAccess,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import { personalTopicEvaluations as evaluations } from '../schema/topics.js';
import {
  permit,
  placeOf,
  visiblePlace,
  type Message,
  type MappingMessage,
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
  topology: MaterialEvidence[],
  messages: readonly Message[],
  lane: 'vector' | 'judge',
) {
  const refs = new Map(topology.map((ref) => [ref.materialRef, ref]));
  const admitted = messages.flatMap((message) => {
    if (message.deleted || message.originalMissing) return [];
    const support = permit(db, p, [
      'source-message:' + message.id,
      placeMaterial(placeOf(message)),
    ]);
    return support ? [{ id: message.id, support }] : [];
  });
  const bodies = readModelBodies(
    db,
    admitted.map(({ id }) => id),
  );
  const rendered: { id: string; text: string }[] = [];
  let budget = 5500;
  for (const { id, support } of admitted) {
    if (rendered.length === 40) break;
    const body = bodies.get(id);
    if (body === undefined) continue;
    const projected = projectModelBody(body);
    const text = lane === 'vector' ? projected.plain : modelExcerpt(body, 600);
    if (!text || (lane === 'judge' && !projected.meaningful)) continue;
    const charge =
      (lane === 'judge'
        ? JSON.stringify(text).length
        : Math.min(600, text.length)) + 180;
    if (charge > budget) break;
    budget -= charge;
    rendered.push({ id, text });
    for (const edge of support) refs.set(edge.materialRef, edge);
  }
  const fields = {
    kind: 'unit' as const,
    fidelity: 'full' as const,
    places: [],
    messages: rendered,
  };
  return {
    fields,
    text:
      lane === 'vector'
        ? recipeText(fields, 'unit:v2')
        : rendered.length
          ? rendered.map(({ text }) => 'someone: ' + text).join('\n')
          : null,
    coverage: rendered.map(({ id }) => id),
    missing: messages
      .filter((m) => !m.deleted && !bodies.has(m.id))
      .map(({ id }) => id),
    support: [...refs.values()],
  };
}

/** Ordered source identities for batched assignment proof, without bodies. */
export function rowPageMembers(
  db: ReadDatabase,
  live: SourceBinding,
  addresses: readonly string[],
) {
  const result = new Map<string, MappingMessage[]>();
  for (const { address, message } of db
    .select({
      address: members.address,
      message: {
        id: sourceMessages.id,
        sourceId: sourceMessages.sourceId,
        identifier: sourceMessages.identifier,
        placeId: sourceMessages.placeId,
        deleted: sourceMessages.deleted,
        originalMissing: sourceMessages.originalMissing,
      },
    })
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
